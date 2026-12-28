import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ApiError, type Bindings, type Ctx } from './core';
import { resolveIdentity } from './auth';
import { emailSchema } from '../shared/contracts';
import { sessionIdentity } from './local-auth';

type KeySet = ReturnType<typeof createRemoteJWKSet>;
const keySets = new Map<string, KeySet>();

export function accessConfiguration(env: Pick<Bindings, 'ACCESS_TEAM_DOMAIN' | 'ACCESS_AUD'>) {
	const issuer = env.ACCESS_TEAM_DOMAIN;
	const audience = env.ACCESS_AUD;
	if (!issuer || !/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/.test(issuer) ||
		!audience || !/^[a-f0-9]{64}$/i.test(audience))
		throw new ApiError(503, 'ACCESS_CONFIGURATION', 'Cloudflare Access 配置无效');
	return { issuer, audience };
}

export async function verifyAccessToken(token: string, env: Pick<Bindings, 'ACCESS_TEAM_DOMAIN' | 'ACCESS_AUD'>) {
	const { issuer, audience } = accessConfiguration(env);
	let keys = keySets.get(issuer);
	if (!keys) {
		keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), { timeoutDuration: 5000 });
		keySets.set(issuer, keys);
	}
	try {
		const { payload } = await jwtVerify(token, keys, {
			issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub', 'email'],
		});
		const email = emailSchema.safeParse(payload.email);
		if (payload.type !== 'app' || typeof payload.sub !== 'string' || !payload.sub || !email.success)
			throw new Error('Invalid Access identity');
		return { issuer, sub: payload.sub, email: email.data, expiresAt: (payload.exp as number) * 1000 };
	} catch {
		throw new ApiError(401, 'UNAUTHENTICATED', '请通过 Cloudflare Access 登录');
	}
}

export async function authenticate(c: Ctx) {
	const session = await sessionIdentity(c);
	if (session) {
		const adminEmail = emailSchema.safeParse(c.env.ADMIN_EMAIL);
		const user = { id: session.id, email: session.email, emailVerified: session.emailVerified,
			isAdmin: session.issuer === c.env.ACCESS_TEAM_DOMAIN && adminEmail.success && session.email === adminEmail.data };
		c.set('user', user);
		return user;
	}
	const token = c.req.header('Cf-Access-Jwt-Assertion');
	if (!token) throw new ApiError(401, 'UNAUTHENTICATED', '请通过 Cloudflare Access 登录');
	const identity = await verifyAccessToken(token, c.env);
	const row = await resolveIdentity(c.env, { ...identity, email_verified: true }, identity.issuer);
	const adminEmail = emailSchema.safeParse(c.env.ADMIN_EMAIL);
	const user = { id: row.id, email: row.email, emailVerified: row.emailVerified, isAdmin: adminEmail.success && row.email === adminEmail.data };
	c.set('user', user);
	return user;
}
