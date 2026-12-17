// [WHY 2026-12-09] 로컬 에이전트 정리(사용자 «워크트리 정리나 세션 정리 버튼») — GET = 계획(실행마다 정리 가능 / 남기는 사유),
//   POST {ids} = 정리(서버가 지우기 직전에 다시 판정한다 — main 에 없는 것이 있으면 손대지 않는다).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { AgentUnavailable, cleanupPlan, cleanupRuns, reqTarget } from '#lib/server/local-agent.ts';
import { termKill } from '#lib/server/local-agent-term.ts';
import { TARGET_COOKIE } from '#lib/server/agentd.ts';

const fail = (e: unknown) => json({ error: String((e as Error).message ?? e) }, { status: e instanceof AgentUnavailable ? 503 : 400 });

export const GET: RequestHandler = async ({ cookies }) => {
	try {
		return json({ items: await cleanupPlan(reqTarget(cookies.get(TARGET_COOKIE))) }); // 화면에서 고른 대상의 실행만
	} catch (e) {
		return fail(e);
	}
};

export const POST: RequestHandler = async ({ request, cookies }) => {
	const b = (await request.json().catch(() => ({}))) as { ids?: unknown };
	if (!Array.isArray(b.ids) || !b.ids.every((x) => typeof x === 'string' && /^[\w-]+$/.test(x))) return json({ error: 'ids 값이 잘못됐다' }, { status: 400 });
	try {
		return json(await cleanupRuns(reqTarget(cookies.get(TARGET_COOKIE)), b.ids as string[], termKill)); // 지우기로 정한 실행만 — 워크트리를 지우기 전에 그 안의 셸부터
	} catch (e) {
		return fail(e);
	}
};
