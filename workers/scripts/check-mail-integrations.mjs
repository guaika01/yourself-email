// Read-only checks. Never print credentials or message content.
if (process.env.CF_EMAIL_DOMAIN) {
	const token = process.env.CF_EMAIL_ROUTING_TOKEN;
	if (!token || !/^[a-f0-9]{32}$/i.test(process.env.CF_EMAIL_ZONE_ID || '')) throw new Error('Missing routing configuration');
	console.log('Credential metadata:', JSON.stringify({
		cloudflareLength: token.length,
		cloudflareUserPrefix: token.startsWith('cfut_'),
		cloudflareAccountPrefix: token.startsWith('cfat_'),
		cloudflareResendPrefix: token.startsWith('re_'),
		cloudflareValidCharacters: /^[A-Za-z0-9_-]+$/.test(token),
		resendLength: (process.env.RESEND_API_KEY || '').length,
		resendPrefixValid: (process.env.RESEND_API_KEY || '').startsWith('re_'),
	}));
	console.log('Cloudflare token format:', token.startsWith('cfut_') ? 'user token' : token.startsWith('cfat_') ? 'account token' : 'other');
	const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${process.env.CF_EMAIL_ZONE_ID}/email/routing/rules?page=1&per_page=50`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	const data = await response.json().catch(() => null);
	console.log('Cloudflare routing API:', response.status, 'success:', data?.success === true,
		'error codes:', JSON.stringify(data?.errors?.map(e => e.code) || []));
	if (!response.ok || !data?.success || !Array.isArray(data.result)) throw new Error('Cloudflare routing read failed');
	const match = data.result.find(r => r.matchers?.some(m => m.value === `admin@${process.env.CF_EMAIL_DOMAIN}`));
	console.log('Admin route action:', JSON.stringify(match?.actions?.map(a => ({type:a.type, matchesWorker:a.value?.includes(process.env.WORKER_NAME)})) || []));
}
if (process.env.RESEND_SENDER_DOMAIN && !process.env.RESEND_API_KEY?.startsWith('re_'))
	throw new Error('Invalid Resend key format');
