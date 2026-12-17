// [WHY 2026-12-12] 입력창 «/» 목록 — 세션이 보는 프로젝트 스킬 + 내장 슬래시 명령(lib/server/local-agent-skills.ts).
// [WHY 2026-12-12] 사용자 «vibe-ai 세션인데도 불구하고 / 를 입력하면 다른 대상 스킬들이 뜸» — 실행을 열어 둔 채 대상을 바꾸면 쿠키는
//   새 대상인데 이어서 지시는 그 실행의 대상에서 돈다 ⇒ ?run=<id> 가 있으면 그 실행의 대상 것을 준다(없는 실행이면 쿠키 대상).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listSlash } from '#lib/server/local-agent-skills.ts';
import { runSummary } from '#lib/server/local-agent.ts';
import { pickTarget, TargetUnavailable } from '#lib/server/target.ts';
import { TARGET_COOKIE } from '#lib/server/agentd.ts';

export const GET: RequestHandler = async ({ cookies, url }) => {
	try {
		const id = url.searchParams.get('run');
		const t = (id && runSummary(id)?.target) || pickTarget(cookies.get(TARGET_COOKIE));
		return json({ target: t, items: listSlash(t) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: e instanceof TargetUnavailable ? 503 : 400 });
	}
};
