import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureRouting } from '../src/server/routing';
import { sendViaResend, useResend } from '../src/server/resend';
import { testEnv } from './helpers';

afterEach(() => vi.unstubAllGlobals());
const response = (body: unknown, status = 200) => Response.json(body, { status });
const routing = () => ({ ...testEnv(), CF_EMAIL_DOMAIN: 'inbox.example.test', CF_EMAIL_ZONE_ID: 'a'.repeat(32),
	CF_EMAIL_WORKER: 'mail-worker', CF_EMAIL_ROUTING_TOKEN: 'test-token' });
describe('managed routing', () => {
	it('creates a literal worker route only for the configured domain', async () => {
		const fetcher = vi.fn().mockResolvedValueOnce(response({ success: true, result: [] }))
			.mockResolvedValueOnce(response({ success: true, result: {} }));
		vi.stubGlobal('fetch', fetcher);
		await ensureRouting(routing(), 'user@example.test');
		expect(fetcher).not.toHaveBeenCalled();
		await ensureRouting(routing(), 'user@inbox.example.test');
		expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({
			matchers: [{ type: 'literal', field: 'to', value: 'user@inbox.example.test' }],
			actions: [{ type: 'worker', value: ['mail-worker'] }],
		});
	});
	it('keeps existing routes and refuses conflicting destinations', async () => {
		const rule = { enabled: true, matchers: [{ type: 'literal', field: 'to', value: 'user@inbox.example.test' }],
			actions: [{ type: 'worker', value: ['mail-worker'] }] };
		const fetcher = vi.fn().mockResolvedValueOnce(response({ success: true, result: [rule] }))
			.mockResolvedValueOnce(response({ success: true, result: [{ ...rule, actions: [{ type: 'worker', value: ['other'] }] }] }));
		vi.stubGlobal('fetch', fetcher);
		await ensureRouting(routing(), 'user@inbox.example.test');
		await expect(ensureRouting(routing(), 'user@inbox.example.test')).rejects.toMatchObject({ code: 'ROUTING_CONFLICT' });
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
	it('fails closed when credentials are missing or the API fails', async () => {
		await expect(ensureRouting({ ...routing(), CF_EMAIL_ROUTING_TOKEN: '' }, 'user@inbox.example.test'))
			.rejects.toMatchObject({ code: 'ROUTING_CONFIGURATION' });
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ success: false }, 403)));
		await expect(ensureRouting(routing(), 'user@inbox.example.test')).rejects.toMatchObject({ code: 'ROUTING_SETUP_FAILED' });
	});
});
describe('Resend', () => {
	const mail = { from: { email: 'a@inbox.example.test', name: 'Alice' }, to: [{ email: 'b@example.test' }],
		cc: [], bcc: [], subject: 'Hello', text: 'body', headers: {}, attachments: [{ filename: 'a.txt', content: new Uint8Array([65]).buffer }] };
	it('sends attachments and keeps the RFC message id', async () => {
		const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'provider-id' }))
			.mockResolvedValueOnce(response({ message_id: '<mail@example.test>' }));
		vi.stubGlobal('fetch', fetcher);
		expect(useResend({ ...testEnv(), RESEND_SENDER_DOMAIN: 'inbox.example.test' }, mail.from.email)).toBe(true);
		expect(await sendViaResend({ ...testEnv(), RESEND_API_KEY: 'test' }, mail, 'key')).toEqual({ messageId: '<mail@example.test>' });
		const body = JSON.parse(fetcher.mock.calls[0][1].body);
		expect(body).toMatchObject({ from: '"Alice" <a@inbox.example.test>', to: ['b@example.test'], attachments: [{ filename: 'a.txt', content: 'QQ==' }] });
	});
	it('does not resend when the message ID lookup fails', async () => {
		const fetcher = vi.fn().mockResolvedValueOnce(response({ id: 'provider-id' })).mockRejectedValueOnce(new Error('network'));
		vi.stubGlobal('fetch', fetcher);
		expect(await sendViaResend({ ...testEnv(), RESEND_API_KEY: 'test' }, mail, 'key')).toEqual({ messageId: null });
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
});
