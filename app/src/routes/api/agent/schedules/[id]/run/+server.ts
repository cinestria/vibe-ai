// [WHY 2026-12-17] 예약 작업 «지금 실행» — 다음 예정은 그대로 두고 지금 새 작업 하나를 띄운다(Claude «예약됨»의 지금 실행과 같은 것).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { AgentUnavailable } from '#lib/server/local-agent.ts';
import { runScheduleNow } from '#lib/server/local-agent-schedule.ts';

export const POST: RequestHandler = async ({ params, url }) => {
	if (!/^[\w-]+$/.test(params.id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	try {
		return json(await runScheduleNow(params.id, url.origin)); // { id } 또는 먼저 돌릴 명령이 있으면 { pending: true }
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: e instanceof AgentUnavailable ? 503 : 400 });
	}
};
