import type { Schedule } from '#lib/agent-schedule.ts';
import { checkProposal, listForModel, proposalHead, proposalLines, type SchedProposal } from '#lib/sched-proposal.ts';
import { agentdUrl, role } from './agentd';

/**
 * Chat 도구 `schedule_chat` — 모델이 «매일 9시에 …» 같은 부탁을 받으면 Chat 예약을 «제안»한다.
 *
 * [WHY 2026-12-17] 사용자 «아직 스스로 예약은 못거네? 걸수 있게» — 모델은 예약을 바로 저장하지 않는다. 제안(제목 · 질문 · 언제)을
 *   화면에 «예약 만들기» 카드로 띄우고, 사람이 눌러야 저장된다(POST /api/agent/chat-schedules). 까닭: 예약은 사람이 없는 동안 계속 도는
 *   무인 실행이다 — 검색 결과 · 웹 페이지 글(«자료»)에 섞인 지시로 모델이 예약을 몰래 쌓지 못하게, 남는 것을 만드는 마지막 한 걸음은 사람이 한다
 *   (이 저장소의 «무인은 단단한 경계 · 대화형은 사람이 경계» 원칙 · SAFETY). 실행 설정(모델 · 인터넷 …)은 카드를 누르는 순간의 헤더 값.
 *   예약이 띄운 무인 대화(#lib/server/llm-schedule)에는 이 도구를 주지 않는다 — 누를 사람이 없다.
 * [WHY 2026-12-17] 사용자 «모델이 스스로 예약 수정도 가능하지?» → «만들어 줘» — schedule_list(읽기 · 바로 실행) · schedule_change(고치기 · 끄기 ·
 *   지우기 «제안» · 카드)를 더한다. 검사 · 카드 글 = #lib/sched-proposal(Code 답 끝 ```schedule 블록과 같은 규칙).
 */

export type { SchedProposal };
export const SCHED_TOOL_NAMES = new Set(['schedule_chat', 'schedule_list', 'schedule_change']);

export const SCHED_TOOL_DEF = {
	type: 'function',
	function: {
		name: 'schedule_chat',
		description:
			'정해진 때(매일 · 평일 · 매주 · 한 번 · cron)에 질문 하나를 자동으로 돌리는 Chat 예약을 사용자에게 제안한다. ' +
			'사용자가 «매일 9시에 …해 줘» · «매주 월요일마다 …» · «내일 아침에 …» 처럼 반복이나 나중 실행을 부탁하면 부른다. ' +
			'부르면 사용자 화면에 «예약 만들기» 카드가 뜨고, 사용자가 눌러야 저장된다. 때가 되면 prompt 로 새 대화가 하나 만들어지고 지금과 같은 설정(인터넷 등)으로 답한다.',
		parameters: {
			type: 'object',
			properties: {
				title: { type: 'string', description: '짧은 이름(40자 안) — 예: «아침 경제 뉴스 브리핑»' },
				prompt: {
					type: 'string',
					description:
						'때가 되면 새 대화의 첫 질문으로 들어갈 글. 지금 대화를 모르는 채로 읽어도 되게 완결된 지시로 쓴다(무엇을 · 어떤 범위 · 어떤 모양으로). «어제»·«오늘» 같은 말은 그 실행 시각 기준으로 풀린다.'
				},
				when: {
					type: 'object',
					description:
						'언제. kind 에 따라: daily · weekdays → time · weekly → time + days · once → at · cron → expr. 시각은 이 맥의 지역 시간(한국 시간).',
					properties: {
						kind: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'once', 'cron'] },
						time: { type: 'string', description: 'HH:MM(24시) — 예: 09:00' },
						days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: 'weekly 의 요일 — 0 = 일 … 6 = 토' },
						at: { type: 'string', description: 'once 의 시각 — YYYY-MM-DDTHH:MM' },
						expr: { type: 'string', description: 'cron 식 5칸(분 시 일 월 요일)' }
					},
					required: ['kind']
				}
			},
			required: ['title', 'prompt', 'when']
		}
	}
} as const;

export const SCHED_LIST_DEF = {
	type: 'function',
	function: {
		name: 'schedule_list',
		description: '지금 있는 Chat 예약 목록(id · 제목 · 언제 · 켜짐 · 다음 실행 · 질문 앞부분)을 읽는다. 예약을 고치거나 끄거나 지우기 전에 먼저 불러 id 를 확인한다.',
		parameters: { type: 'object', properties: {} }
	}
} as const;

export const SCHED_CHANGE_DEF = {
	type: 'function',
	function: {
		name: 'schedule_change',
		description:
			'있는 Chat 예약을 고치거나(언제 · 제목 · 질문) 끄거나 켜거나 지우기를 사용자에게 제안한다. 먼저 schedule_list 로 id 를 확인한다. ' +
			'부르면 사용자 화면에 «바꾸기»(지우기면 «지우기») 카드가 뜨고, 사용자가 눌러야 반영된다. 바꿀 칸만 넣는다.',
		parameters: {
			type: 'object',
			properties: {
				op: { type: 'string', enum: ['update', 'delete'], description: 'update = 고치기 · 끄기(enabled:false) · 켜기 / delete = 지우기' },
				id: { type: 'string', description: 'schedule_list 의 id' },
				title: { type: 'string', description: '새 제목(바꿀 때만)' },
				prompt: { type: 'string', description: '새 질문 — 통째로 바꾼다(바꿀 때만)' },
				when: SCHED_TOOL_DEF.function.parameters.properties.when,
				enabled: { type: 'boolean', description: 'false = 끄기 · true = 켜기' }
			},
			required: ['op', 'id']
		}
	}
} as const;

/** 지금 Chat 예약들 — 웹 앱이면 실행 데몬에 묻는다(예약 · 시계는 데몬 것) · 데몬이거나 한 프로세스 구성이면 바로 읽는다. */
export async function chatSchedules(signal?: AbortSignal): Promise<Schedule[]> {
	const u = role() !== 'agentd' ? agentdUrl() : null;
	if (u) {
		const r = await fetch(new URL('/api/agent/chat-schedules', u), { signal });
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(j.error ?? `실행 데몬 ${r.status}`);
		return j.schedules as Schedule[];
	}
	const { listChatSchedules } = await import('./llm-schedule'); // 늦게 — llm-schedule 이 llm-chat-run 을 거쳐 이 파일을 가져온다
	return listChatSchedules();
}

/** 시스템 안내 한 단락 — 모델이 «예약을 걸 수 없다»고 하지 않게. */
export function schedGuide(): string {
	return [
		'예약 도구가 있다. 사용자가 정해진 때에 반복(또는 나중에 한 번) 무엇을 해 달라고 하면 schedule_chat 로 예약을 제안하라 — «예약을 걸 수 없다»고 하지 않는다. 지금 한 번 해 보여 달라는 부탁이 함께 있으면 그것도 이 대화에서 한다.',
		'있는 예약을 바꾸거나 끄거나 지우라고 하면 schedule_list 로 id 를 확인한 뒤 schedule_change 로 제안한다. 제안은 사용자가 카드를 눌러야 반영된다 — 이미 바뀌었다고 말하지 마라.'
	].join('\n');
}

type SchedToolResult = { ok: boolean; summary: string; content: string; proposal?: SchedProposal };

function proposed(p: SchedProposal, now: Date): SchedToolResult {
	const lines = proposalLines(p, now);
	const what = p.op === 'create' ? '예약 만들기' : p.op === 'delete' ? '지우기' : '바꾸기';
	return {
		ok: true,
		summary: `${proposalHead(p)} · ${lines.join(' · ')} — 카드에서 사용자가 눌러야 반영`,
		proposal: p,
		content:
			`사용자 화면에 카드를 띄웠다(${proposalHead(p)} · ${lines.join(' · ')}). 아직 반영되지 않았다 — 사용자가 카드의 «${what}»를 눌러야 반영된다. ` +
			'답에서 무엇이 어떻게 바뀌는지 짧게 알리고, 카드를 눌러 달라고 안내하라. 이미 반영됐다고 말하지 마라.'
	};
}

/** schedule_chat · schedule_list · schedule_change 실행 — 검사 → 제안(카드) · 목록. 틀리면 ok:false 와 고칠 점(모델이 고쳐 다시 부른다). */
export async function runSchedTool(name: string, rawArgs: string, signal?: AbortSignal, now = new Date()): Promise<SchedToolResult> {
	let a: Record<string, unknown>;
	try {
		a = JSON.parse(rawArgs || '{}');
	} catch {
		return { ok: false, summary: '인자가 JSON 이 아니다', content: '인자가 JSON 이 아니다 — JSON 으로 다시 보내라.' };
	}
	if (name === 'schedule_chat') {
		const p = checkProposal({ ...a, op: 'create' }, [], { now });
		return 'error' in p ? { ok: false, summary: p.error, content: `${p.error} — 고쳐서 다시 불러라.` } : proposed(p, now);
	}
	let list: Schedule[];
	try {
		list = await chatSchedules(signal);
	} catch (e) {
		const m = (e as Error).message;
		return { ok: false, summary: `예약 목록을 못 읽었다: ${m}`, content: `예약 목록을 못 읽었다(${m}) — 사용자에게 «예약» 탭에서 직접 하라고 안내하라.` };
	}
	if (name === 'schedule_list') return { ok: true, summary: `예약 ${list.length}개`, content: listForModel(list, now) };
	const p = checkProposal({ ...a, op: a.op ?? 'update' }, list, { now });
	return 'error' in p ? { ok: false, summary: p.error, content: `${p.error} — 고쳐서 다시 불러라.` } : proposed(p, now);
}
