import { ApiError, type Bindings } from './core';

type Rule = { enabled?: boolean; matchers?: { type?: string; field?: string; value?: string }[]; actions?: { type?: string; value?: string[] }[] };
type RulePage = { success: boolean; result: Rule[]; result_info?: { total_pages?: number } };

export function managedRouting(env: Bindings, address: string) {
	return !!env.CF_EMAIL_DOMAIN && address.toLowerCase().split('@')[1] === env.CF_EMAIL_DOMAIN.trim().toLowerCase();
}

// Never replace another destination. Listing first also makes retries after a lost response safe.
export async function ensureRouting(env: Bindings, address: string) {
	if (!managedRouting(env, address)) return;
	const zone = env.CF_EMAIL_ZONE_ID || '', worker = env.CF_EMAIL_WORKER || '', token = env.CF_EMAIL_ROUTING_TOKEN;
	if (!/^[a-f0-9]{32}$/i.test(zone) || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(worker) || !token)
		throw new ApiError(503, 'ROUTING_CONFIGURATION', '收件路由尚未配置，请联系管理员');
	const url = `https://api.cloudflare.com/client/v4/zones/${zone}/email/routing/rules`;
	const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
	try {
		for (let page = 1; ; page++) {
			const response = await fetch(`${url}?page=${page}&per_page=50`, { headers });
			const data = await response.json() as RulePage;
			if (!response.ok || !data.success || !Array.isArray(data.result)) throw new Error();
			const matches = data.result.filter(rule => rule.matchers?.some(m => m.type === 'literal' && m.field === 'to' && m.value?.toLowerCase() === address));
			if (matches.length) {
				if (matches.every(rule => rule.enabled && rule.actions?.length === 1 && rule.actions[0].type === 'worker' &&
					rule.actions[0].value?.length === 1 && rule.actions[0].value[0] === worker)) return;
				throw new ApiError(409, 'ROUTING_CONFLICT', '此地址已有其他收件规则，请先检查 Cloudflare');
			}
			if (page >= (data.result_info?.total_pages || 1)) break;
			if (page >= 100) throw new Error();
		}
		const response = await fetch(url, {
			method: 'POST', headers,
			body: JSON.stringify({ name: address, enabled: true, matchers: [{ type: 'literal', field: 'to', value: address }],
				actions: [{ type: 'worker', value: [worker] }] }),
		});
		const data = await response.json() as { success: boolean };
		if (!response.ok || !data.success) throw new Error();
	} catch (error) {
		if (error instanceof ApiError) throw error;
		throw new ApiError(503, 'ROUTING_SETUP_FAILED', 'Cloudflare 收件路由设置失败，请检查令牌和域名配置后重试');
	}
}
