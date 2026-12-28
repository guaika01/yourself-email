import { beforeEach, describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { admin, request, seed, testEnv } from './helpers';
import { db } from '../src/server/core';
import { mailboxCredentials } from '../src/server/schema';

const password = 'a long test password 123!';
const json = async (res: Response) => (await res.json() as any).data;
const cookie = (res: Response) => res.headers.get('set-cookie')!.split(';')[0];
describe('independent mailbox login', () => {
	beforeEach(seed);
	it('activates once, restricts access to the mailbox and never grants admin', async () => {
		expect((await request('/api/admin/mailboxes/box1/invite', null, 'POST')).status).toBe(401);
		const invite = await json(await request('/api/admin/mailboxes/box1/invite', admin, 'POST'));
		const activated = await request('/api/auth/activate', null, 'POST', { token: invite.token, password });
		expect(activated.status).toBe(200);
		expect(activated.headers.get('set-cookie')).toContain('HttpOnly');
		expect((await request('/api/auth/activate', null, 'POST', { token: invite.token, password })).status).toBe(400);
		const headers = { Cookie: cookie(activated) };
		expect(await json(await request('/api/me', null, 'GET', undefined, headers))).toMatchObject({ email: 'hello@one.test', isAdmin: false });
		expect((await request('/api/admin/domains', null, 'GET', undefined, headers)).status).toBe(403);
		expect((await json(await request('/api/mailboxes', null, 'GET', undefined, headers))).map((b: any) => b.id)).toEqual(['box1']);
		expect((await request('/api/auth/login', null, 'POST', { email: 'hello@one.test', password: 'wrong password' })).status).toBe(401);
		const login = await request('/api/auth/login', null, 'POST', { email: 'HELLO@ONE.TEST', password });
		expect(login.status).toBe(200);
		const stored = await db(testEnv()).select().from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, 'box1')).get();
		expect(stored?.passwordHash).toMatch(/^v1:[a-f0-9]{32}:[a-f0-9]{64}$/);
		expect(stored?.inviteHash).toBeNull();
	});
	it('reset revokes sessions and invalidates old credentials', async () => {
		const first = await json(await request('/api/admin/mailboxes/box1/invite', admin, 'POST'));
		const activated = await request('/api/auth/activate', null, 'POST', { token: first.token, password });
		const headers = { Cookie: cookie(activated) };
		const reset = await json(await request('/api/admin/mailboxes/box1/invite', admin, 'POST'));
		expect(reset.token).not.toBe(first.token);
		expect((await request('/api/me', null, 'GET', undefined, headers)).status).toBe(401);
		expect((await request('/api/auth/login', null, 'POST', { email: 'hello@one.test', password })).status).toBe(401);
		expect((await request('/api/auth/activate', null, 'POST', { token: reset.token, password: 'a different long password' })).status).toBe(200);
	});
	it('rejects cross-origin writes and rate limits failed attempts', async () => {
		expect((await request('/api/auth/login', null, 'POST', { email: 'hello@one.test', password }, { Origin: 'https://evil.test' })).status).toBe(403);
		for (let i = 0; i < 8; i++) expect((await request('/api/auth/login', null, 'POST', { email: 'missing@one.test', password })).status).toBe(401);
		expect((await request('/api/auth/login', null, 'POST', { email: 'missing@one.test', password })).status).toBe(429);
	});
});
