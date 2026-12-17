// [WHY 2026-12-17] 예약 작업 하나 — 고치기(제목 · 지시 · 언제 · 켜기/끄기 · 실행 설정) · 지우기. 지워도 이미 띄운 실행은 그대로다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { deleteSchedule, updateSchedule, type SchedInput } from '#lib/server/local-agent-schedule.ts';

const ID_RE = /^[\w-]+$/;

export const PATCH: RequestHandler = async ({ params, request, url }) => {
	if (!ID_RE.test(params.id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	try {
		const b = (await request.json().catch(() => ({}))) as SchedInput;
		return json({ schedule: updateSchedule(params.id, b, url.origin) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};

export const DELETE: RequestHandler = ({ params }) => {
	if (!ID_RE.test(params.id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	try {
		deleteSchedule(params.id);
		return json({ ok: true });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};
