import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { dataDir } from './target';
import { agentdUrl, role } from './agentd';
import { loadChat, saveChat, titleKey, type LoggedMsg } from './llm-chat-log';
import { checkChatReq, prepareChat, runChat } from './llm-chat-run';
import { checkPrefs, checkWhen, nextFire, pushHist, RETRY_MS, tickAction, type SchedHist, type Schedule } from '#lib/agent-schedule.ts';
import { foldChatEvent, type FoldMsg } from '#lib/llm-chat-fold.ts';
import { KOREAN_ONLY } from '#lib/llm-korean.ts';

/**
 * Chat 예약 — 정해진 때에 이 질문으로 «새 대화» 하나를 만들고 답을 받아 둔다. 규칙(언제 · 다음 예정 · 때가 됐을 때 할 일)은 Code 예약과 같은
 *   순수 모듈 `#lib/agent-schedule.ts`, 화면은 같은 상세 · 창(`AgentScheduleView` · `AgentScheduleDialog` 의 kind='chat').
 *
 * [WHY 2026-12-17] 사용자 «Chat 탭에도 만들어줘»(Code 탭의 예약 작업을 보고) — 차이:
 *   - 시계 = 실행 데몬(사용자 «이것도 실행 데몬으로 하는게 낫지 않아?» → «데몬으로 옮겨»). 처음엔 «판을 안 올려도 된다»는 까닭으로 웹 앱에 뒀는데,
 *     웹 앱은 터미널 Ctrl+C 로 끄고 main 체크아웃에서 고친 코드가 바로 도는 «자유롭게 다시 띄우는» 프로세스라 매일 도는 무인 실행
 *     (답 받기 최대 30분)을 맡기기에 맞지 않다 — Code 예약과 같이 데몬(setsid · 고정 판)이 맡는다. API = /api/agent/chat-schedules(웹 앱이 데몬으로 넘긴다).
 *     데몬 주소 없이 뜬 웹 앱(한 프로세스 구성)이면 그 웹 앱이 맡는다 — Code 예약과 같은 규칙.
 *     다음 예정(nextAt)을 파일에 적어 두므로 데몬이 다시 떠도 놓친 때를 안다(12시간 안이면 한 번 따라 돈다 — Code 와 같다).
 *   - 같은 데이터 폴더를 보는 프로세스가 둘이면(데몬 + 주소 없이 뜬 웹 앱) 한쪽만 돈다(`llm-schedules.owner` 의 pid — 살아 있는 다른 프로세스가 쥐고 있으면 건너뛴다).
 *   - Vercel(배포본)에서는 돌지 않는다 — 시계를 붙잡을 프로세스가 없다(API 도 503).
 *   - 띄우기 = 호스트 고르기 · 모델 확인(prepareChat)까지. 거기서 실패하면(호스트 바쁨 · 꺼짐) Code 와 같이 5분마다 다시.
 *     그 뒤 생성은 시계 밖에서 돌며 몇 초마다 대화 파일에 중간 답을 쓴다(열어 보면 쓰는 중인 답이 보인다).
 *   - 저장 = 데이터 폴더 `llm-schedules.json`(대화가 R2 에 있어도 예약은 시계가 도는 맥에).
 */

const TICK_MS = 30_000;
const RUN_LIMIT_MS = 30 * 60_000; // 대화 한 번의 상한 — 도구 왕복이 끝없이 걸리면 끊는다
const SAVE_EVERY_MS = 3_000;

type State = {
	list?: Schedule[];
	timer?: ReturnType<typeof setInterval>;
	ticking?: boolean;
	tick?: () => Promise<void>; // HMR 로 모듈이 다시 읽혀도 타이머는 하나 · 부르는 함수는 새 판
	running: Map<string, string>; // 예약 id → 답을 받는 중인 대화 id
};
const G = globalThis as unknown as { __llmSched?: State };
const S: State = (G.__llmSched ??= { running: new Map() });

const fileOf = () => path.join(dataDir(), 'llm-schedules.json');
const ownerOf = () => path.join(dataDir(), 'llm-schedules.owner');

/** 배포본(Vercel) — 예약을 쓰지 못하는 사유. 쓸 수 있으면 null. */
export function schedUnavailable(): string | null {
	return process.env.VERCEL ? 'Chat 예약은 맥에서 도는 웹 앱에서만 쓴다 — 배포본에는 시계를 돌릴 프로세스가 없다' : null;
}

function load(): Schedule[] {
	if (S.list) return S.list;
	let list: Schedule[] = [];
	try {
		const j = JSON.parse(fs.readFileSync(fileOf(), 'utf8')) as { schedules?: Schedule[] };
		list = (j.schedules ?? []).map((s) => ({ ...s, target: '', history: s.history ?? [] }));
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[llm-schedule] 예약 파일을 못 읽었다:', (e as Error).message);
	}
	return (S.list = list);
}

function save() {
	const f = fileOf();
	fs.mkdirSync(path.dirname(f), { recursive: true });
	fs.writeFileSync(`${f}.tmp`, JSON.stringify({ schedules: load() }, null, 1));
	fs.renameSync(`${f}.tmp`, f);
}

function find(id: string): Schedule {
	const s = load().find((x) => x.id === id);
	if (!s) throw new Error(`없는 예약이다: ${id}`);
	return s;
}

function reschedule(s: Schedule, now = new Date()) {
	s.retryAt = undefined;
	s.nextAt = s.enabled ? (nextFire(s.when, now)?.toISOString() ?? undefined) : undefined;
}

function checkText(v: unknown, name: string, max: number): string {
	if (typeof v !== 'string' || !v.trim()) throw new Error(`${name}이(가) 비었다`);
	if (v.length > max) throw new Error(`${name}이(가) 너무 길다(${max}자까지)`);
	return v.trim();
}

/** Chat 예약의 실행 설정 — 모델이 있어야 한다(Chat 은 기본 모델이 없다 · 화면이 헤더의 모델을 담아 보낸다). */
function checkChatPrefs(v: unknown) {
	const p = checkPrefs(v);
	if (!p.model) throw new Error('모델이 비었다 — Chat 헤더에서 모델을 고른 뒤 «헤더 설정으로»');
	return p;
}

export function listChatSchedules(): Schedule[] {
	return [...load()].sort((a, b) => (a.nextAt ?? '9').localeCompare(b.nextAt ?? '9') || a.created.localeCompare(b.created));
}

/** 답을 받는 중인 대화 id 들 — 화면이 기록 행에 «답하는 중»을 붙인다. */
export function runningChats(): string[] {
	return [...S.running.values()];
}

export type ChatSchedInput = { title?: unknown; prompt?: unknown; when?: unknown; enabled?: unknown; prefs?: unknown };

export function createChatSchedule(b: ChatSchedInput): Schedule {
	const prompt = checkText(b.prompt, '질문', 20_000);
	const s: Schedule = {
		id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
		target: '',
		title: b.title === undefined || b.title === '' ? prompt.split('\n')[0].slice(0, 80) : checkText(b.title, '제목', 120),
		prompt,
		when: checkWhen(b.when),
		enabled: b.enabled === undefined ? true : b.enabled === true,
		prefs: checkChatPrefs(b.prefs),
		created: new Date().toISOString(),
		history: []
	};
	reschedule(s);
	load().push(s);
	save();
	return s;
}

export function updateChatSchedule(id: string, b: ChatSchedInput): Schedule {
	const s = find(id);
	const next = { ...s };
	if (b.title !== undefined) next.title = checkText(b.title, '제목', 120);
	if (b.prompt !== undefined) next.prompt = checkText(b.prompt, '질문', 20_000);
	if (b.when !== undefined) next.when = checkWhen(b.when);
	if (b.prefs !== undefined) next.prefs = checkChatPrefs(b.prefs);
	if (b.enabled !== undefined) {
		if (typeof b.enabled !== 'boolean') throw new Error('enabled 값이 잘못됐다');
		next.enabled = b.enabled;
	}
	Object.assign(s, next, { updated: new Date().toISOString() });
	reschedule(s);
	save();
	return s;
}

export function deleteChatSchedule(id: string) {
	const list = load();
	list.splice(list.indexOf(find(id)), 1);
	save();
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** 예약 하나를 지금 띄운다 — 호스트 · 모델을 확인하고(실패하면 던진다 → 시계가 다시 해 본다) 대화 파일을 만든 뒤, 답은 시계 밖에서 받는다. */
async function fire(s: Schedule, due: string | undefined): Promise<string> {
	const p = s.prefs;
	const chatId = randomUUID();
	const system = p.korean ? KOREAN_ONLY : '';
	const req = checkChatReq({
		model: p.model,
		think: p.think ?? 'high',
		web: p.web === true,
		paint: p.paint === true,
		host: p.host ?? 'auto',
		session: chatId,
		messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: s.prompt }]
	});
	const prep = await prepareChat(req);

	const d = new Date();
	const ans: FoldMsg = { role: 'assistant', content: '', thinking: '' };
	const msgs = (): LoggedMsg[] => {
		const { thinking, ...rest } = ans;
		return [{ role: 'user', content: s.prompt }, { ...rest, ...(thinking ? { thinking } : {}) } as LoggedMsg];
	};
	// 제목 = 예약 제목 + 날짜(사이드바 · 기록에서 어느 날 것인지) — 모델에게 짓게 하지 않는다(호스트를 한 번 더 깨우지 않게)
	const head = { model: req.model, think: req.think, ...(system ? { system } : {}), title: `${s.title} · ${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`, schedule: { id: s.id, title: s.title } };
	// 사람이 답을 기다리지 않고 이어서 물었으면(화면이 대화를 통째로 저장했다) 더 쓰지 않는다 — 그 대화는 이제 사람의 것이다.
	let handedOff = false;
	const write = async () => {
		if (handedOff) return;
		const cur = await loadChat(chatId).catch(() => null);
		if (cur && Array.isArray(cur.msgs) && cur.msgs.filter((m: LoggedMsg) => m.role === 'user').length > 1) return void (handedOff = true);
		await saveChat(chatId, { ...head, titleFor: titleKey(msgs()), msgs: msgs() });
	};
	await write();

	s.lastRun = chatId;
	s.history = pushHist(s.history, { at: d.toISOString(), ...(due ? { due } : { manual: true }), state: 'started', run: chatId });
	S.running.set(s.id, chatId);

	void (async () => {
		const ctrl = new AbortController();
		const limit = setTimeout(() => ctrl.abort(), RUN_LIMIT_MS);
		const t0 = Date.now();
		let last = 0;
		try {
			await runChat(
				prep,
				(ev) => {
					foldChatEvent(ans, ev, (Date.now() - t0) / 1000);
					if (Date.now() - last > SAVE_EVERY_MS) {
						last = Date.now();
						void write().catch(() => {});
					}
				},
				ctrl.signal
			);
		} catch (e) {
			ans.error = ctrl.signal.aborted ? `${RUN_LIMIT_MS / 60_000}분 상한에 걸려 끊었다` : String((e as Error).message ?? e);
			const h = s.history.find((x) => x.run === chatId);
			if (h) h.note = `답 실패: ${ans.error.slice(0, 200)}`;
		} finally {
			clearTimeout(limit);
			if (S.running.get(s.id) === chatId) S.running.delete(s.id);
			await write().catch((e) => console.error('[llm-schedule] 대화 저장 실패:', (e as Error).message));
			try {
				save();
			} catch {
				/* 다음 저장에 실린다 */
			}
		}
	})();
	return chatId;
}

/** «지금 실행» — 만든 대화 id(답은 그 대화에 쌓인다). */
export async function runChatScheduleNow(id: string): Promise<string> {
	const s = find(id);
	if (S.running.has(s.id)) throw new Error('이 예약의 앞 대화가 아직 답하는 중이다');
	try {
		return await fire(s, undefined);
	} finally {
		save();
	}
}

/** 이 프로세스가 시계를 쥐나 — 쥔 pid 가 살아 있는 다른 프로세스면 아니다(같은 데이터 폴더의 웹 앱 둘). */
function ownsClock(): boolean {
	const f = ownerOf();
	try {
		const pid = Number(fs.readFileSync(f, 'utf8').trim());
		if (pid && pid !== process.pid) {
			try {
				process.kill(pid, 0);
				return false; // 살아 있다
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code === 'EPERM') return false;
			}
		}
		if (pid === process.pid) return true;
	} catch {
		/* 없음 — 쥔다 */
	}
	try {
		fs.mkdirSync(path.dirname(f), { recursive: true });
		fs.writeFileSync(f, String(process.pid));
	} catch {
		return false;
	}
	return true;
}

export async function tickChatSchedules(now = new Date()) {
	if (S.ticking) return;
	S.ticking = true;
	try {
		if (!load().length || !ownsClock()) return;
		let dirty = false;
		for (const s of load()) {
			const a = tickAction(s, now, S.running.has(s.id));
			if (a.act === 'none') continue;
			dirty = true;
			const rec = (h: SchedHist) => (s.history = pushHist(s.history, h));
			if (a.act === 'miss' || a.act === 'skip') {
				rec({
					at: now.toISOString(),
					due: a.due,
					state: a.act === 'miss' ? 'missed' : 'skipped',
					note: a.act === 'skip' ? '앞 대화가 아직 답하는 중이다' : `웹 앱이 꺼져 있었거나 계속 실패했다(${Math.round((now.getTime() - new Date(a.due).getTime()) / 3600_000)}시간 지남)`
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
				const msg = (e as Error).message.slice(0, 300);
				const last = s.history[0];
				if (!(last?.state === 'error' && last.due === a.due && last.note === msg)) rec({ at: now.toISOString(), due: a.due, state: 'error', note: msg });
				s.retryAt = new Date(now.getTime() + RETRY_MS).toISOString();
			}
		}
		if (dirty) save();
	} catch (e) {
		console.error('[llm-schedule] 시계 오류:', (e as Error).message);
	} finally {
		S.ticking = false;
	}
}

/** hooks.server.ts 가 프로세스가 뜰 때 부른다 — 실행 데몬(또는 데몬 주소 없이 뜬 웹 앱)에서만 선다 · 데몬에 넘기는 웹 앱 · 배포본 · 시험은 세우지 않는다. */
export function initChatScheduler() {
	S.tick = () => tickChatSchedules();
	if (process.env.VITEST || schedUnavailable()) return;
	if (role() !== 'agentd' && agentdUrl()) {
		// 웹 앱 — 시계는 데몬이 맡는다. 시계를 웹 앱에 두던 판(f46d994)이 이 프로세스에 세운 타이머가 남아 있으면 내린다
		//   (Vite 가 모듈만 다시 읽어 globalThis 의 타이머는 산다 — 두면 owner pid 를 쥐고 데몬의 시계를 막는다).
		if (S.timer) clearInterval(S.timer);
		S.timer = undefined;
		return;
	}
	if (S.timer) return;
	S.timer = setInterval(() => void S.tick?.(), TICK_MS);
	S.timer.unref?.();
	setTimeout(() => void S.tick?.(), 3000).unref?.();
}

/** 시험 — 메모리 상태를 비운다(파일은 시험이 고른 데이터 폴더). */
export function _resetForTest() {
	S.list = undefined;
	S.running.clear();
	S.ticking = false;
}
