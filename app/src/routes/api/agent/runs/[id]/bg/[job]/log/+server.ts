// [WHY 2026-12-10] 백그라운드 작업 출력 꼬리(패널이 돌는 동안 2초마다) — runs/<runId>.bg/<jobId>.log 의 뒤 N줄(실행 폴더 밖 — local-agent-paths.ts [WHY 2026-12-11])(?tail=).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ARCHIVED_ERR, isArchivedRun } from '#lib/server/local-agent.ts';
import { readBgLog } from '#lib/server/local-agent-bg.ts';

export const GET: RequestHandler = ({ params, url }) => {
	try {
		if (isArchivedRun(params.id)) throw new Error(ARCHIVED_ERR);
		const tail = Math.min(1000, Math.max(1, Number(url.searchParams.get('tail')) || 60));
		return json({ text: readBgLog(params.id, params.job ?? '', tail) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};