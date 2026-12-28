import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { z } from 'zod';

// Production values come from the deployment environment, never from source defaults.
export function configureDeploy(config, env) {
	const required = [
		'WORKER_NAME', 'ADMIN_EMAIL', 'APP_URL', 'D1_DATABASE_ID',
		'D1_DATABASE_NAME', 'R2_BUCKET_NAME', 'SSO_CLIENT_ID', 'SSO_RESOURCE',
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
	const issuer = new URL(env.SSO_ISSUER || 'https://sso.hocgin.top/api/auth');
	if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash)
		throw new Error('SSO_ISSUER must be an HTTPS URL');
	const result = structuredClone(config);
	result.name = env.WORKER_NAME;
	result.vars = {
		APP_URL: app.origin,
		ADMIN_EMAIL: z.string().trim().toLowerCase().email().max(254).parse(env.ADMIN_EMAIL),
		SSO_ISSUER: env.SSO_ISSUER || 'https://sso.hocgin.top/api/auth',
		SSO_CLIENT_ID: env.SSO_CLIENT_ID,
		SSO_RESOURCE: env.SSO_RESOURCE,
	};
	result.d1_databases[0].database_id = env.D1_DATABASE_ID;
	result.d1_databases[0].database_name = env.D1_DATABASE_NAME;
	result.r2_buckets[0].bucket_name = env.R2_BUCKET_NAME;
	if (env.WEBHOOK_QUEUE_NAME) {
		for (const queue of [...result.queues.producers, ...result.queues.consumers])
			queue.queue = env.WEBHOOK_QUEUE_NAME;
	}
	// The example route belongs to the upstream project. Always target APP_URL.
	result.routes = [{ pattern: app.hostname, custom_domain: true }];
	return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const path = new URL('../wrangler.jsonc', import.meta.url);
	const parsed = ts.parseConfigFileTextToJson(fileURLToPath(path), await readFile(path, 'utf8'));
	if (parsed.error) throw new Error('Invalid Wrangler JSONC configuration');
	await writeFile(path, JSON.stringify(configureDeploy(parsed.config, process.env), null, 2) + '\n');
	console.log('Deployment configuration prepared; secrets are not written to Wrangler config.');
}
