import { and, eq, isNull } from 'drizzle-orm';
import { ApiError, db, id, type Bindings } from './core';
import { users } from './schema';
import { normalizeEmail } from '../shared/contracts';

export async function resolveIdentity(env: Bindings, info: { sub: string; email: string; email_verified: boolean }, identityIssuer: string) {
	if (!info.email_verified) throw new ApiError(403, 'EMAIL_UNVERIFIED', '请先在认证中心验证登录邮箱');
	const email = normalizeEmail(info.email),
		iss = identityIssuer,
		conn = db(env);
	const bound = await conn
		.select()
		.from(users)
		.where(and(eq(users.issuer, iss), eq(users.subject, info.sub)))
		.get();
	if (bound) {
		if (bound.email === email && bound.emailVerified) return bound;
		await conn.update(users).set({ email, emailVerified: true }).where(eq(users.id, bound.id));
		return { ...bound, email, emailVerified: true };
	}
	const pending = await conn.select().from(users).where(eq(users.email, email)).get();
	if (pending) {
		if (pending.issuer || pending.subject) throw new ApiError(409, 'IDENTITY_CONFLICT', '此邮箱已绑定其他身份，请联系管理员');
		const claimed = await conn
			.update(users)
			.set({ issuer: iss, subject: info.sub, emailVerified: true })
			.where(and(eq(users.id, pending.id), isNull(users.issuer), isNull(users.subject)))
			.returning()
			.get();
		if (!claimed) throw new ApiError(409, 'IDENTITY_CONFLICT', '身份已绑定，请重新登录');
		return claimed;
	}
	return conn
		.insert(users)
		.values({ id: id(), email, issuer: iss, subject: info.sub, emailVerified: true, createdAt: Date.now() })
		.returning()
		.get();
}
