// [WHY 2026-12-17] 사용자 «Chat 탭에도 만들어줘» — Chat 예약 목록(GET · 답하는 중인 대화 running) · 만들기(POST). 저장 · 시계 = #lib/server/llm-schedule.
//   [WHY 2026-12-17] 사용자 «데몬으로 옮겨» — 경로를 /api/agent/ 아래에 둔다: 웹 앱이 실행 데몬으로 넘기고, 시계 · 답 받기도 데몬에서 돈다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createChatSchedule, listChatSchedules, runningChats, schedUnavailable, type ChatSchedInput } from '#lib/server/llm-schedule.ts';

export const GET: RequestHandler = () => {
	const why = schedUnavailable();
	if (why) return json({ error: why }, { status: 503 });
	try {
		return json({ schedules: listChatSchedules(), running: runningChats() });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 500 });
	}
};

export const POST: RequestHandler = async ({ request }) => {
	const why = schedUnavailable();
	if (why) return json({ error: why }, { status: 503 });
	try {
		const b = (await request.json().catch(() => ({}))) as ChatSchedInput;
		return json({ schedule: createChatSchedule(b) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};
