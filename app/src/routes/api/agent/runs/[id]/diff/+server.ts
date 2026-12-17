// [WHY 2026-12-06] 로컬 에이전트 브랜치의 변경(origin/main 과의 merge-base 기준) + 아직 커밋 안 된 파일.
// [WHY 2026-12-10] 보관된 실행은 읽기 전용 — 워크트리가 없어 diff 는 거부한다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ARCHIVED_ERR, isArchivedRun, runDiff } from '#lib/server/local-agent.ts';

export const GET: RequestHandler = async ({ params }) => {
	try {
		if (isArchivedRun(params.id)) throw new Error(ARCHIVED_ERR);
		return json(await runDiff(params.id));
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};
