import type { Handle } from '@sveltejs/kit/hooks';
import { redirect } from '@sveltejs/kit';
import { dev } from '$app/env';
import * as env from '$app/env/private'; // [WHY 2026-12-11] SvelteKit 3 — 선언 = src/env.ts
import { SESSION_COOKIE, verifySession } from '#lib/server/auth.ts';
import { isAgentPath, proxyAgentd, resolveAgentd, role, TARGET_COOKIE } from '#lib/server/agentd.ts';
import { initChatScheduler } from '#lib/server/llm-schedule.ts';

// [WHY 2026-12-11] vibe-ai 경로 세 개(VIBE_AI_TARGET · _TARGET_CONFIG · _DATA · _HOME)는 app/.env 에 둔다 — Vite·SvelteKit 은 그 값을 $app/env/private 로만 주고
//   process.env 에는 싣지 않는다. 서버 모듈(./lib/server/target.ts)과 이 서버가 띄우는 bin/* 가 같은 값을 보게 기동 때 process.env 로 옮긴다
//   (셸에서 이미 준 값이 이긴다 — bin/lib/target.sh 와 같은 우선순위).
for (const k of ['VIBE_AI_HOME', 'VIBE_AI_TARGET', 'VIBE_AI_TARGET_CONFIG', 'VIBE_AI_DATA', 'VIBE_AI_PROFILE_DIR', 'SCHED_DATABASE_URL', 'SCHED_ENV_FILE', 'VIBE_AI_AGENTD_URL', 'VIBE_AI_AGENTDS'] as const)
	if (!process.env[k] && env[k]) process.env[k] = env[k];

// [WHY 2026-12-17] Chat 예약의 시계 — 실행 데몬(데몬 주소 없이 뜬 웹 앱이면 그 웹 앱)에서만 선다(넘기는 웹 앱 · Vercel · 시험은 initChatScheduler 가 거른다).
//   데몬은 뜰 때 /api/agent/runs 를 한 번 불러 이 파일을 읽으므로 그때 선다. 데이터 폴더 값을 옮긴 뒤에.
initChatScheduler();

// [WHY] Vercel Hobby 플랜은 프로덕션 도메인을 막지 못함(Standard Protection = production 제외).
// 무료로 프로덕션 포함 전체를 보호하려고 앱 레벨 게이트를 둔다. Basic Auth는 30일 세션
// 만료를 못 다루므로 쿠키 세션 방식: 비번 맞으면 /login에서 30일 서명 쿠키 발급,
// 이후 그 쿠키만 검증. ADMIN_PASSWORD 미설정 시 게이트 비활성.
// [WHY] 로컬 dev(vite dev)는 ADMIN_PASSWORD가 .env에 있어도 항상 통과 — 본인 머신 보호 불필요,
// 비번 입력 번거로움 제거. 게이트는 프로덕션(빌드) 전용. (signal과 동일 정책)
const handle: Handle = async ({ event, resolve }) => {
	const password = env.ADMIN_PASSWORD;

	if (password && !dev) {
		const secret = env.ADMIN_SESSION_SECRET || password;
		const authed = verifySession(event.cookies.get(SESSION_COOKIE), secret, Date.now());
		event.locals.authed = authed;

		const path = event.url.pathname;
		// [WHY] 로그인 경로와 정적 자산(/_app, favicon)은 통과시켜야 로그인 화면이 렌더된다
		const isPublic =
			path === '/login' ||
			path.startsWith('/_app/') ||
			path === '/favicon.ico' ||
			path === '/favicon.png';

		if (!authed && !isPublic) {
			throw redirect(303, '/login');
		}
	}

	// [WHY 2026-12-11] 실행 데몬 나누기(lib/server/agentd.ts) — 데몬은 /api/agent/* 만 받고, 웹 앱은 그 경로를 데몬으로 넘긴다.
	const p = event.url.pathname;
	if (role() === 'agentd' && !isAgentPath(p))
		return new Response('vibe-ai 실행 데몬(agentd) — 화면은 웹 앱(5180)에서 연다\n', { status: 404 });
	// [WHY 2026-12-12] 데몬은 하나 — 고른 대상(쿠키)은 머리째 넘어가 데몬이 가른다. 옛 «대상마다 데몬» 구성이면 그 대상의 데몬으로(resolveAgentd).
	const agentd = isAgentPath(p) ? await resolveAgentd(event.cookies.get(TARGET_COOKIE)) : null;
	if (agentd) return proxyAgentd(event.request, event.url, agentd.url);

	// [WHY] dev 진단용 액세스 로그(/api/ 한정): 무한 스피너가 "서버 지연"인지 "브라우저 커넥션 풀
	//   고갈(요청이 서버에 도달조차 안 함, devtools엔 Stalled)"인지 vite 터미널에서 즉시 구분한다.
	if (dev && event.url.pathname.startsWith('/api/')) {
		const t0 = performance.now();
		const res = await resolve(event);
		console.log(
			`[api] ${event.request.method} ${event.url.pathname}${event.url.search} → ${res.status} ${(performance.now() - t0).toFixed(0)}ms`
		);
		return res;
	}

	return resolve(event);
};

export { handle };
