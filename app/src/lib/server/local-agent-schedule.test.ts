import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// 대상 등록부 대신 임시 데이터 폴더 하나(대상 'a') — 진짜 설정 · 서버 없이(샌드박스 안에서도 돈다).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-test-'));
vi.mock('./target', () => ({ targetNames: () => ['a'], targetDataDir: () => dir }));

const { createSchedule, deleteSchedule, initScheduler, listSchedules, runScheduleNow, tickSchedules, updateSchedule } = await import(
	'./local-agent-schedule'
);

const L = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const started: { prompt: string; schedule: { id: string }; pre?: unknown }[] = [];
const status = new Map<string, string>();
let failNext = '';
// 먼저 돌릴 명령 — 허용 목록 키 하나(watch) · 출력은 지시 끝에 붙는다
const preCalls: string[] = [];
let preRelease: (() => void) | null = null; // 주면 명령이 «도는 중»으로 멈춰 있다
initScheduler({
	start: async (o) => {
		if (failNext) {
			const m = failNext;
			failNext = '';
			throw new Error(m);
		}
		started.push(o);
		const id = `run${started.length}`;
		status.set(id, 'running');
		return id;
	},
	status: (id) => status.get(id) ?? null,
	owns: () => true,
	pre: async (_t, key) => {
		preCalls.push(key);
		if (preRelease === null) await Promise.resolve();
		else await new Promise<void>((r) => (preRelease = r));
		return { key, cmd: 'bin/daily-check', code: 1, timedOut: false, ms: 1234, bytes: 12, text: '🔴 db 점검 이상', log: '/d/schedule-pre/x.log' };
	},
	preKeys: () => ['watch']
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
	for (const s of listSchedules('a')) deleteSchedule(s.id);
	started.length = 0;
	status.clear();
	preCalls.length = 0;
	preRelease = null;
});

describe('예약 저장 · 시계', () => {
	it('만들면 파일에 남고 다음 예정이 잡힌다 · 제목이 없으면 지시 첫 줄', () => {
		const s = createSchedule('a', { prompt: '매일 감시\n둘째 줄', when: { kind: 'daily', time: '10:20' } }, 'http://127.0.0.1:5190');
		expect(s.title).toBe('매일 감시');
		expect(s.nextAt).toBeTruthy();
		const disk = JSON.parse(fs.readFileSync(path.join(dir, 'qwen-local', 'schedules.json'), 'utf8'));
		expect(disk.schedules[0].id).toBe(s.id);
	});

	it('때가 되면 새 작업을 띄우고 다음 예정으로 넘어간다 · 앞 실행이 일하는 중이면 건너뛴다', async () => {
		const s = createSchedule('a', { prompt: 'p', when: { kind: 'daily', time: '10:20' }, prefs: { think: 'high' } }, 'o');
		s.nextAt = L(2026, 12, 17, 10, 20).toISOString();
		await tickSchedules(L(2026, 12, 17, 10, 20));
		expect(started).toHaveLength(1);
		expect(started[0]).toMatchObject({ prompt: 'p', target: 'a', origin: 'o', think: 'high', schedule: { id: s.id } });
		expect(s.nextAt).toBe(L(2026, 12, 18, 10, 20).toISOString());
		expect(s.history[0]).toMatchObject({ state: 'started', run: 'run1' });
		// 같은 시각에 다시 돌아도 두 번 띄우지 않는다
		await tickSchedules(L(2026, 12, 17, 10, 21));
		expect(started).toHaveLength(1);
		// 다음 날 — 앞 실행이 아직 일하는 중
		await tickSchedules(L(2026, 12, 18, 10, 20));
		expect(started).toHaveLength(1);
		expect(s.history[0]).toMatchObject({ state: 'skipped' });
		expect(s.nextAt).toBe(L(2026, 12, 19, 10, 20).toISOString());
	});

	it('띄우기가 실패하면 기록하고 5분 뒤 다시 해 본다', async () => {
		const s = createSchedule('a', { prompt: 'p', when: { kind: 'daily', time: '10:20' } }, 'o');
		s.nextAt = L(2026, 12, 17, 10, 20).toISOString();
		failNext = '호스트가 바쁘다';
		await tickSchedules(L(2026, 12, 17, 10, 20));
		expect(s.history[0]).toMatchObject({ state: 'error', note: '호스트가 바쁘다' });
		await tickSchedules(L(2026, 12, 17, 10, 22));
		expect(started).toHaveLength(0);
		await tickSchedules(L(2026, 12, 17, 10, 25));
		expect(started).toHaveLength(1);
		expect(s.retryAt).toBeUndefined();
	});

	it('한 번 — 돈 뒤에는 예정이 없다 · 끄면 예정이 지워지고 켜면 다시 잡힌다', async () => {
		const s = createSchedule('a', { prompt: 'p', when: { kind: 'once', at: '2099-01-01T09:00' } }, 'o');
		s.nextAt = L(2026, 12, 17, 9, 0).toISOString();
		await tickSchedules(L(2026, 12, 17, 9, 0));
		expect(started).toHaveLength(1);
		expect(s.nextAt).toBe(L(2099, 1, 1, 9, 0).toISOString()); // 지금(2026) 뒤의 그 «한 번»
		updateSchedule(s.id, { enabled: false }, '');
		expect(s.nextAt).toBeUndefined();
		updateSchedule(s.id, { enabled: true }, '');
		expect(s.nextAt).toBeTruthy();
	});

	it('지금 실행 — 앞 실행이 일하는 중이면 거부 · 다음 예정은 그대로', async () => {
		const s = createSchedule('a', { prompt: 'p', when: { kind: 'daily', time: '10:20' } }, 'o');
		const next = s.nextAt;
		expect(await runScheduleNow(s.id, 'o2')).toEqual({ id: 'run1' });
		expect(started[0]).toMatchObject({ origin: 'o2' });
		expect(s.nextAt).toBe(next);
		expect(s.history[0]).toMatchObject({ manual: true, run: 'run1' });
		await expect(runScheduleNow(s.id, 'o2')).rejects.toThrow(/일하는 중/);
	});

	it('틀린 값은 만들기 전에 거부', () => {
		expect(() => createSchedule('a', { prompt: '', when: { kind: 'daily', time: '10:20' } }, 'o')).toThrow(/비었다/);
		expect(() => createSchedule('a', { prompt: 'p', when: { kind: 'daily', time: '7:00' } }, 'o')).toThrow(/HH:MM/);
		expect(listSchedules('a')).toHaveLength(0);
	});
});

describe('먼저 돌릴 명령 [2026-12-17 사용자 «무인 예약은 단단한 경계 안에서»]', () => {
	it('허용 목록에 없는 키는 만들기 · 고치기에서 거부 · 빈 값은 «없음»', () => {
		expect(() => createSchedule('a', { prompt: 'p', when: { kind: 'daily', time: '10:20' }, pre: 'rm-rf' }, 'o')).toThrow(/허용 목록에 없다/);
		const s = createSchedule('a', { prompt: 'p', when: { kind: 'daily', time: '10:20' }, pre: 'watch' }, 'o');
		expect(s.pre).toBe('watch');
		expect(() => updateSchedule(s.id, { pre: 'other' }, '')).toThrow(/허용 목록에 없다/);
		expect(s.pre).toBe('watch'); // 거부된 고치기는 아무것도 바꾸지 않는다
		updateSchedule(s.id, { pre: '' }, '');
		expect(s.pre).toBeUndefined();
	});

	it('때가 되면 명령부터 — 지시와 출력을 따로 넘기고(화면에서 분리), 기록에 종료 코드 · 걸린 시간', async () => {
		const s = createSchedule('a', { prompt: '감시를 판독해 보고', when: { kind: 'daily', time: '10:20' }, pre: 'watch' }, 'o');
		s.nextAt = L(2026, 12, 17, 10, 20).toISOString();
		await tickSchedules(L(2026, 12, 17, 10, 20));
		expect(preCalls).toEqual(['watch']);
		expect(started).toHaveLength(1);
		// [2026-12-17 사용자 «지시와 실행 결과를 따로»] 지시(prompt)는 예약의 지시 그대로 · 출력은 pre 로 따로
		expect(started[0].prompt).toBe('감시를 판독해 보고');
		expect(started[0]).toMatchObject({ pre: { key: 'watch', code: 1, text: '🔴 db 점검 이상' } });
		expect(s.history[0]).toMatchObject({ state: 'started', run: 'run1', pre: { key: 'watch', code: 1, ms: 1234 } });
	});

	it('지금 실행 — 명령이 도는 동안은 pending · 끝나면 띄운다 · 그동안 또 누르면 거부', async () => {
		const s = createSchedule('a', { prompt: 'p', when: { kind: 'daily', time: '10:20' }, pre: 'watch' }, 'o');
		preRelease = () => {}; // 명령을 «도는 중»으로 붙잡는다
		expect(await runScheduleNow(s.id, 'o2')).toEqual({ pending: true });
		await new Promise((r) => setTimeout(r, 0));
		expect(started).toHaveLength(0);
		await expect(runScheduleNow(s.id, 'o2')).rejects.toThrow(/도는 중/);
		// 시계도 같은 예약을 또 띄우지 않는다(앞 실행처럼 건너뜀)
		s.nextAt = L(2026, 12, 17, 10, 20).toISOString();
		await tickSchedules(L(2026, 12, 17, 10, 20));
		expect(s.history[0]).toMatchObject({ state: 'skipped' });
		preRelease!();
		await new Promise((r) => setTimeout(r, 0));
		await new Promise((r) => setTimeout(r, 0));
		expect(started).toHaveLength(1);
		expect(s.history[0]).toMatchObject({ state: 'started', manual: true, pre: { key: 'watch' } });
	});
});
