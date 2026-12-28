import { fileURLToPath } from 'node:url';

export function validateDeploySecrets(env) {
	for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'SSO_CLIENT_SECRET', 'WEBHOOK_MASTER_KEY']) {
		if (!env[key]?.trim()) throw new Error(`Missing deployment secret: ${key}`);
	}
	if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID))
		throw new Error('Invalid CLOUDFLARE_ACCOUNT_ID');
	const key = env.WEBHOOK_MASTER_KEY;
	const decoded = Buffer.from(key, 'base64');
	if (decoded.length !== 32 || decoded.toString('base64') !== key)
		throw new Error('WEBHOOK_MASTER_KEY must be a canonical base64-encoded 32-byte secret');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	validateDeploySecrets(process.env);
	console.log('Production credentials are present and structurally valid.');
}
