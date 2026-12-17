// [WHY 2026-12-17] Chat 예약 하나 — 고치기 · 지우기. 지워도 이미 만든 대화는 그대로다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { deleteChatSchedule, schedUnavailable, updateChatSchedule, type ChatSchedInput } from '#lib/server/llm-schedule.ts';

const ID_RE = /^[\w-]+$/;

export const PATCH: RequestHandler = async ({ params, request }) => {
	const why = schedUnavailable();
	if (why) return json({ error: why }, { status: 503 });
	if (!ID_RE.test(params.id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	try {
		const b = (await request.json().catch(() => ({}))) as ChatSchedInput;
		return json({ schedule: updateChatSchedule(params.id, b) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};

export const DELETE: RequestHandler = ({ params }) => {
	const why = schedUnavailable();
	if (why) return json({ error: why }, { status: 503 });
	if (!ID_RE.test(params.id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	try {
		deleteChatSchedule(params.id);
		return json({ ok: true });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};
