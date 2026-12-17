import { fail, redirect } from '@sveltejs/kit';
import { dev } from '$app/env';
import * as env from '$app/env/private'; // [WHY 2026-12-11] SvelteKit 3 — 선언 = src/env.ts
import { SESSION_COOKIE, SESSION_MAX_AGE, signSession } from '#lib/server/auth.ts';
import type { Actions, PageServerLoad } from './$types';

// [WHY] 게이트 미설정이거나 이미 로그인된 사용자는 로그인 화면 볼 필요 없음 → 홈으로
export const load: PageServerLoad = ({ locals }) => {
	if (!env.ADMIN_PASSWORD || locals.authed) throw redirect(303, '/');
};

export const actions: Actions = {
	default: async ({ request, cookies }) => {
		const password = env.ADMIN_PASSWORD;
		if (!password) throw redirect(303, '/');

		const data = await request.formData();
		const pw = String(data.get('password') ?? '');
		if (pw !== password) return fail(401, { error: '비밀번호가 올바르지 않습니다.' });

		const secret = env.ADMIN_SESSION_SECRET || password;
		const exp = Date.now() + SESSION_MAX_AGE * 1000;
		cookies.set(SESSION_COOKIE, signSession(exp, secret), {
			path: '/',
			httpOnly: true,
			secure: !dev, // [WHY] 로컬 http dev에선 Secure 끄기
			sameSite: 'lax',
			maxAge: SESSION_MAX_AGE
		});
		throw redirect(303, '/');
	}
};
