import fs from 'fs';
import path from 'path';
import { qwenBase } from './local-agent-paths';
import { targetNames } from './target';
import { agentdUrl, role } from './agentd';
import {
	checkPrefs,
	checkWhen,
	nextFire,
	pushHist,
	RETRY_MS,
	type PreResult,
	tickAction,
	type SchedHist,
	type SchedPrefs,
	type Schedule
} from '#lib/agent-schedule.ts';

/**
 * 예약 작업 — 저장 · 시계. 규칙(언제 · 다음 예정 · 때가 됐을 때 할 일)은 순수 모듈 `#lib/agent-schedule.ts`(시험 붙음).
 *
 * [WHY 2026-12-17] 사용자 «클로드 처럼 매일 돌리는 예약작업» — 예약 = «정해진 때에 이 지시로 새 작업 하나»(Code 탭의 «＋ 새 작업»과 같은 길 ·
 *   startRun). 그래서 실행은 평소 실행과 똑같이 워크트리 · 검사 · 승인 카드 · 푸시를 탄다(병합은 여전히 사람 버튼).
 *   - 저장 = 대상마다 `<데이터 폴더>/qwen-local/schedules.json`(실행 기록 runs/ 옆) — 예약의 대상 = 만들 때 화면에서 고른 대상.
 *   - 시계 = 실행을 맡는 프로세스(실행 데몬 · 또는 데몬 주소 없이 뜬 웹 앱) 안에서 30초마다. 데몬은 뜰 때 /api/agent/runs 를 한 번 불러
 *     local-agent 를 읽으므로(bin/vibe-ai-agentd up) 시계도 그때 선다. 맥이 자는 동안은 돌지 않는다 — 깨어나 GRACE_MS 안이면 한 번 따라 돈다.
 *   - 다음 예정(nextAt)을 파일에 적어 두므로 데몬이 다시 떠도 놓친 때를 안다.
 * 실행 띄우기·상태 읽기는 local-agent.ts 가 initScheduler 로 넣어 준다(서로 가져오면 순환이 된다 — local-agent-bg 와 같은 방식).
 */

export type SchedHost = {
	/** 새 작업 하나 — local-agent startRun. 돌려준 값 = 실행 id. */
	start: (o: {
		prompt: string;
		target: string;
		origin: string;
		schedule: { id: string; title: string };
		/** 먼저 돌린 명령의 결과 — 실행이 지시(user)와 따로 «pre» 사건으로 남기고, 모델에게는 지시 끝에 붙여 준다(local-agent.ts beginTurn). */
		pre?: PreResult;
		model?: string;
		think?: string;
		compact?: number;
		web?: boolean;
		korean?: boolean;
		host?: string;
	}) => Promise<string>;
	/** 실행의 상태(running · idle · …) — 모르면 null. */
	status: (id: string) => string | null;
	/** 그 대상의 실행을 이 프로세스가 맡나(남의 프로세스가 주인이면 시계를 돌리지 않는다). */
	owns: (t: string) => boolean;
	/** 먼저 돌릴 명령 — 샌드박스 밖에서 허용 목록의 키 하나를 돌린다(./local-agent-host-cmd runHostCmd). */
	pre: (t: string, key: string) => Promise<PreResult>;
	/** 그 대상의 허용 목록 키들(만들기 · 고치기 검사). */
	preKeys: (t: string) => string[];
};

const TICK_MS = 30_000;
// preBusy = 먼저 돌릴 명령이 도는 중인 예약 id — 그동안 «지금 실행»·시계가 같은 예약을 또 띄우지 않게(명령은 몇 분 걸린다).
type SchedState = { host?: SchedHost; timer?: ReturnType<typeof setInterval>; ticking?: boolean; cache: Map<string, Schedule[]>; preBusy: Set<string> };
const G = globalThis as unknown as { __agentSched?: SchedState };
const S: SchedState = (G.__agentSched ??= { cache: new Map(), preBusy: new Set() });
S.preBusy ??= new Set(); // 판을 올리기 전 프로세스의 상태(HMR)에는 없다

const fileOf = (t: string) => path.join(qwenBase(t), 'schedules.json');

function load(t: string): Schedule[] {
	const hit = S.cache.get(t);
	if (hit) return hit;
	let list: Schedule[] = [];
	try {
		const j = JSON.parse(fs.readFileSync(fileOf(t), 'utf8')) as { schedules?: Schedule[] };
		list = (j.schedules ?? []).map((s) => ({ ...s, target: t, history: s.history ?? [] }));
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`[schedule] ${t} 예약 파일을 못 읽었다:`, (e as Error).message);
	}
	S.cache.set(t, list);
	return list;
}

function save(t: string) {
	const f = fileOf(t);
	fs.mkdirSync(path.dirname(f), { recursive: true });
	fs.writeFileSync(`${f}.tmp`, JSON.stringify({ schedules: load(t) }, null, 1));
	fs.renameSync(`${f}.tmp`, f);
}

function find(id: string): Schedule {
	for (const t of targetNames()) {
		const s = load(t).find((x) => x.id === id);
		if (s) return s;
	}
	throw new Error(`없는 예약이다: ${id}`);
}

function newId(): string {
	return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** 다음 예정을 지금 기준으로 다시 잡는다 — 만들기 · 고치기 · 켜기에서. */
function reschedule(s: Schedule, now = new Date()) {
	s.retryAt = undefined;
	s.nextAt = s.enabled ? (nextFire(s.when, now)?.toISOString() ?? undefined) : undefined;
}

export function listSchedules(t: string): Schedule[] {
	return [...load(t)].sort((a, b) => (a.nextAt ?? '9').localeCompare(b.nextAt ?? '9') || a.created.localeCompare(b.created));
}

export type SchedInput = { title?: unknown; prompt?: unknown; when?: unknown; enabled?: unknown; prefs?: unknown; pre?: unknown };

/** 먼저 돌릴 명령 — '' · null = 없음. 키는 그 대상의 허용 목록에 있어야 한다(없는 키를 조용히 버리면 «명령 없이» 도는 다른 예약이 된다 ⇒ 던진다). */
function checkPre(t: string, v: unknown): string | undefined {
	if (v === undefined || v === null || v === '') return undefined;
	if (typeof v !== 'string') throw new Error('pre 값이 잘못됐다');
	const keys = S.host?.preKeys(t) ?? [];
	if (!keys.includes(v)) throw new Error(`먼저 돌릴 명령 «${v}» 은(는) 이 대상의 허용 목록에 없다(${keys.join(' · ') || '목록 비었음'}) — 대상 설정 vibe-ai.json host_commands`);
	return v;
}

function checkText(v: unknown, name: string, max: number): string {
	if (typeof v !== 'string' || !v.trim()) throw new Error(`${name}이(가) 비었다`);
	if (v.length > max) throw new Error(`${name}이(가) 너무 길다(${max}자까지)`);
	return v.trim();
}

export function createSchedule(t: string, b: SchedInput, origin: string): Schedule {
	const prompt = checkText(b.prompt, '지시', 20_000);
	const s: Schedule = {
		id: newId(),
		target: t,
		title: b.title === undefined || b.title === '' ? prompt.split('\n')[0].slice(0, 80) : checkText(b.title, '제목', 120),
		prompt,
		when: checkWhen(b.when),
		enabled: b.enabled === undefined ? true : b.enabled === true,
		prefs: checkPrefs(b.prefs) as SchedPrefs,
		...(checkPre(t, b.pre) ? { pre: b.pre as string } : {}),
		created: new Date().toISOString(),
		origin,
		history: []
	};
	reschedule(s);
	load(t).push(s);
	save(t);
	return s;
}

export function updateSchedule(id: string, b: SchedInput, origin: string): Schedule {
	const s = find(id);
	const next = { ...s };
	if (b.title !== undefined) next.title = checkText(b.title, '제목', 120);
	if (b.prompt !== undefined) next.prompt = checkText(b.prompt, '지시', 20_000);
	if (b.when !== undefined) next.when = checkWhen(b.when);
	if (b.prefs !== undefined) next.prefs = checkPrefs(b.prefs);
	if (b.pre !== undefined) next.pre = checkPre(s.target, b.pre);
	if (b.enabled !== undefined) {
		if (typeof b.enabled !== 'boolean') throw new Error('enabled 값이 잘못됐다');
		next.enabled = b.enabled;
	}
	Object.assign(s, next, { updated: new Date().toISOString(), origin: origin || s.origin });
	if (!s.pre) delete s.pre;
	reschedule(s);
	save(s.target);
	return s;
}

export function deleteSchedule(id: string) {
	const s = find(id);
	const list = load(s.target);
	list.splice(list.indexOf(s), 1);
	save(s.target);
}

/** 예약 하나를 지금 띄운다 — «지금 실행» 버튼(manual)과 시계(due)가 같이 쓴다. 다음 예정은 건드리지 않는다.
 *  먼저 돌릴 명령(pre)이 있으면 그것부터 — 결과를 지시와 따로 넘긴다(실행이 화면엔 따로 · 모델엔 지시 끝에 붙여 · local-agent.ts beginTurn). */
async function fire(s: Schedule, due: string | undefined, origin?: string): Promise<string> {
	if (!S.host) throw new Error('예약 시계가 아직 서지 않았다 — 실행 데몬이 실행 관리를 읽기 전이다');
	let pre: PreResult | undefined;
	if (s.pre) {
		S.preBusy.add(s.id);
		try {
			pre = await S.host.pre(s.target, s.pre);
		} finally {
			S.preBusy.delete(s.id);
		}
	}
	// [WHY 2026-12-17] 사용자 «지금 실행 프롬프트와 daily-watch 실행 결과가 같은 입력으로 되어 있는데 따로 분리를» — 지시와 출력을 따로 넘긴다
	//   (화면은 지시 말풍선 + 접힌 출력 블록 · 모델에게 가는 글은 그대로 prePrompt).
	const id = await S.host.start({
		prompt: s.prompt,
		...(pre ? { pre } : {}),
		target: s.target,
		origin: origin || s.origin || defaultOrigin(),
		schedule: { id: s.id, title: s.title },
		...s.prefs
	});
	s.lastRun = id;
	s.history = pushHist(s.history, {
		at: new Date().toISOString(),
		...(due ? { due } : { manual: true }),
		state: 'started',
		run: id,
		...(pre ? { pre: { key: pre.key, code: pre.code, ms: pre.ms, ...(pre.timedOut ? { timedOut: true } : {}), ...(pre.log ? { log: pre.log } : {}) } } : {})
	});
	return id;
}

/** «지금 실행» — 먼저 돌릴 명령이 없으면 띄운 실행 id 를, 있으면 명령이 끝난 뒤 띄우도록 걸어 두고 pending 을 돌려준다
 *  (명령은 몇 분 걸린다 — 요청을 그동안 붙잡지 않는다 · 결과는 예약의 최근 기록과 작업 목록에 나온다). */
export async function runScheduleNow(id: string, origin: string): Promise<{ id?: string; pending?: true }> {
	const s = find(id);
	if (S.preBusy.has(s.id)) throw new Error('이 예약의 먼저 돌릴 명령이 지금 도는 중이다');
	if (s.lastRun && S.host?.status(s.lastRun) === 'running') throw new Error(`이 예약의 앞 실행(${s.lastRun})이 아직 일하는 중이다`);
	if (!s.pre)
		try {
			return { id: await fire(s, undefined, origin) };
		} finally {
			save(s.target);
		}
	void fire(s, undefined, origin)
		.catch((e) => (s.history = pushHist(s.history, { at: new Date().toISOString(), manual: true, state: 'error', note: (e as Error).message.slice(0, 300) })))
		.finally(() => save(s.target));
	return { pending: true };
}

function defaultOrigin(): string {
	return `http://127.0.0.1:${process.env.VIBE_AI_AGENTD_PORT ?? (role() === 'agentd' ? 5190 : process.env.PORT ?? 5180)}`;
}

/** 시계 한 번 — 모든 대상의 켜진 예약을 본다. 겹쳐 돌지 않는다(앞 번이 startRun 을 기다리는 중이면 건너뛴다).
 *  [WHY 2026-12-17] 먼저 돌릴 명령이 있는 예약은 그 명령(몇 분)을 이 시계 안에서 기다린다 — 그동안 다른 예약은 다음 번(30초 단위)으로 밀린다.
 *  예약이 몇 개 안 되는 지금은 순서대로가 단순하고, 밀린 예약도 GRACE_MS 안이라 놓치지 않는다. */
export async function tickSchedules(now = new Date()) {
	if (S.ticking || !S.host) return;
	S.ticking = true;
	try {
		let names: string[] = [];
		try {
			names = targetNames();
		} catch {
			return; // 대상 등록부가 깨졌다 — 다음 번에
		}
		for (const t of names) {
			if (!S.host.owns(t)) continue;
			let dirty = false;
			for (const s of load(t)) {
				const busy = S.preBusy.has(s.id) || (!!s.lastRun && S.host.status(s.lastRun) === 'running');
				const a = tickAction(s, now, busy);
				if (a.act === 'none') continue;
				dirty = true;
				const rec = (h: SchedHist) => (s.history = pushHist(s.history, h));
				if (a.act === 'miss' || a.act === 'skip') {
					rec({
						at: now.toISOString(),
						due: a.due,
						state: a.act === 'miss' ? 'missed' : 'skipped',
						note: a.act === 'skip' ? a.why : `맥이 꺼져 있었거나 계속 실패했다(${Math.round((now.getTime() - new Date(a.due).getTime()) / 3600_000)}시간 지남)`
					});
					s.nextAt = a.nextAt ?? undefined;
					s.retryAt = undefined;
					continue;
				}
				try {
					await fire(s, a.due);
					s.nextAt = nextFire(s.when, now)?.toISOString() ?? undefined;
					s.retryAt = undefined;
				} catch (e) {
					// 호스트가 바쁨 · 데몬이 막 떴음 등 — RETRY_MS 뒤 다시(GRACE_MS 를 넘기면 tickAction 이 «놓침»으로 넘긴다)
					const msg = (e as Error).message.slice(0, 300);
					const last = s.history[0];
					if (!(last?.state === 'error' && last.due === a.due && last.note === msg)) rec({ at: now.toISOString(), due: a.due, state: 'error', note: msg });
					s.retryAt = new Date(now.getTime() + RETRY_MS).toISOString();
				}
			}
			if (dirty) save(t);
		}
	} catch (e) {
		console.error('[schedule] 시계 오류:', (e as Error).message);
	} finally {
		S.ticking = false;
	}
}

/** local-agent.ts 가 부른다 — 실행 손잡이를 받고 시계를 세운다(실행을 맡는 프로세스에서만 · 시험에서는 세우지 않는다). */
export function initScheduler(host: SchedHost) {
	S.host = host;
	if (S.timer || process.env.VITEST) return;
	if (role() !== 'agentd' && agentdUrl()) return; // 웹 앱 — 실행은 데몬이 맡는다
	S.timer = setInterval(() => void tickSchedules(), TICK_MS);
	S.timer.unref?.();
	setTimeout(() => void tickSchedules(), 3000).unref?.();
}
