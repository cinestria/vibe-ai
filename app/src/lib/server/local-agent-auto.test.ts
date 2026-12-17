import { describe, expect, it } from 'vitest';
import {
	lineageBusy,
	lineageKey,
	staleNote,
	autoContinuePrompt,
	autoCyclePrompt,
	lastTexts,
	shouldAutoNext,
	autoHasNext,
	countIdle,
	maxLabel,
	AUTO_IDLE_LIMIT,
	type AutoState
} from './local-agent-auto';
import type { Ev } from './local-agent';

const auto = (over: Partial<AutoState> = {}): AutoState => ({
	on: true,
	prompt: '원래 지시',
	cycle: 1,
	max: 5,
	chainId: 'c1',
	...over
});

describe('shouldAutoNext — 다음 사이클로 이어갈까', () => {
	it('done · 대기열 빔 · 켜짐 · 사이클 남음 → 참', () => {
		expect(shouldAutoNext({ status: 'done', auto: auto() })).toBe(true);
	});
	it('status 가 done 이 아니면 아니다 — error · running', () => {
		expect(shouldAutoNext({ status: 'error', auto: auto() })).toBe(false);
		expect(shouldAutoNext({ status: 'running', auto: auto() })).toBe(false);
	});
	it('대기열이 차면 아니다 — drainQueue 가 먼저 간다', () => {
		expect(shouldAutoNext({ status: 'done', queue: [{ ts: 1 }], auto: auto() })).toBe(false);
	});
	it('꺼짐(멈춤 버튼)·사이클 소진·멈춤 사유·연속 실행 없음 → 아니다', () => {
		expect(shouldAutoNext({ status: 'done', auto: auto({ on: false }) })).toBe(false);
		expect(shouldAutoNext({ status: 'done', auto: auto({ cycle: 5, max: 5 }) })).toBe(false);
		expect(shouldAutoNext({ status: 'done', auto: auto({ stoppedReason: '마지막 턴이 실패했다' }) })).toBe(false);
		expect(shouldAutoNext({ status: 'done', auto: undefined })).toBe(false);
	});
	it('[WHY 2026-12-10] 백그라운드 작업이 돌고 있으면 아니다 — 끝나면 «작업 완료» 지시가 이어 간다', () => {
		expect(shouldAutoNext({ status: 'done', auto: auto(), bgJobs: [{ status: 'running' }] })).toBe(false);
		expect(shouldAutoNext({ status: 'done', auto: auto(), bgJobs: [{ status: 'done' }, { status: 'failed' }] })).toBe(true);
	});
});

describe('lastTexts — 직전 실행의 최종 보고', () => {
	const ev = (t: string, v?: string): Ev => ({ t, ...(v === undefined ? {} : { v }) });
	it('빈 사건 목록 → 빈 문자열', () => {
		expect(lastTexts([])).toBe('');
	});
	it('text 사건만 골라 시간 순서로 붙인다', () => {
		expect(lastTexts([ev('text', '가'), ev('tool'), ev('text', '나'), ev('think', 'x')])).toBe('가\n나');
	});
	it('빈 text · 값이 아닌 text 는 건너뛴다', () => {
		expect(lastTexts([ev('text', '  '), ev('text', ''), ev('text', { no: 1 } as unknown as string), ev('text', 'a')])).toBe('a');
	});
	it('4000자 상한 — 초과분은 옛(text 사건 앞쪽) 쪽을 자른다', () => {
		const long = 'x'.repeat(3000);
		const got = lastTexts([ev('text', long), ev('text', long)]);
		expect(got.length).toBe(4000);
		expect(got.startsWith('x'.repeat(999))).toBe(true); // 첫 사건의 뒤 999자 + 줄바꿈 1 + 둘째 사건 3000자
		expect(got.endsWith('x'.repeat(3000))).toBe(true);
	});
	it('한 사건이 통째로 4000자여도 잘라 싣는다', () => {
		expect(lastTexts([ev('text', 'y'.repeat(5000))]).length).toBe(4000);
	});
});

describe('autoCyclePrompt — 다음 사이클 지시', () => {
	it('원래 지시 + 사이클 머리 + 직전 보고( fenced ) + 이어받기 지시', () => {
		expect(autoCyclePrompt('원래 지시', 2, 5, 'prev-1', '마지막 답')).toBe(
			[
				'원래 지시',
				'',
				'[연속 실행 사이클 2/5] 직전 사이클(prev-1)의 최종 보고:',
				'```',
				'마지막 답',
				'```',
				'직전 결과를 이어받아 다음 사이클을 진행하라. 이미 한 것은 반복하지 말 것.'
			].join('\n')
		);
	});
	it('원래 지시는 사이클이 올라가도 그대로 실린다(원본 보존)', () => {
		const p = autoCyclePrompt('원래 지시', 3, 5, 'p2', 'b');
		expect(p.startsWith('원래 지시\n')).toBe(true);
		expect(p).toContain('[연속 실행 사이클 3/5]');
	});
});
describe('autoContinuePrompt — 같은 세션 다음 사이클 지시', () => {
	it('사이클 머리 + 원래 지시 원문(압축 대비) · 직전 보고는 싣지 않는다', () => {
		const p = autoContinuePrompt('원래 지시 X', 3, 10);
		expect(p.startsWith('[연속 실행 사이클 3/10]')).toBe(true);
		expect(p).toContain('원래 지시 X');
		expect(p).not.toContain('최종 보고');
	});
});

describe('계보 · 낡음 [2026-12-12 연속 실행 실측 — 병합 끝난 사슬이 되살아나 새 사슬과 겹침]', () => {
	const P1 = '너는 크립토 계보 X 의 «새 슬리브 발굴» 연속 실행을 진행한다.\n헤드 v40.0';
	const P2 = '\n너는 크립토 계보 X 의 «새 슬리브 발굴» 연속 실행을 진행한다.\n헤드 v41.0';
	const auto = (prompt: string, chainId: string, extra: object = {}) => ({ on: true, prompt, cycle: 3, max: 10, chainId, ...extra });
	it('계보 = 첫 줄(빈 줄 빼고) — 판만 바뀐 지시는 같은 계보', () => {
		expect(lineageKey(P1)).toBe(lineageKey(P2));
		expect(lineageKey('다른 일\n헤드')).not.toBe(lineageKey(P1));
	});
	it('같은 계보로 켜진 다른 사슬이 있으면 그 id', () => {
		const runs = [
			{ id: 'a', status: 'done', auto: auto(P1, 'a') },
			{ id: 'b', status: 'running', auto: auto(P2, 'b') }
		];
		expect(lineageBusy(runs, { id: 'a', chainId: 'a' }, lineageKey(P1))).toBe('b');
		expect(lineageBusy(runs, { id: '' }, lineageKey(P1))).toBe('a');
	});
	it('멈춘 · 멈춤 사유 · 버림 · 사이클 다 쓴 사슬 · 다른 계보는 안 센다', () => {
		const runs = [
			{ id: 'a', status: 'done', auto: { ...auto(P1, 'a'), on: false } },
			{ id: 'b', status: 'done', auto: auto(P1, 'b', { stoppedReason: '실패' }) },
			{ id: 'c', status: 'discarded', auto: auto(P1, 'c') },
			{ id: 'd', status: 'done', auto: auto(P1, 'd', { cycle: 10 }) },
			{ id: 'e', status: 'running', auto: auto('다른 일', 'e') }
		];
		expect(lineageBusy(runs, { id: '' }, lineageKey(P1))).toBeUndefined();
		expect(lineageBusy([{ id: 'f', status: 'running', auto: auto(P1, 'f', { cycle: 10 }) }], { id: '' }, lineageKey(P1))).toBe('f');
	});
	it('main 이 앞서면 안내 — 커밋 수 · 제목 · 병합하라 · 끝났는지 보라', () => {
		expect(staleNote({ behind: 0, titles: [] })).toBe('');
		const n = staleNote({ behind: 3, titles: ['docs: 사이클 23 기각', 'fix: x'] });
		expect(n).toContain('3커밋 앞서 있었다');
		expect(n).toContain('- docs: 사이클 23 기각');
		expect(n).toContain('- …');
		expect(n).toContain('git merge 는 하지 말');
		expect(n.endsWith('\n')).toBe(true);
		expect(staleNote({ behind: 1, titles: ['a'] }, { merged: true })).toContain('서버가 이미 origin/main 을');
		const c = staleNote({ behind: 1, titles: ['a'] }, { conflicts: ['docs/x.md'] });
		expect(c).toContain('- docs/x.md');
		expect(c).toContain('서버가 병합 커밋을 만든다');
	});
});

describe('무한 연속 실행(max 0) [2026-12-12]', () => {
	const inf = (o: Partial<AutoState> = {}): AutoState => ({ on: true, prompt: 'p', cycle: 999, max: 0, chainId: 'c', ...o });
	it('사이클이 끝나지 않는다 · 표기 ∞', () => {
		expect(autoHasNext(inf())).toBe(true);
		expect(autoHasNext({ cycle: 5, max: 5 })).toBe(false);
		expect(shouldAutoNext({ status: 'done', auto: inf() })).toBe(true);
		expect(maxLabel(0)).toBe('∞');
		expect(autoContinuePrompt('p', 7, 0)).toContain('[연속 실행 사이클 7/∞]');
	});
	it('커밋 없는 턴이 연속 한도면 멈춤 사유 · 커밋이 나면 0 으로', () => {
		const a = inf();
		for (let i = 1; i < AUTO_IDLE_LIMIT; i++) expect(countIdle(a, false)).toBeUndefined();
		expect(countIdle(a, false)).toMatch(/연속 3번/);
		const b = inf({ idle: 2 });
		expect(countIdle(b, true)).toBeUndefined();
		expect(b.idle).toBe(0);
	});
	it('유한 사슬엔 헛돎 멈춤을 걸지 않는다(세기만)', () => {
		const a = inf({ max: 10, cycle: 2 });
		for (let i = 0; i < 5; i++) expect(countIdle(a, false)).toBeUndefined();
		expect(a.idle).toBe(5);
	});
	it('같은 계보 확인 — 무한 사슬은 쉬는 중에도 «일하는 중»', () => {
		const runs = [{ id: 'x', status: 'done', auto: inf({ chainId: 'x', prompt: 'A\nb' }) }];
		expect(lineageBusy(runs, { id: 'y', chainId: 'y' }, 'A')).toBe('x');
	});
});
