import type { Address } from '../shared/contracts';
import type { Bindings } from './core';

export function useResend(env: Bindings, sender: string) {
	return !!env.RESEND_SENDER_DOMAIN && sender.toLowerCase().split('@')[1] === env.RESEND_SENDER_DOMAIN.trim().toLowerCase();
}
function formatAddress(a: Address) {
	const name = a.name?.replace(/[\r\n]/g, ' ').trim();
	return name ? `"${name.replace(/["\\]/g, '\\$&')}" <${a.email}>` : a.email;
}
function base64(buffer: ArrayBuffer) {
	const bytes = new Uint8Array(buffer);
	let binary = '';
	for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return btoa(binary);
}
type ResendMessage = {
	from: Address; to: Address[]; cc: Address[]; bcc: Address[]; subject: string; text?: string; html?: string;
	headers: Record<string, string>; attachments: { filename: string; content: ArrayBuffer }[];
};
export async function sendViaResend(env: Bindings, message: ResendMessage, key: string): Promise<{ messageId: string | null }> {
	if (!env.RESEND_API_KEY) throw Object.assign(new Error('Resend is not configured'), { code: 'E_BINDING_RESEND' });
	const headers = { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': `yourself-email/${key}` };
	const response = await fetch('https://api.resend.com/emails', {
		method: 'POST', headers,
		body: JSON.stringify({
			from: formatAddress(message.from), to: message.to.map(formatAddress),
			cc: message.cc.map(formatAddress), bcc: message.bcc.map(formatAddress),
			subject: message.subject, text: message.text, html: message.html, headers: message.headers,
			attachments: message.attachments.map(f => ({ filename: f.filename, content: base64(f.content) })),
		}),
	});
	if (!response.ok) {
		// A conflict or server error can follow acceptance. Do not retry via another provider.
		const code = [400, 401, 403, 404, 422, 429].includes(response.status) ? 'E_RESEND_REJECTED' : 'E_RESEND_UNKNOWN';
		throw Object.assign(new Error(`Resend HTTP ${response.status}`), { code });
	}
	const result = await response.json() as { id?: string };
	if (!result.id) throw Object.assign(new Error('Resend response incomplete'), { code: 'E_RESEND_UNKNOWN' });
	// The provider ID is not an RFC Message-ID. Failure to retrieve it must not trigger a resend.
	try {
		const detail = await fetch(`https://api.resend.com/emails/${encodeURIComponent(result.id)}`, {
			headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` },
		});
		if (detail.ok) {
			const data = await detail.json() as { message_id?: string };
			if (data.message_id && /^<[^<>\s]+>$/.test(data.message_id)) return { messageId: data.message_id };
		}
	} catch { /* Acceptance is already confirmed. */ }
	return { messageId: null };
}
