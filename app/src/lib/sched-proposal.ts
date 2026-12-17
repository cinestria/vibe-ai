import { checkWhen, describeNext, describeWhen, nextFire, type Schedule, type When } from './agent-schedule';

/**
 * 모델의 예약 «제안» — 만들기 · 고치기(끄기 · 켜기 포함) · 지우기. Chat(도구 schedule_chat · schedule_change)과 Code(답 끝 ```schedule 블록)가 같이 쓴다.
 *
 * [WHY 2026-12-17] 사용자 «아직 스스로 예약은 못거네? 걸수 있게» → «모델이 스스로 예약 수정도 가능하지?» → «만들어 주고 코드도 같은 방식으로».
 *   모델은 바꿀 점을 «제안»만 하고, 화면 카드를 사람이 눌러야 반영된다. 예약은 사람이 없는 동안 계속 도는 무인 실행이라, 검색 결과 · 웹 글 ·
 *   명령 출력에 섞인 지시로 모델이 예약을 몰래 만들거나 바꾸거나 지우지 못하게 남는 변경의 마지막 한 걸음은 사람이 한다(SAFETY · 배포 제안과 같은 모양).
 *   고치기 · 지우기 제안은 그 순간의 예약 값을 before 로 같이 담는다 — 카드가 «무엇이 → 무엇으로»를 보여 주고, 나중에 다시 열어도 같다.
 */

export type SchedPatch = { title?: string; prompt?: string; when?: When; enabled?: boolean; pre?: string | null };
type Before = { title: string; when: When; enabled: boolean; prompt?: string; pre?: string };
export type SchedProposal =
	| { op: 'create'; title: string; prompt: string; when: When; pre?: string }
	| { op: 'update'; id: string; title: string; patch: SchedPatch; before: Before }
	| { op: 'delete'; id: string; title: string; before: Before };
export type Existing = Pick<Schedule, 'id' | 'title' | 'when' | 'enabled' | 'prompt'> & { pre?: string };

const str = (v: unknown) => typeof v === 'string';
const MAX_PROMPT = 20_000;

function text(v: unknown, name: string, max: number): string {
	if (!str(v) || !(v as string).trim()) throw new Error(`${name}이(가) 비었다`);
	if ((v as string).length > max) throw new Error(`${name}이(가) 너무 길다(${max}자까지)`);
	return (v as string).trim();
}

function beforeOf(s: Existing): Before {
	return { title: s.title, when: s.when, enabled: s.enabled, prompt: s.prompt.slice(0, 2000), ...(s.pre ? { pre: s.pre } : {}) };
}

/**
 * 모델이 낸 인자 → 제안. 틀리면 { error } — 모델에게 그대로 돌려 고치게 한다(Chat) · 화면에 «받지 않았다»로 남긴다(Code).
 * raw = { op: 'create' | 'update' | 'delete', id?, title?, prompt?, when?, enabled?, pre? } — op 가 없으면 create(Chat schedule_chat).
 * preKeys = 그 대상의 «먼저 돌릴 명령» 허용 목록(Code) — 없으면 pre 를 받지 않는다(Chat).
 */
export function checkProposal(raw: unknown, existing: readonly Existing[], o: { preKeys?: string[]; now?: Date } = {}): SchedProposal | { error: string } {
	try {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('JSON 객체 하나여야 한다');
		const a = raw as Record<string, unknown>;
		const op = a.op ?? 'create';
		const now = o.now ?? new Date();
		const checkPre = (v: unknown): string | null | undefined => {
			if (v === undefined) return undefined;
			if (v === null || v === '') return null;
			if (!o.preKeys) throw new Error('pre(먼저 돌릴 명령)는 여기서 쓰지 않는다');
			if (!str(v) || !o.preKeys.includes(v as string)) throw new Error(`pre «${String(v)}» 은(는) 허용 목록에 없다(${o.preKeys.join(' · ') || '목록 비었음'})`);
			return v as string;
		};
		const future = (w: When) => {
			if (!nextFire(w, now)) throw new Error('once 의 시각이 이미 지났다 — 앞으로의 시각으로');
			return w;
		};
		if (op === 'create') {
			const prompt = text(a.prompt, 'prompt', MAX_PROMPT);
			const when = future(checkWhen(a.when));
			const title = str(a.title) && (a.title as string).trim() ? (a.title as string).trim().slice(0, 120) : prompt.split('\n')[0].slice(0, 80);
			const pre = checkPre(a.pre);
			return { op, title, prompt, when, ...(pre ? { pre } : {}) };
		}
		if (op !== 'update' && op !== 'delete') throw new Error('op 는 create · update · delete 중 하나다');
		if (!str(a.id)) throw new Error('id 가 없다 — 바꿀 예약의 id(목록에 있는 값)');
		const s = existing.find((x) => x.id === a.id);
		if (!s) throw new Error(`없는 예약이다: ${a.id}(있는 것: ${existing.map((x) => `${x.id} «${x.title}»`).join(' · ') || '없음'})`);
		if (op === 'delete') return { op, id: s.id, title: s.title, before: beforeOf(s) };
		const patch: SchedPatch = {};
		if (a.title !== undefined && (a.title as string)?.trim?.() !== s.title) patch.title = text(a.title, 'title', 120);
		if (a.prompt !== undefined && a.prompt !== s.prompt) patch.prompt = text(a.prompt, 'prompt', MAX_PROMPT);
		if (a.when !== undefined) {
			const w = future(checkWhen(a.when));
			if (JSON.stringify(w) !== JSON.stringify(s.when)) patch.when = w;
		}
		if (a.enabled !== undefined) {
			if (typeof a.enabled !== 'boolean') throw new Error('enabled 는 true · false');
			if (a.enabled !== s.enabled) patch.enabled = a.enabled;
		}
		const pre = checkPre(a.pre);
		if (pre !== undefined && (pre ?? undefined) !== s.pre) patch.pre = pre;
		if (!Object.keys(patch).length) throw new Error('바뀌는 것이 없다 — 지금 값과 같다');
		return { op, id: s.id, title: s.title, patch, before: beforeOf(s) };
	} catch (e) {
		return { error: (e as Error).message };
	}
}

/** 저장된 제안 다시 읽기(대화 파일 · 실행 기록) — 모양이 맞을 때만. op 없는 옛 Chat 제안 = create. */
export function normalizeProposal(v: unknown): SchedProposal | null {
	const o = v as Record<string, unknown> | null;
	if (!o || typeof o !== 'object') return null;
	try {
		const op = o.op ?? 'create';
		if (op === 'create') {
			if (!str(o.title) || !str(o.prompt)) return null;
			return { op, title: (o.title as string).slice(0, 120), prompt: (o.prompt as string).slice(0, MAX_PROMPT), when: checkWhen(o.when), ...(str(o.pre) && o.pre ? { pre: o.pre as string } : {}) };
		}
		if ((op !== 'update' && op !== 'delete') || !str(o.id) || !str(o.title)) return null;
		const b = o.before as Record<string, unknown>;
		if (!b || !str(b.title)) return null;
		const before: Before = { title: b.title as string, when: checkWhen(b.when), enabled: b.enabled === true, ...(str(b.prompt) ? { prompt: b.prompt as string } : {}), ...(str(b.pre) ? { pre: b.pre as string } : {}) };
		if (op === 'delete') return { op, id: o.id as string, title: o.title as string, before };
		const p = (o.patch ?? {}) as Record<string, unknown>;
		const patch: SchedPatch = {};
		if (str(p.title)) patch.title = p.title as string;
		if (str(p.prompt)) patch.prompt = (p.prompt as string).slice(0, MAX_PROMPT);
		if (p.when !== undefined) patch.when = checkWhen(p.when);
		if (typeof p.enabled === 'boolean') patch.enabled = p.enabled;
		if (p.pre === null || str(p.pre)) patch.pre = p.pre as string | null;
		return { op, id: o.id as string, title: o.title as string, patch, before };
	} catch {
		return null;
	}
}

/** 카드 머리 — «⏰ 새 예약 · 제목» · «✎ 예약 고치기 · 제목» · «🗑 예약 지우기 · 제목». */
export function proposalHead(p: SchedProposal): string {
	return p.op === 'create' ? `⏰ 새 예약 · ${p.title}` : p.op === 'update' ? `✎ 예약 고치기 · ${p.title}` : `🗑 예약 지우기 · ${p.title}`;
}

/** 카드 본문 줄 — 만들기 = 언제 · 첫 실행 / 고치기 = 바뀌는 칸마다 «앞 → 뒤» / 지우기 = 지금 값. */
export function proposalLines(p: SchedProposal, now = new Date()): string[] {
	const onoff = (b: boolean) => (b ? '켜짐' : '꺼짐');
	if (p.op === 'create') {
		const n = nextFire(p.when, now);
		return [`${describeWhen(p.when)} · 첫 실행 ${n ? describeNext(n.toISOString(), now) : '이미 지난 시각'}`, ...(p.pre ? [`먼저 돌릴 명령 ${p.pre}`] : [])];
	}
	if (p.op === 'delete') return [`${describeWhen(p.before.when)} · 지금 ${onoff(p.before.enabled)} — 지우면 되돌릴 수 없다(이미 띄운 것은 남는다)`];
	const out: string[] = [];
	const q = p.patch;
	if (q.title !== undefined) out.push(`제목: ${p.before.title} → ${q.title}`);
	if (q.when) out.push(`언제: ${describeWhen(p.before.when)} → ${describeWhen(q.when)}`);
	if (q.enabled !== undefined) out.push(`상태: ${onoff(p.before.enabled)} → ${onoff(q.enabled)}`);
	if (q.pre !== undefined) out.push(`먼저 돌릴 명령: ${p.before.pre ?? '없음'} → ${q.pre ?? '없음'}`);
	if (q.prompt !== undefined) out.push('지시(질문)를 바꾼다 — 아래 «새 지시»');
	return out;
}

/** 모델에게 보여 줄 예약 목록 — 한 줄에 하나(id · 제목 · 언제 · 켜짐 · 다음) + 지시 앞부분. */
export function listForModel(list: readonly (Existing & { nextAt?: string })[], now = new Date(), promptChars = 300): string {
	if (!list.length) return '(예약 없음)';
	return list
		.map((s) => {
			const head = `- id=${s.id} «${s.title}» · ${describeWhen(s.when)} · ${s.enabled ? `켜짐 · 다음 ${s.nextAt ? describeNext(s.nextAt, now) : '없음'}` : '꺼짐'}${s.pre ? ` · 먼저 돌릴 명령 ${s.pre}` : ''}`;
			const p = s.prompt.replace(/\s+/g, ' ').trim();
			return `${head}\n  지시: ${p.length > promptChars ? `${p.slice(0, promptChars)}…` : p}`;
		})
		.join('\n');
}

/** Code 답 끝 ```schedule 블록 — 블록마다 JSON 객체 하나 · 배열 · 또는 줄마다 JSON 하나. 못 읽은 것은 { error }. */
export function scheduleBlocks(text: string): unknown[] {
	const out: unknown[] = [];
	for (const m of text.matchAll(/```schedule[^\n]*\n([\s\S]*?)```/g)) {
		const body = m[1].trim();
		if (!body) continue;
		try {
			const j = JSON.parse(body);
			out.push(...(Array.isArray(j) ? j : [j]));
			continue;
		} catch {
			/* 줄마다 */
		}
		for (const l of body.split('\n').map((x) => x.trim()).filter(Boolean)) {
			try {
				out.push(JSON.parse(l));
			} catch {
				out.push({ error: `JSON 으로 읽지 못했다: ${l.slice(0, 80)}` });
			}
		}
	}
	return out;
}
