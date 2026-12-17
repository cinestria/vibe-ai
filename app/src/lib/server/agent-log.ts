/**
 * [WHY 2026-12-13] 사용자 «endless 세션이 목표 — 기록이 커지면 나눌지 · 압축할지 · 요약할지» — 실행 기록(사건 NDJSON)의 조각 · 압축 · 창.
 *   연속 실행 하나가 하루 약 13MB · 사건 2만 건씩 자란다(실측). 예전엔 서버가 실행마다 기록 전체를 메모리에 올리고, 화면은 열 때마다
 *   처음부터 전부 받았다 ⇒ 끝없는 세션이면 서버 메모리 · 화면이 같이 끝없이 커진다. 요약은 하지 않는다(기록 = 무엇을 했나의 근거).
 *
 * 기록 모양(실행 폴더 runs/ 안):
 *   <id>.ndjson                       산 조각 — 첫 줄 {"t":"_base","n":K} = 이 조각 첫 사건의 절대 번호(없으면 0 = 옛 기록 · 봉인 전)
 *   <id>.log/<from>-<to>.ndjson.zst   봉인 조각 — 사건 [from, to) · zstd(같은 기록에서 gzip 1.9MB · zstd 1.5MB / 원본 6.2MB)
 *   <id>.log/carry.ndjson             봉인 조각에서 뽑은 «상태 사건» {n, e} — 창 앞의 상태(마지막 커밋 · 병합 · 대기열 …)를 화면에 주는 재료
 *   봉인 = 턴이 끝나 쉴 때(status 사건) 산 조각이 SEAL_BYTES 를 넘으면. 서버 메모리에는 산 조각 + 상태 사건만 남는다.
 *   봉인 순서(어디서 죽어도 다시 읽을 수 있게): carry 덧붙임 → 조각 파일(임시 → 이름 바꿈) → 산 조각을 머리줄만으로 바꿈.
 *   읽을 때 carry 는 번호로 겹침을 지우고 봉인 끝 앞의 것만, 산 조각이 봉인 끝보다 앞에서 시작하면(마지막 단계 전에 죽음) 겹친 앞부분을 버린다.
 *
 * 창(화면이 처음 받는 것): 끝에서 TAIL 건 — 그 앞 TAIL/2 안에 지시(user)가 있으면 거기서 시작(턴을 반쯤 자르지 않게) +
 *   창 앞의 상태 사건(compactCarry — 종류마다 필요한 것만). 위로 올리면 화면이 /events?before= 로 이전 기록을 이어 받는다.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export type LogEv = { t: string; ts?: number; [k: string]: unknown };
export type CarryEv = { n: number; e: LogEv };
export type LogState = { base: number; events: LogEv[]; carry: CarryEv[]; liveBytes: number };

export const SEAL_BYTES = 4 * 1024 * 1024;
export const TAIL = 1500;
const BASE_T = '_base';
const SEG_RE = /^(\d+)-(\d+)\.ndjson\.zst$/;

const liveFile = (dir: string, id: string) => path.join(dir, `${id}.ndjson`);
export const segDir = (dir: string, id: string) => path.join(dir, `${id}.log`);

// ── 상태 사건(창 앞에서 화면 상태를 다시 짓는 재료) ──────────────────────────────────────────────
// 화면(routes/agent/+page.svelte)의 파생값이 읽는 종류만. 본문이 큰 것(think · tool · text …)은 싣지 않는다.
const CARRY = new Set([
	'status', 'usage', 'init', 'commit', 'merged',
	'queued', 'unqueued', 'queue_cleared', 'user',
	'bg_started', 'bg_done', 'bg_stopped',
	'deploy_start', 'deploy_done', 'deploy_reject',
	'merge_check', 'merge_plan', 'merge_done', 'check_start', 'check', 'check_log'
]);
const HOST_LOG = /LLM 호스트: /;
// 종류마다 마지막 하나만 있으면 되는 것
const LAST_ONLY = new Set(['status', 'usage', 'init', 'log', 'commit', 'merged']);
// 마지막 merge_check 뒤의 것만 있으면 되는 것(병합 창 · 검사 출력) — check · check_start 는 «마지막 하나»도 남긴다(검사 중 표시)
const AFTER_MERGE = new Set(['merge_plan', 'merge_done', 'check_log', 'check', 'check_start']);

/** 상태 사건이면 화면에 줄 모양(user 는 대기열 셈에만 쓰므로 본문을 뺀다), 아니면 null. */
export function carryOf(e: LogEv): LogEv | null {
	if (e.t === 'log') return typeof e.v === 'string' && HOST_LOG.test(e.v) ? e : null;
	if (!CARRY.has(e.t)) return null;
	if (e.t === 'user') return { t: 'user', ts: e.ts, stub: true };
	return e;
}

/** 창 앞 상태 사건을 종류별 규칙으로 줄인다(번호 순서 유지). */
export function compactCarry(list: CarryEv[]): CarryEv[] {
	const last = new Map<string, number>();
	let mc = -1;
	for (const c of list) {
		last.set(c.e.t, c.n);
		if (c.e.t === 'merge_check') mc = c.n;
	}
	return list.filter((c) => {
		const t = c.e.t;
		if (LAST_ONLY.has(t)) return last.get(t) === c.n;
		if (t === 'merge_check') return c.n === mc;
		if (AFTER_MERGE.has(t)) return c.n > mc || ((t === 'check' || t === 'check_start') && last.get(t) === c.n);
		return true;
	});
}

/** 창의 시작 번호 — 끝에서 tail 건, 그 앞 tail/2 안에 user(턴 시작)가 있으면 거기로 당긴다. near = [s0 - tail/2, s0] 구간의 사건. */
export function windowStart(total: number, tail: number, near: (a: number, b: number) => LogEv[]): number {
	const s0 = Math.max(0, total - tail);
	if (s0 === 0) return 0;
	const a = Math.max(0, s0 - Math.floor(tail / 2));
	const evs = near(a, s0 + 1);
	for (let k = evs.length - 1; k >= 0; k--) if (evs[k].t === 'user') return a + k;
	return s0;
}

// ── 파일 ───────────────────────────────────────────────────────────────────────────────────
function listSegs(dir: string, id: string): { from: number; to: number; file: string }[] {
	const d = segDir(dir, id);
	if (!fs.existsSync(d)) return [];
	return fs
		.readdirSync(d)
		.map((f) => {
			const m = SEG_RE.exec(f);
			return m ? { from: Number(m[1]), to: Number(m[2]), file: path.join(d, f) } : null;
		})
		.filter((x): x is { from: number; to: number; file: string } => !!x)
		.sort((x, y) => x.from - y.from);
}

const parseLines = (s: string): LogEv[] =>
	s
		.split('\n')
		.filter(Boolean)
		.map((l) => JSON.parse(l) as LogEv);

/** 기록 읽기 — 산 조각은 메모리로, 봉인 조각은 번호만(읽을 때 푼다). 파일이 없으면 빈 기록. */
export function loadLog(dir: string, id: string): LogState {
	const sealedTo = listSegs(dir, id).at(-1)?.to ?? 0;
	let base = 0;
	let events: LogEv[] = [];
	let liveBytes = 0;
	const lf = liveFile(dir, id);
	if (fs.existsSync(lf)) {
		const raw = fs.readFileSync(lf, 'utf8');
		liveBytes = Buffer.byteLength(raw);
		events = parseLines(raw);
		if (events[0]?.t === BASE_T) base = Number(events.shift()!.n) || 0;
	}
	// 봉인은 끝났는데 산 조각을 비우기 전에 죽었다 — 겹친 앞부분은 이미 봉인 조각에 있다
	if (base < sealedTo) {
		events = events.slice(sealedTo - base);
		base = sealedTo;
	}
	const byN = new Map<number, CarryEv>();
	const cf = path.join(segDir(dir, id), 'carry.ndjson');
	if (fs.existsSync(cf))
		for (const c of parseLines(fs.readFileSync(cf, 'utf8')) as unknown as CarryEv[]) if (c.n < sealedTo) byN.set(c.n, c);
	const carry = [...byN.values()].sort((x, y) => x.n - y.n);
	return { base, events, carry, liveBytes };
}

/** 사건 한 건을 산 조각에 덧붙인다(메모리 배열에는 부른 쪽이 넣는다). */
export function appendLive(dir: string, id: string, st: LogState, e: LogEv) {
	const line = JSON.stringify(e) + '\n';
	fs.appendFileSync(liveFile(dir, id), line);
	st.liveBytes += Buffer.byteLength(line);
}

/** 산 조각을 봉인한다(zstd) — 산 조각은 머리줄만 남고, 상태 사건은 carry 로 옮긴다. 비었으면 아무것도 안 한다. */
export function seal(dir: string, id: string, st: LogState) {
	if (!st.events.length) return;
	const from = st.base;
	const to = from + st.events.length;
	const d = segDir(dir, id);
	fs.mkdirSync(d, { recursive: true });
	// usage(컨텍스트 게이지)는 조각마다 마지막 하나면 된다 — 사건의 1/6 이라 그대로 두면 carry 가 그만큼 붓는다(실측 7천 건에 1,642건)
	const lastUsage = st.events.findLastIndex((e) => e.t === 'usage');
	const add: CarryEv[] = [];
	st.events.forEach((e, k) => {
		const c = e.t === 'usage' && k !== lastUsage ? null : carryOf(e);
		if (c) add.push({ n: from + k, e: c });
	});
	if (add.length) fs.appendFileSync(path.join(d, 'carry.ndjson'), add.map((c) => JSON.stringify(c) + '\n').join(''));
	const seg = path.join(d, `${from}-${to}.ndjson.zst`);
	fs.writeFileSync(seg + '.tmp', zlib.zstdCompressSync(Buffer.from(st.events.map((e) => JSON.stringify(e) + '\n').join(''))));
	fs.renameSync(seg + '.tmp', seg);
	const head = JSON.stringify({ t: BASE_T, n: to }) + '\n';
	const lf = liveFile(dir, id);
	fs.writeFileSync(lf + '.tmp', head);
	fs.renameSync(lf + '.tmp', lf);
	segCache.delete(seg);
	st.base = to;
	st.events = [];
	st.carry.push(...add);
	st.liveBytes = Buffer.byteLength(head);
}

// 봉인 조각 풀기 — 최근 둘만 기억한다(위로 올리며 이어 받을 때 같은 조각을 거푸 푼다)
const segCache = new Map<string, LogEv[]>();
function readSeg(file: string): LogEv[] {
	const hit = segCache.get(file);
	if (hit) {
		segCache.delete(file);
		segCache.set(file, hit);
		return hit;
	}
	const evs = parseLines(zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8'));
	segCache.set(file, evs);
	while (segCache.size > 2) segCache.delete(segCache.keys().next().value!);
	return evs;
}

/** 절대 번호 [a, b) 의 사건 — 봉인 조각은 풀어서, 산 조각은 메모리에서. */
export function readRange(dir: string, id: string, st: LogState, a: number, b: number): LogEv[] {
	const out: LogEv[] = [];
	if (a < st.base)
		for (const s of listSegs(dir, id)) {
			if (s.to <= a || s.from >= Math.min(b, st.base)) continue;
			const evs = readSeg(s.file);
			out.push(...evs.slice(Math.max(a, s.from) - s.from, Math.min(b, s.to) - s.from));
		}
	if (b > st.base) out.push(...st.events.slice(Math.max(a, st.base) - st.base, b - st.base));
	return out;
}

/** 창 앞(번호 < s)의 상태 사건 — 봉인 쪽 carry + 산 조각 중 s 앞의 것, 그리고 종류별로 줄인다. */
export function carryBefore(st: LogState, s: number): CarryEv[] {
	const list = st.carry.filter((c) => c.n < s);
	for (let n = st.base; n < s && n - st.base < st.events.length; n++) {
		const c = carryOf(st.events[n - st.base]);
		if (c) list.push({ n, e: c });
	}
	return compactCarry(list);
}

/** 메모리에 다 올린 기록(보관된 실행)을 같은 창 규칙으로 다루기 위한 상태 — 봉인 조각 없이 산 조각 하나로 본다. */
export const wholeState = (events: LogEv[]): LogState => ({ base: 0, events, carry: [], liveBytes: 0 });

/** 기록 전체 — 보관된 실행 읽기(봉인 조각까지 풀어 이어 붙인다). */
export function readAll(dir: string, id: string): LogEv[] {
	const st = loadLog(dir, id);
	return readRange(dir, id, st, 0, st.base + st.events.length);
}

/** «정리»로 보관할 때 옮길 것 — 메타 · 산 조각 · 조각 폴더. */
export const logFiles = (id: string) => [`${id}.json`, `${id}.ndjson`, `${id}.log`];
