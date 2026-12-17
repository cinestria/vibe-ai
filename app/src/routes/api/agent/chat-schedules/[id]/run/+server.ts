// [WHY 2026-12-17] Chat 예약 «지금 실행» — 다음 예정은 그대로 두고 대화 하나를 만든다. 돌려준 id = 그 대화(답은 서버가 받아 쌓는다).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runChatScheduleNow, schedUnavailable } from '#lib/server/llm-schedule.ts';
import { ChatReqError } from '#lib/server/llm-chat-run.ts';

export const POST: RequestHandler = async ({ params }) => {
	const why = schedUnavailable();
	if (why) return json({ error: why }, { status: 503 });
	if (!/^[\w-]+$/.test(params.id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	try {
		return json({ id: await runChatScheduleNow(params.id) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: e instanceof ChatReqError ? e.status : 400 });
	}
};
