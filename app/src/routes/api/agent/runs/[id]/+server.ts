// [WHY 2026-12-12] 실행 하나의 메타(대상 포함) — 화면이 고른 대상(쿠키)과 다른 대상의 실행을 열었을 때 헤더 · «/» 목록이 그 실행의 대상을 알게
//   (목록 GET /api/agent/runs 는 고른 대상의 것뿐이다 · lib/server/local-agent.ts runSummary).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runSummary } from '#lib/server/local-agent.ts';

export const GET: RequestHandler = ({ params }) => {
	const run = runSummary(params.id);
	return run ? json({ run }) : json({ error: `실행 ${params.id} 가 없다` }, { status: 404 });
};
