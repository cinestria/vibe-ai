// [WHY 2026-12-10] 백그라운드 작업 목록(화면 «백그라운드 N» 패널) — 등록은 모델이 bin/agent-bg 로 하고(실행 전용 유닉스 소켓),
//   여기서는 사람이 보는 목록만. 서버 재시작 뒤 확인(lost · exit 파일)은 listBgJobs 가 먼저 한다(local-agent-bg.ts).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ARCHIVED_ERR, isArchivedRun } from '#lib/server/local-agent.ts';
import { listBgJobs } from '#lib/server/local-agent-bg.ts';

export const GET: RequestHandler = ({ params }) => {
	try {
		if (isArchivedRun(params.id)) throw new Error(ARCHIVED_ERR);
		return json({ jobs: listBgJobs(params.id) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};