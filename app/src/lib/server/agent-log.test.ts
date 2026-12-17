import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	appendLive,
	carryBefore,
	carryOf,
	compactCarry,
	loadLog,
	readAll,
	readRange,
	seal,
	segDir,
	windowStart,
	type LogEv,
	type LogState
} from './agent-log';

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-log-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const ID = 'r1';
function push(st: LogState, e: LogEv) {
	st.events.push(e);
	appendLive(dir, ID, st, e);
}
const fresh = (): LogState => ({ base: 0, events: [], carry: [], liveBytes: 0 });
const ts = (evs: LogEv[]) => evs.map((e) => `${e.t}${e.k ?? ''}`);

describe('agent-log — 봉인 · 다시 읽기', () => {
	it('봉인하면 산 조각은 비고 번호는 이어진다 · 조각을 넘나드는 범위도 읽힌다', () => {
		const st = fresh();
		for (let k = 0; k < 5; k++) push(st, { t: 'think', k });
		push(st, { t: 'commit', sha: 'a1' });
		seal(dir, ID, st);
		expect(st.base).toBe(6);
		expect(st.events).toEqual([]);
		expect(st.carry).toEqual([{ n: 5, e: { t: 'commit', sha: 'a1' } }]);
		push(st, { t: 'text', k: 6 });
		push(st, { t: 'text', k: 7 });

		const again = loadLog(dir, ID);
		expect(again.base).toBe(6);
		expect(ts(again.events)).toEqual(['text6', 'text7']);
		expect(again.carry).toEqual(st.carry);
		expect(ts(readRange(dir, ID, again, 3, 8))).toEqual(['think3', 'think4', 'commit', 'text6', 'text7']);
		expect(readAll(dir, ID)).toHaveLength(8);
		expect(fs.readdirSync(segDir(dir, ID)).sort()).toEqual(['0-6.ndjson.zst', 'carry.ndjson']);
	});

	it('조각 파일은 썼는데 산 조각을 비우기 전에 죽었다 — 겹친 앞부분을 버린다', () => {
		const st = fresh();
		for (let k = 0; k < 4; k++) push(st, { t: 'think', k });
		const live = fs.readFileSync(path.join(dir, `${ID}.ndjson`), 'utf8');
		seal(dir, ID, st);
		fs.writeFileSync(path.join(dir, `${ID}.ndjson`), live + JSON.stringify({ t: 'text', k: 4 }) + '\n'); // 머리줄 없는 옛 산 조각 + 새 사건
		const again = loadLog(dir, ID);
		expect(again.base).toBe(4);
		expect(ts(again.events)).toEqual(['text4']);
	});

	it('carry 는 번호로 겹침을 지우고 봉인 끝 앞의 것만', () => {
		const st = fresh();
		push(st, { t: 'commit', sha: 'a' });
		push(st, { t: 'think' });
		seal(dir, ID, st);
		fs.appendFileSync(path.join(segDir(dir, ID), 'carry.ndjson'), JSON.stringify({ n: 0, e: { t: 'commit', sha: 'a' } }) + '\n' + JSON.stringify({ n: 9, e: { t: 'merged' } }) + '\n');
		expect(loadLog(dir, ID).carry).toEqual([{ n: 0, e: { t: 'commit', sha: 'a' } }]);
	});

	it('봉인할 때 usage 는 조각의 마지막 하나만 carry 로', () => {
		const st = fresh();
		push(st, { t: 'usage', ctx: 1 });
		push(st, { t: 'think' });
		push(st, { t: 'usage', ctx: 2 });
		seal(dir, ID, st);
		expect(st.carry).toEqual([{ n: 2, e: { t: 'usage', ctx: 2 } }]);
	});

	it('옛 기록(머리줄 없음 · 조각 없음) — 처음부터 산 조각', () => {
		fs.writeFileSync(path.join(dir, `${ID}.ndjson`), '{"t":"user","v":"hi"}\n{"t":"text","v":"ok"}\n');
		const st = loadLog(dir, ID);
		expect(st.base).toBe(0);
		expect(st.events).toHaveLength(2);
	});
});

describe('agent-log — 창 · 상태 사건', () => {
	it('carryOf — user 는 본문을 빼고, 호스트 log 만, 큰 사건은 싣지 않는다', () => {
		expect(carryOf({ t: 'user', ts: 1, v: '긴 지시', images: ['x'] })).toEqual({ t: 'user', ts: 1, stub: true });
		expect(carryOf({ t: 'log', v: 'LLM 호스트: gpu1' })).not.toBeNull();
		expect(carryOf({ t: 'log', v: '다른 로그' })).toBeNull();
		for (const t of ['think', 'tool', 'tool_result', 'text', 'result']) expect(carryOf({ t })).toBeNull();
	});

	it('compactCarry — 마지막 하나만 · 마지막 merge_check 뒤만 · 대기열 · 백그라운드는 전부', () => {
		const list = [
			{ t: 'commit', sha: '1' },
			{ t: 'queued', n: 1 },
			{ t: 'merge_check' },
			{ t: 'check_log', v: 'old' },
			{ t: 'check', ok: false },
			{ t: 'commit', sha: '2' },
			{ t: 'merge_check' },
			{ t: 'check_log', v: 'new' },
			{ t: 'bg_started', id: 'b' }
		].map((e, n) => ({ n, e }));
		expect(compactCarry(list).map((c) => c.n)).toEqual([1, 4, 5, 6, 7, 8]);
	});

	it('windowStart — 끝에서 tail 건, 그 앞 tail/2 안의 user 로 당긴다', () => {
		const evs: LogEv[] = Array.from({ length: 100 }, () => ({ t: 'think' }));
		const near = (a: number, b: number) => evs.slice(a, b);
		expect(windowStart(100, 20, near)).toBe(80);
		evs[74] = { t: 'user' };
		expect(windowStart(100, 20, near)).toBe(74);
		evs[74] = { t: 'think' };
		evs[60] = { t: 'user' }; // tail/2 = 10 밖
		expect(windowStart(100, 20, near)).toBe(80);
		expect(windowStart(15, 20, near)).toBe(0);
	});

	it('carryBefore — 봉인 쪽 carry + 산 조각에서 창 앞의 것', () => {
		const st = fresh();
		push(st, { t: 'commit', sha: 'old' });
		push(st, { t: 'think' });
		seal(dir, ID, st);
		push(st, { t: 'commit', sha: 'mid' });
		push(st, { t: 'text' });
		push(st, { t: 'commit', sha: 'new' });
		expect(carryBefore(st, 3)).toEqual([{ n: 2, e: { t: 'commit', sha: 'mid' } }]);
		expect(carryBefore(st, 1)).toEqual([{ n: 0, e: { t: 'commit', sha: 'old' } }]);
	});
});
