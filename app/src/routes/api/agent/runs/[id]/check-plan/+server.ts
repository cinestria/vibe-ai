// [WHY 2026-12-09] 병합 다이얼로그가 «무엇을 검사할지» 미리 보여 준다 — 서버가 바뀐 파일로 고른 자동 검사(`checkPlan`).
// [WHY 2026-12-10] 보관된 실행은 읽기 전용 — 병합 경로의 검사이므로 거부한다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ARCHIVED_ERR, checkPlan, isArchivedRun } from '#lib/server/local-agent.ts';

export const GET: RequestHandler = async ({ params }) => {
	try {
		if (isArchivedRun(params.id)) throw new Error(ARCHIVED_ERR);
		const p = await checkPlan(params.id);
		return json({ steps: p.steps, unchecked: p.unchecked, files: p.files.length });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};
