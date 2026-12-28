import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError, db, id, ok, sha, type AppEnv, type Bindings, type Ctx } from './core';
import { domains, grants, mailboxCredentials, mailboxes, sessions, users } from './schema';
import { emailSchema } from '../shared/contracts';
import { verifyAccessToken } from './access';
import { resolveIdentity } from './auth';

const COOKIE = '__Host-ym_session';
const LOCAL_ISSUER = 'local:mailbox';
const SESSION_SECONDS = 12 * 60 * 60;
const cookieOptions = { secure: true, httpOnly: true, sameSite: 'Lax' as const, path: '/' };
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => Uint8Array.from(s.match(/../g) || [], b => parseInt(b, 16));
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const passwordSchema = z.string().min(12, '密码至少需要 12 个字符').max(128, '密码最多 128 个字符');

async function passwordDigest(env: Bindings, password: string, salt: Uint8Array<ArrayBuffer>) {
	// A purpose-separated HMAC pepper protects password hashes if D1 is copied.
	let raw: Uint8Array<ArrayBuffer>;
	try { raw = Uint8Array.from(atob(env.WEBHOOK_MASTER_KEY || ''), c => c.charCodeAt(0)); }
	catch { throw new ApiError(503, 'AUTH_CONFIGURATION', '登录密钥配置无效'); }
	if (raw.length !== 32) throw new ApiError(503, 'AUTH_CONFIGURATION', '登录密钥配置无效');
	const enc = new TextEncoder();
	const master = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const pepper = await crypto.subtle.sign('HMAC', master, enc.encode('mailbox-password-v1'));
	const passwordKey = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array([...salt, ...new Uint8Array(pepper)]), iterations: 100000 },
		await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']), 256);
	return new Uint8Array(passwordKey);
}
export async function hashPassword(env: Bindings, password: string) {
	passwordSchema.parse(password);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	return `v1:${hex(salt)}:${hex(await passwordDigest(env, password, salt))}`;
}
async function verifyPassword(env: Bindings, password: string, stored: string | null) {
	const match = stored?.match(/^v1:([a-f0-9]{32}):([a-f0-9]{64})$/);
	const actual = await passwordDigest(env, password, unhex(match?.[1] || '0'.repeat(32)));
	const expected = unhex(match?.[2] || '0'.repeat(64));
	let diff = 0;
	for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
	return !!match && diff === 0;
}

async function limit(c: Ctx, scope: string, value: string, max: number) {
	const key = await sha(`${scope}:${value}`), now = Date.now(), expiry = now + 15 * 60_000;
	const row = await c.env.DB.prepare(`INSERT INTO login_limits (key, attempts, expiresAt) VALUES (?, 1, ?)
		ON CONFLICT(key) DO UPDATE SET attempts = CASE WHEN expiresAt <= ? THEN 1 ELSE attempts + 1 END,
		expiresAt = CASE WHEN expiresAt <= ? THEN excluded.expiresAt ELSE expiresAt END RETURNING attempts`)
		.bind(key, expiry, now, now).first<{ attempts: number }>();
	if (!row || row.attempts > max) throw new ApiError(429, 'LOGIN_RATE_LIMIT', '尝试次数过多，请 15 分钟后重试');
}
async function issueSession(c: Ctx, userId: string, maxAge = SESSION_SECONDS, passwordHash?: string) {
	const token = randomToken();
	const hash = await sha(token), expires = Date.now() + maxAge * 1000;
	if (passwordHash) {
		// A concurrent password reset must not be able to leave a new session behind.
		const result = await c.env.DB.prepare(`INSERT INTO sessions (hash, userId, expiresAt)
			SELECT ?, userId, ? FROM mailbox_credentials WHERE userId = ? AND passwordHash = ?`)
			.bind(hash, expires, userId, passwordHash).run();
		if (!result.meta.changes) throw new ApiError(401, 'INVALID_LOGIN', '请重新登录');
	} else await db(c.env).insert(sessions).values({ hash, userId, expiresAt: expires });
	setCookie(c, COOKIE, token, { ...cookieOptions, maxAge });
}
export async function sessionIdentity(c: Ctx) {
	const token = getCookie(c, COOKIE);
	if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
	const row = await db(c.env).select({ id: users.id, email: users.email, emailVerified: users.emailVerified, issuer: users.issuer })
		.from(sessions).innerJoin(users, eq(users.id, sessions.userId))
		.where(and(eq(sessions.hash, await sha(token)), gt(sessions.expiresAt, Date.now()))).get();
	if (!row || !row.emailVerified) return null;
	if (row.issuer === LOCAL_ISSUER) {
		const enabled = await db(c.env).select({ id: mailboxes.id }).from(mailboxCredentials)
			.innerJoin(mailboxes, eq(mailboxes.id, mailboxCredentials.mailboxId)).innerJoin(domains, eq(domains.id, mailboxes.domainId))
			.where(and(eq(mailboxCredentials.userId, row.id), eq(mailboxes.enabled, true), eq(domains.enabled, true))).get();
		if (!enabled) return null;
	}
	return row;
}

export const localAuth = new Hono<AppEnv>();
localAuth.get('/access', async (c) => {
	const token = c.req.header('Cf-Access-Jwt-Assertion');
	if (!token) throw new ApiError(401, 'UNAUTHENTICATED', '请通过 Cloudflare Access 登录');
	const identity = await verifyAccessToken(token, c.env);
	const row = await resolveIdentity(c.env, { ...identity, email_verified: true }, identity.issuer);
	await issueSession(c, row.id, Math.max(1, Math.min(3600, Math.floor((identity.expiresAt - Date.now()) / 1000))));
	return c.redirect('/', 303);
});
localAuth.post('/login', async (c) => {
	const input = z.object({ email: emailSchema, password: z.string().min(1).max(128) }).parse(await c.req.json());
	await limit(c, 'ip', c.req.header('CF-Connecting-IP') || 'unknown', 20);
	await limit(c, 'email', input.email, 8);
	const row = await db(c.env).select({ userId: users.id, hash: mailboxCredentials.passwordHash, enabled: mailboxes.enabled, domainEnabled: domains.enabled })
		.from(mailboxCredentials).innerJoin(users, eq(users.id, mailboxCredentials.userId))
		.innerJoin(mailboxes, eq(mailboxes.id, mailboxCredentials.mailboxId)).innerJoin(domains, eq(domains.id, mailboxes.domainId))
		.where(and(eq(users.email, input.email), eq(users.issuer, LOCAL_ISSUER))).get();
	if (!(await verifyPassword(c.env, input.password, row?.hash || null)) || !row?.enabled || !row.domainEnabled)
		throw new ApiError(401, 'INVALID_LOGIN', '邮箱或密码错误');
	await issueSession(c, row.userId, SESSION_SECONDS, row.hash!);
	return c.json(ok(true));
});
localAuth.post('/activate', async (c) => {
	await limit(c, 'activate-ip', c.req.header('CF-Connecting-IP') || 'unknown', 20);
	const input = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), password: passwordSchema }).parse(await c.req.json());
	const hash = await sha(input.token), now = Date.now();
	const row = await db(c.env).select({ userId: mailboxCredentials.userId }).from(mailboxCredentials)
		.innerJoin(mailboxes, eq(mailboxes.id, mailboxCredentials.mailboxId)).innerJoin(domains, eq(domains.id, mailboxes.domainId))
		.where(and(eq(mailboxCredentials.inviteHash, hash), gt(mailboxCredentials.inviteExpiresAt, now), eq(mailboxes.enabled, true), eq(domains.enabled, true))).get();
	if (!row) throw new ApiError(400, 'INVALID_INVITE', '激活链接已失效，请联系管理员重新生成');
	const passwordHash = await hashPassword(c.env, input.password);
	const claimed = await db(c.env).update(mailboxCredentials).set({ passwordHash, inviteHash: null, inviteExpiresAt: null })
		.where(and(eq(mailboxCredentials.inviteHash, hash), gt(mailboxCredentials.inviteExpiresAt, Date.now()))).returning().get();
	if (!claimed) throw new ApiError(400, 'INVALID_INVITE', '激活链接已使用或过期');
	await issueSession(c, row.userId, SESSION_SECONDS, passwordHash);
	return c.json(ok(true));
});
localAuth.post('/logout', async (c) => {
	const token = getCookie(c, COOKIE);
	if (token) await db(c.env).delete(sessions).where(eq(sessions.hash, await sha(token)));
	deleteCookie(c, COOKIE, cookieOptions);
	return c.json(ok(true));
});

export async function createMailboxInvite(env: Bindings, mailboxId: string) {
	const conn = db(env);
	const box = await conn.select({ id: mailboxes.id, address: mailboxes.address, enabled: mailboxes.enabled, domainEnabled: domains.enabled })
		.from(mailboxes).innerJoin(domains, eq(domains.id, mailboxes.domainId)).where(eq(mailboxes.id, mailboxId)).get();
	if (!box || !box.enabled || !box.domainEnabled) throw new ApiError(404, 'NOT_FOUND', '邮箱不存在或已停用');
	if (box.address === emailSchema.safeParse(env.ADMIN_EMAIL).data) throw new ApiError(409, 'IDENTITY_CONFLICT', '管理员请使用 Cloudflare 登录');
	await conn.insert(users).values({ id: id(), email: box.address, issuer: LOCAL_ISSUER, subject: box.id, emailVerified: true, createdAt: Date.now() }).onConflictDoNothing();
	const user = await conn.select().from(users).where(eq(users.email, box.address)).get();
	if (!user || (user.issuer && (user.issuer !== LOCAL_ISSUER || user.subject !== box.id)))
		throw new ApiError(409, 'IDENTITY_CONFLICT', '此邮箱已绑定其他身份');
	const token = randomToken(), inviteHash = await sha(token), expires = Date.now() + 86400_000;
	await conn.batch([
		conn.update(users).set({ issuer: LOCAL_ISSUER, subject: box.id, emailVerified: true }).where(eq(users.id, user.id)),
		conn.insert(mailboxCredentials).values({ mailboxId: box.id, userId: user.id, passwordHash: null, inviteHash, inviteExpiresAt: expires })
			.onConflictDoUpdate({ target: mailboxCredentials.mailboxId, set: { passwordHash: null, inviteHash, inviteExpiresAt: expires } }),
		conn.delete(sessions).where(eq(sessions.userId, user.id)),
		conn.insert(grants).values({ id: id(), userId: user.id, mailboxId: box.id, canRead: true, canSend: true }).onConflictDoUpdate({
			target: [grants.userId, grants.mailboxId], set: { canRead: true, canSend: true },
		}),
	]);
	return { token, expiresAt: expires };
}
