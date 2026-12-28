import { beforeEach, describe, it, expect } from 'vitest';
import { SignJWT } from 'jose';
import { eq } from 'drizzle-orm';
import { testEnv, seed, request, admin, reader, accessToken } from './helpers';
import { privateKey } from './access-keys';
import { db } from '../src/server/core';
import { users } from '../src/server/schema';
import { resolveIdentity } from '../src/server/auth';
import { verifyAccessToken } from '../src/server/access';

const issuer = 'https://test-team.cloudflareaccess.com';
describe('Cloudflare Access identity', () => {
	beforeEach(seed);
	it('requires a signed application token and binds existing grants', async () => {
		expect((await request('/api/me', null)).status).toBe(401);
		const res = await request('/api/me', reader);
		expect((await res.json() as any).data).toMatchObject({ id: reader.id, email: reader.email, isAdmin: false });
		const row = await db(testEnv()).select().from(users).where(eq(users.id, reader.id)).get();
		expect(row).toMatchObject({ issuer, subject: reader.id, emailVerified: true });
	});
	it('rejects forged, expired, wrong audience, wrong issuer and service tokens', async () => {
		const now = Math.floor(Date.now() / 1000);
		const sign = (claims: Record<string, unknown>) => new SignJWT({
			iss: issuer, aud: 'a'.repeat(64), sub: admin.id, email: admin.email, type: 'app', iat: now, exp: now + 60, ...claims,
		}).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).sign(privateKey);
		for (const claims of [{ exp: now - 60 }, { aud: 'b'.repeat(64) }, { iss: 'https://evil.test' }, { type: 'org' }, { sub: '' }, { email: 'invalid' }])
			await expect(verifyAccessToken(await sign(claims), testEnv())).rejects.toThrow();
		const token = await accessToken(admin);
		const parts = token.split('.');
		parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
		await expect(verifyAccessToken(parts.join('.'), testEnv())).rejects.toThrow();
	});
	it('fails closed for invalid configuration and conflicting identities', async () => {
		await expect(verifyAccessToken(await accessToken(admin), { ...testEnv(), ACCESS_AUD: '' })).rejects.toThrow();
		await resolveIdentity(testEnv(), { sub: reader.id, email: reader.email, email_verified: true }, issuer);
		await expect(resolveIdentity(testEnv(), { sub: 'other', email: reader.email, email_verified: true }, issuer)).rejects.toThrow('已绑定其他身份');
	});
	it('grants admin only to the configured verified identity', async () => {
		const res = await request('/api/me', admin);
		expect((await res.json() as any).data.isAdmin).toBe(true);
		for (const ADMIN_EMAIL of ['', 'invalid', reader.email]) {
			const bindings = { ...testEnv(), ADMIN_EMAIL };
			expect((await request('/api/admin/domains', admin, 'GET', undefined, {}, bindings)).status).toBe(403);
		}
	});
});
