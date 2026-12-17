import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
	bgContinuePrompt,
	bgStatusLine,
	flushBgContinuations,
	fmtDur,
	initBgHost,
	noteBgFinished,
	parseRegisterBody,
	stopBgJob,
	tailLines,
	type BgDoneEntry,
	type BgHost,
	type BgJob
} from './local-agent-bg';
import type { Ev, Run } from './local-agent';

// ── 순수 함수 ──────────────────────────────────────────────────────────────

describe('fmtDur — 경과 시간', () => {
	it('초·분·시', () => {
		expect(fmtDur(45_000)).toBe('45초');
		expect(fmtDur(59_000)).toBe('59초');
		expect(fmtDur(60_000)).toBe('1분');
		expect(fmtDur(12 * 60_000 + 30_000)).toBe('12분 30초');
		expect(fmtDur(3_600_000)).toBe('1시간');
		expect(fmtDur(3_900_000)).toBe('1시간 5분');
		expect(fmtDur(-5)).toBe('0초');
	});
});

describe('tailLines — 로그 꼬리', () => {
	let dir: string;
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
	it('뒤 N줄 · 파일이 없으면 빈 문자열', () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgtest-'));
		const f = path.join(dir, 'x.log');
		fs.writeFileSync(f, 'a\nb\nc\nd\n');
		expect(tailLines(f, 2)).toBe('c\nd');
		expect(tailLines(path.join(dir, 'nope.log'))).toBe('');
	});
	it('글자 상한을 넘으면 앞쪽을 자른다', () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgtest-'));
		const f = path.join(dir, 'x.log');
		fs.writeFileSync(f, 'x'.repeat(50) + '\n' + 'y'.repeat(50) + '\n');
		expect(tailLines(f, 60, 60)).toBe('x'.repeat(9) + '\n' + 'y'.repeat(50));
	});
});

describe('parseRegisterBody — NUL 본문(라벨\0인자…)', () => {
	it('라벨 + 명령 인자', () => {
		expect(parseRegisterBody('wait-1\0bash\0-c\0echo hi\0')).toEqual({ label: 'wait-1', cmd: ['bash', '-c', 'echo hi'] });
	});
	it('라벨 없이 명령만 · 명령 없이 라벨만 · 이상한 라벨은 거부', () => {
		expect(typeof parseRegisterBody('\0ls\0')).toBe('string');
		expect(typeof parseRegisterBody('ok-label\0')).toBe('string');
		expect(typeof parseRegisterBody('bad label\0ls\0')).toBe('string');
		expect(typeof parseRegisterBody('a/b\0ls\0')).toBe('string');
	});
});

describe('bgContinuePrompt — «[백그라운드 작업 완료] …» 이어 감 지시', () => {
	const e = (over: Partial<BgDoneEntry> = {}) => ({
		label: 'wait-1',
		exitCode: 0,
		status: 'done' as const,
		ms: 75_000,
		tail: 'last line',
		...over
	});
	it('한 건 — 머리 + 라벨·종료 코드·걸린 시간·출력 꼬리', () => {
		const p = bgContinuePrompt([e()]);
		expect(p).toContain('[백그라운드 작업 완료] 1건 — 이 결과에서부터 이어서 진행하라.');
		expect(p).toContain('1) wait-1 · 종료 코드 0 · 걸린 시간 1분 15초');
		expect(p).toContain('last line');
	});
	it('여러 건 — 한 지시에 묶고 번호를긴다', () => {
		const p = bgContinuePrompt([e({ label: 'a' }), e({ label: 'b', exitCode: 1, status: 'failed', ms: 61_000 })]);
		expect(p).toContain('[백그라운드 작업 완료] 2건');
		expect(p).toContain('1) a ·');
		expect(p).toContain('2) b · 종료 코드 1 · 걸린 시간 1분 1초');
	});
	it('출력이 없으면 «(출력 없음)»', () => {
		expect(bgContinuePrompt([e({ tail: '' })])).toContain('(출력 없음)');
	});
});

describe('bgStatusLine — CLI status 한 줄', () => {
	it('돌는 중·끝남·lost', () => {
		const j = (over: Partial<BgJob>): BgJob => ({ id: 'bg-1', runId: 'r', label: 'L', cmd: ['ls'], status: 'running', startedAt: 1000, ...over });
		expect(bgStatusLine(j({}), 61_000)).toContain('돌는 중 · 경과 1분');
		expect(bgStatusLine(j({ status: 'done', exitCode: 0, endedAt: 31_000 }), 31_000)).toContain('끝남 · 종료 코드 0');
		expect(bgStatusLine(j({ status: 'lost' }), 31_000)).toContain('사라짐');
	});
});

// ── 이어 감(대기열 + drain) — 모의 호스트로 ─────────────────────────────────

describe('작업 완료 → «[백그라운드 작업 완료]» 지시가 대기열에 들어간다', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	function mockHost(run: Run) {
		const events: Ev[] = [];
		const h: BgHost = {
			emit: (_r, e) => events.push(e),
			saveMeta: () => {},
			getRun: () => run,
			allRuns: () => [run],
			repo: () => '/nonexistent',
			env: () => ({}),
			drain: (r) => drained.push(r)
		};
		const drained: Run[] = [];
		initBgHost(h);
		return { events, drained };
	}

	it('끝나면 묶음 창(1.5초) 뒤 한 지시로 대기열에 넣고 쉬는 실행은 바로 이어 시작한다', () => {
		const run = { id: 'r1', status: 'done', queue: [], events: [], subs: new Set(), bgJobs: [] } as unknown as Run;
		const { events, drained } = mockHost(run);
		const j1: BgJob = { id: 'bg-1', runId: 'r1', label: 'wait-27863', cmd: ['bash'], status: 'running', startedAt: Date.now() - 5000 };
		const j2: BgJob = { id: 'bg-2', runId: 'r1', label: 'build', cmd: ['cargo'], status: 'running', startedAt: Date.now() - 4000 };
		run.bgJobs = [j1, j2];
		noteBgFinished(run, j1, 0, null);
		noteBgFinished(run, j2, 1, null);
		expect(run.queue?.length ?? 0).toBe(0); // 창이 지나기 전에는 대기열에 없다
		vi.advanceTimersByTime(1500);
		expect(run.queue?.length).toBe(1); // 두 건이 한 지시로 묶였다
		const prompt = run.queue![0].prompt;
		expect(prompt).toContain('[백그라운드 작업 완료] 2건');
		expect(prompt).toContain('wait-27863 · 종료 코드 0');
		expect(prompt).toContain('build · 종료 코드 1');
		expect(drained).toEqual([run]); // 쉬는 중이라 바로 이어 시작
		expect(events.some((e) => e.t === 'bg_done')).toBe(true);
	});

	it('턴이 도는 중이면 대기열에만 넣는다(drain 부르지 않는다)', () => {
		const run = { id: 'r2', status: 'running', queue: [], events: [], subs: new Set() } as unknown as Run;
		const { drained } = mockHost(run);
		const j: BgJob = { id: 'bg-3', runId: 'r2', label: 'x', cmd: ['ls'], status: 'running', startedAt: Date.now() };
		run.bgJobs = [j];
		noteBgFinished(run, j, 0, null);
		vi.advanceTimersByTime(1500);
		expect(run.queue?.length).toBe(1);
		expect(drained).toEqual([]);
	});

	it('중지한 작업은 이어 가지 않는다', () => {
		const run = { id: 'r3', status: 'done', queue: [], events: [], subs: new Set() } as unknown as Run;
		mockHost(run);
		const j: BgJob = { id: 'bg-4', runId: 'r3', label: 'x', cmd: ['ls'], status: 'running', startedAt: Date.now() };
		run.bgJobs = [j];
		stopBgJob('r3', 'bg-4'); // 중지 요청(stopping 에 표시 — kill 은 없는 pid 라 조용히 넘어간다)
		noteBgFinished(run, j, null, 'SIGTERM');
		expect(j.status).toBe('stopped');
		vi.advanceTimersByTime(1500);
		expect(run.queue?.length ?? 0).toBe(0);
	});

	it('flush 는 대기열을 비우고 남은 것을 그대로 둔다(호출 안전판)', () => {
		const run = { id: 'r4', status: 'done', queue: [], events: [], subs: new Set() } as unknown as Run;
		mockHost(run);
		expect(() => flushBgContinuations('r4')).not.toThrow();
		expect(run.queue?.length ?? 0).toBe(0);
	});
});