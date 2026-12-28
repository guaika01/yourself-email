import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { configureDeploy } from './configure-deploy.mjs';
import { validateDeploySecrets } from './validate-deploy-secrets.mjs';

const source = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
const config = ts.parseConfigFileTextToJson('wrangler.jsonc', source).config;
const env = {
	WORKER_NAME: 'yourself-email',
	APP_URL: 'https://mail.example.com',
	ADMIN_EMAIL: 'Admin@example.com',
	D1_DATABASE_ID: '12345678-1234-1234-1234-123456789abc',
	D1_DATABASE_NAME: 'mail-db',
	R2_BUCKET_NAME: 'mail-storage',
	WEBHOOK_QUEUE_NAME: 'mail-webhooks',
	ACCESS_TEAM_DOMAIN: 'https://test-team.cloudflareaccess.com',
	ACCESS_AUD: 'a'.repeat(64),
};

test('production configuration targets the requested resources and domain', () => {
	const result = configureDeploy(config, env);
	assert.equal(result.name, env.WORKER_NAME);
	assert.deepEqual(result.routes, [{ pattern: 'mail.example.com', custom_domain: true }]);
	assert.equal(result.vars.APP_URL, env.APP_URL);
	assert.equal(result.vars.ADMIN_EMAIL, 'admin@example.com');
	assert.equal(result.d1_databases[0].database_id, env.D1_DATABASE_ID);
	assert.equal(result.d1_databases[0].database_name, env.D1_DATABASE_NAME);
	assert.equal(result.r2_buckets[0].bucket_name, env.R2_BUCKET_NAME);
	assert.equal(result.queues.producers[0].queue, env.WEBHOOK_QUEUE_NAME);
	assert.equal(result.queues.consumers[0].queue, env.WEBHOOK_QUEUE_NAME);
	assert.notEqual(config.name, result.name);
});

test('rejects missing or unsafe production settings', () => {
	for (const patch of [
		{ WORKER_NAME: '' }, { APP_URL: 'http://mail.example.com' },
		{ APP_URL: 'https://mail.example.com/path' }, { APP_URL: 'https://user@mail.example.com' },
		{ D1_DATABASE_ID: '00000000-0000-0000-0000-000000000000' },
		{ D1_DATABASE_ID: 'not-an-id' }, { ACCESS_AUD: '' }, { ADMIN_EMAIL: 'invalid' },
		{ ACCESS_TEAM_DOMAIN: 'https://evil.example.com' },
	]) assert.throws(() => configureDeploy(config, { ...env, ...patch }));
});

test('validates credentials without including them in errors', () => {
	const secrets = {
		CLOUDFLARE_API_TOKEN: 'test-token',
		CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
		WEBHOOK_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
	};
	assert.doesNotThrow(() => validateDeploySecrets(secrets));
	assert.throws(() => validateDeploySecrets({ ...secrets, WEBHOOK_MASTER_KEY: 'bad-key' }), /WEBHOOK_MASTER_KEY/);
	assert.throws(() => validateDeploySecrets({ ...secrets, CLOUDFLARE_API_TOKEN: '' }), /CLOUDFLARE_API_TOKEN/);
});
