// [WHY 2026-12-17] 예약 작업 목록 · 만들기 — `#lib/server/local-agent-schedule` 설명 참조. 대상 = 화면의 대상 고름(쿠키) · 실행 데몬이 받는다(/api/agent/*).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { AgentUnavailable, reqTarget, repoRoot } from '#lib/server/local-agent.ts';
import { createSchedule, listSchedules, type SchedInput } from '#lib/server/local-agent-schedule.ts';
import { TARGET_COOKIE } from '#lib/server/agentd.ts';
import { hostCommands } from '#lib/server/local-agent-host-cmd.ts';

const fail = (e: unknown) => json({ error: String((e as Error).message ?? e) }, { status: e instanceof AgentUnavailable ? 503 : 400 });

export const GET: RequestHandler = ({ cookies }) => {
	try {
		const t = reqTarget(cookies.get(TARGET_COOKIE));
		// commands = 먼저 돌릴 명령 허용 목록(대상 설정) — 예약 창의 고름 칸
		return json({ target: t, schedules: listSchedules(t), commands: hostCommands(t), now: new Date().toISOString() });
	} catch (e) {
		return fail(e);
	}
};

export const POST: RequestHandler = async ({ request, url, cookies }) => {
	try {
		const t = reqTarget(cookies.get(TARGET_COOKIE));
		repoRoot(t); // 깨진 대상 · 남의 프로세스가 주인이면 만들기 전에 멈춘다
		const b = (await request.json().catch(() => ({}))) as SchedInput;
		return json({ schedule: createSchedule(t, b, url.origin) });
	} catch (e) {
		return fail(e);
	}
};
