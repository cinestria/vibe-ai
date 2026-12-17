// [WHY 2026-12-10] 백그라운드 작업 중지(패널 «중지» 버튼 · 확인창 후) — 실행기 프로세스 그룹 전체를 죽인다(자식 sleep·ssh 까지).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ARCHIVED_ERR, getRun, isArchivedRun } from '#lib/server/local-agent.ts';
import { stopBgJob } from '#lib/server/local-agent-bg.ts';

export const POST: RequestHandler = ({ params }) => {
	try {
		if (isArchivedRun(params.id)) throw new Error(ARCHIVED_ERR);
		getRun(params.id); // 없는 실행이면 여기서 죽는다
		stopBgJob(params.id, params.job ?? '');
		return json({ ok: true });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};