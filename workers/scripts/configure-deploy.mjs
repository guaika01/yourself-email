import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { z } from 'zod';

// Production values come from the deployment environment, never from source defaults.
export function configureDeploy(config, env) {
	const required = [
		'WORKER_NAME', 'ADMIN_EMAIL', 'APP_URL', 'D1_DATABASE_ID',
		'D1_DATABASE_NAME', 'R2_BUCKET_NAME', 'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD',
	];
	for (const key of required) {
		if (!env[key]?.trim()) throw new Error(`Missing deployment variable: ${key}`);
	}
	const app = new URL(env.APP_URL);
	if (app.protocol !== 'https:' || app.pathname !== '/' || app.search || app.hash ||
		app.username || app.password || app.port || !app.hostname.includes('.') ||
		/^[\d.]+$/.test(app.hostname))
		throw new Error('APP_URL must be an HTTPS origin with a public custom domain');
	if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(env.WORKER_NAME))
		throw new Error('Invalid WORKER_NAME');
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(env.D1_DATABASE_ID) ||
		/^0{8}-/.test(env.D1_DATABASE_ID))
		throw new Error('Use a real D1 database ID');
	if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN) ||
		!/^[a-f0-9]{64}$/i.test(env.ACCESS_AUD))
		throw new Error('Invalid Cloudflare Access team domain or audience');
	const result = structuredClone(config);
	result.name = env.WORKER_NAME;
	result.vars = {
		APP_URL: app.origin,
		ADMIN_EMAIL: z.string().trim().toLowerCase().email().max(254).parse(env.ADMIN_EMAIL),
		ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN,
		ACCESS_AUD: env.ACCESS_AUD,
	};
	for (const key of ['RESEND_SENDER_DOMAIN', 'CF_EMAIL_DOMAIN']) {
		if (!env[key]?.trim()) continue;
		result.vars[key] = z.string().trim().toLowerCase().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/).parse(env[key]);
	}
	if (result.vars.CF_EMAIL_DOMAIN) {
		if (!/^[a-f0-9]{32}$/i.test(env.CF_EMAIL_ZONE_ID || '')) throw new Error('Invalid CF_EMAIL_ZONE_ID');
		result.vars.CF_EMAIL_ZONE_ID = env.CF_EMAIL_ZONE_ID;
		result.vars.CF_EMAIL_WORKER = env.WORKER_NAME;
	}
	result.d1_databases[0].database_id = env.D1_DATABASE_ID;
	result.d1_databases[0].database_name = env.D1_DATABASE_NAME;
	result.r2_buckets[0].bucket_name = env.R2_BUCKET_NAME;
	if (env.WEBHOOK_QUEUE_NAME) {
		for (const queue of [...result.queues.producers, ...result.queues.consumers])
			queue.queue = env.WEBHOOK_QUEUE_NAME;
	}
	// Custom domains are managed in the Cloudflare dashboard. Omitting routes
	// avoids requiring zone discovery permissions during every code deployment.
	delete result.routes;
	return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const path = new URL('../wrangler.jsonc', import.meta.url);
	const parsed = ts.parseConfigFileTextToJson(fileURLToPath(path), await readFile(path, 'utf8'));
	if (parsed.error) throw new Error('Invalid Wrangler JSONC configuration');
	await writeFile(path, JSON.stringify(configureDeploy(parsed.config, process.env), null, 2) + '\n');
	console.log('Deployment configuration prepared; secrets are not written to Wrangler config.');
}
