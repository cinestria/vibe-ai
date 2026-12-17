import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
// 목록 = 메모리(데몬 주소 없음 → 한 프로세스 구성 · llm-schedule 대신 가짜)
vi.mock('./agentd', () => ({ role: () => 'web', agentdUrl: () => null }));
vi.mock('./llm-schedule', () => ({
	listChatSchedules: () => [{ id: 'c1', target: '', title: '아침 뉴스', prompt: '뉴스 정리', when: { kind: 'daily', time: '09:00' }, enabled: true, prefs: {}, created: '', history: [] }]
}));
const { runSchedTool, SCHED_TOOL_DEF } = await import('./llm-schedule-tool');

const L = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

describe('schedule_chat — 예약 «제안»(저장은 사람이 카드를 누를 때)', () => {
	it('맞는 인자 → 제안 · 모델에게는 «아직 저장 전»을 알린다', async () => {
		const r = await runSchedTool('schedule_chat', JSON.stringify({ title: '아침 경제 뉴스', prompt: '어제 주요 경제 뉴스를 정리해 줘', when: { kind: 'daily', time: '09:00' } }), undefined, L(2026, 12, 17, 23));
		expect(r.ok).toBe(true);
		expect(r.proposal).toEqual({ op: 'create', title: '아침 경제 뉴스', prompt: '어제 주요 경제 뉴스를 정리해 줘', when: { kind: 'daily', time: '09:00' } });
		expect(r.summary).toContain('내일 오전 9:00');
		expect(r.content).toContain('아직 반영되지 않았다');
	});
	it('제목이 비면 질문 첫 줄', async () => {
		expect((await runSchedTool('schedule_chat', JSON.stringify({ prompt: '첫 줄\n둘째', when: { kind: 'weekdays', time: '08:30' } }))).proposal?.title).toBe('첫 줄');
	});
	it('틀린 언제 · 지난 한 번 · 빈 질문 · JSON 아님 → 제안 없이 고칠 점', async () => {
		for (const raw of [
			JSON.stringify({ prompt: 'x', when: { kind: 'daily', time: '25:00' } }),
			JSON.stringify({ prompt: 'x', when: { kind: 'once', at: '2026-12-01T09:00' } }),
			JSON.stringify({ prompt: ' ', when: { kind: 'daily', time: '09:00' } }),
			'{'
		]) {
			const r = await runSchedTool('schedule_chat', raw, undefined, L(2026, 12, 17, 23));
			expect(r.ok).toBe(false);
			expect(r.proposal).toBeUndefined();
		}
	});
	it('도구 이름', () => expect(SCHED_TOOL_DEF.function.name).toBe('schedule_chat'));
});

describe('schedule_list · schedule_change', () => {
	it('목록 · 고치기 제안 · 없는 id', async () => {
		expect((await runSchedTool('schedule_list', '{}')).content).toContain('id=c1 «아침 뉴스»');
		const r = await runSchedTool('schedule_change', JSON.stringify({ op: 'update', id: 'c1', when: { kind: 'daily', time: '08:00' } }));
		expect(r.proposal).toMatchObject({ op: 'update', id: 'c1', patch: { when: { kind: 'daily', time: '08:00' } } });
		expect(r.summary).toContain('매일 오전 9:00 → 매일 오전 8:00');
		expect((await runSchedTool('schedule_change', JSON.stringify({ op: 'delete', id: 'zz' }))).ok).toBe(false);
	});
});
