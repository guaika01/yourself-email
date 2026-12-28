import { useState, type FormEvent } from 'react';
import { Button } from '@heroui/react';
import { api, errorText, json } from './api';
import { Brand, Notice } from './ui';

export function MailboxLogin({ activationToken, initialError }: { activationToken: string; initialError: string }) {
	const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [confirm, setConfirm] = useState('');
	const [error, setError] = useState(initialError), [busy, setBusy] = useState(false);
	async function submit(event: FormEvent) {
		event.preventDefault();
		if (busy) return;
		if (activationToken && password !== confirm) { setError('两次密码不一致'); return; }
		setBusy(true); setError('');
		try {
			await api(activationToken ? '/auth/activate' : '/auth/login', json('POST', activationToken ? { token: activationToken, password } : { email, password }));
			window.location.replace('/');
		} catch (e) { setError(errorText(e)); setBusy(false); }
	}
	return <div className="login-page">
		<div className="login-card">
			<Brand /><span className="eyebrow">YOUR MAIL, YOUR SPACE</span>
			<h1>{activationToken ? '激活邮箱' : '登录邮箱'}</h1>
			<p>{activationToken ? '设置至少 12 位密码，完成邮箱激活。' : '使用你的邮箱地址和密码登录。'}</p>
			{error && <Notice error>{error}</Notice>}
			<form className="mailbox-login-form" onSubmit={submit}>
				{!activationToken && <label>邮箱地址<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>}
				<label>密码<input type="password" autoComplete={activationToken ? 'new-password' : 'current-password'} required minLength={activationToken ? 12 : undefined} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} /></label>
				{activationToken && <label>确认密码<input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={confirm} onChange={e => setConfirm(e.target.value)} /></label>}
				<Button type="submit" isDisabled={busy}>{activationToken ? '激活并登录' : '登录'}</Button>
			</form>
			{!activationToken && <button className="header-link" onClick={() => window.location.assign('/api/auth/access')}>管理员使用 Cloudflare 登录</button>}
			<small>{activationToken ? '链接仅能使用一次，有效期 24 小时。' : '首次使用请向管理员索取激活链接。'}</small>
		</div>
		<div className="login-art" aria-hidden><img className="login-art-image" src="/images/login-mailbox-sanctuary-v2.webp" alt="" /></div>
	</div>;
}
