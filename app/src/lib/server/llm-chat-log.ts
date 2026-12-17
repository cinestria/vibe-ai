import { deleteBlob, getBlob, listBlobs, mapLimit, putBlob } from './blob-store'

/**
 * gpu1 LLM 대화 기록 — 대화 하나 = 파일 하나(`<dir>/<chatId>.json`), 턴마다 통째로 원자 교체.
 *
 * [WHY 2026-12-06] 사용자: 「니가 바로 확인할수 있게」. 대화가 브라우저 localStorage 에만 있으면 Claude 세션이 읽을 길이
 *   그 브라우저를 직접 여는 것뿐이다. 맥 디스크에 남기면 `bin/llm-chats` 로 바로 읽는다.
 * 위치 = 저장소 밖(`$VIBE_AI_DATA/llm-chats`) — 대화는 커밋할 물건이 아니고, 저장소 안이면 `git add` 실수 한 번에 실린다.
 *   `LLM_LOG_DIR` 로 바꾼다. 읽는 쪽(`bin/llm-chats`)도 같은 기본값·같은 변수를 쓴다.
 * 쓰기 = tmp + rename(같은 디렉터리) — 쓰는 도중 죽어도 이전 판이 남는다.
 * [WHY 2026-12-09] 사용자 «웹에 올리고 싶다» → 저장은 `blob-store`(R2 env 가 있으면 R2 `llm-chats/<id>.json`, 없으면 위 디스크 자리).
 *   R2 를 쓰는 동안 `bin/llm-chats` 는 먼저 버킷에서 내려받아 같은 자리에서 읽는다.
 */

export const CHAT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export type LoggedMsg = {
	role: 'user' | 'assistant'
	content: string
	images?: string[]
	thinking?: string
	tools?: { id: string; name: string; args: unknown; ok?: boolean; summary?: string; shots?: { ref: string; label: string }[]; proposal?: unknown; saved?: string }[]
	gen?: { name: string; prompt: string; width?: number; height?: number; seed?: number; gen_ms?: number; load_ms?: number }[]
	error?: string
	stat?: { tokens: number; tps: number; totalSec: number; loadSec: number }
}

/** 첫 질문 열쇠 — 글(공백 접힘) + 그림 수. 이 값이 그대로인 동안 지은 제목(`#lib/server/llm-chat-title`)을 쓴다. */
export function titleKey(msgs: readonly LoggedMsg[]): string {
	const u = msgs.find((m) => m.role === 'user')
	if (!u) return ''
	return `${(u.content ?? '').replace(/\s+/g, ' ').trim()}#${u.images?.length ?? 0}`
}

/** 저장 — 지은 제목(`title` · `titleFor`)은 첫 질문이 그대로면 이어 받는다. `titled` = 이 판에 제목이 있나(없으면 호출자가 지을 차례). */
/** [WHY 2026-12-17] Chat 예약이 만든 대화 — 화면의 저장(통째로 덮어쓰기)이 와도 이어 받는다(사이드바가 «이어서 물었나»로 가른다 · #lib/llm-chat-fold inChatList). */
export type ChatSchedRef = { id: string; title: string }

export async function saveChat(
	id: string,
	rec: { model: string; think: string; system?: string; msgs: LoggedMsg[]; title?: string; titleFor?: string; schedule?: ChatSchedRef }
) {
	if (!CHAT_ID_RE.test(id)) throw new Error('chatId 가 uuid 가 아니다')
	const name = `${id}.json`
	let createdAt = new Date().toISOString()
	let named: { title: string; titleFor: string } | null = null
	let schedule: ChatSchedRef | undefined
	try {
		const prev = await getBlob('llm-chats', name)
		const p = prev ? JSON.parse(prev.toString('utf8')) : null
		if (typeof p?.createdAt === 'string') createdAt = p.createdAt
		// [WHY 2026-12-17] 화면은 턴마다 msgs 를 통째로 보낸다(제목은 모른다) ⇒ 서버가 지은 제목을 여기서 잇는다. 첫 질문을 고쳤으면 버린다.
		if (typeof p?.title === 'string' && p.title && p.titleFor === titleKey(rec.msgs)) named = { title: p.title, titleFor: p.titleFor }
		if (p?.schedule && typeof p.schedule.id === 'string') schedule = { id: p.schedule.id, title: String(p.schedule.title ?? '') }
	} catch {
		/* 깨진 옛 판 — 새로 쓴다 */
	}
	const body = JSON.stringify({ id, createdAt, updatedAt: new Date().toISOString(), ...(named ?? {}), ...(schedule ? { schedule } : {}), ...rec }, null, 1)
	await putBlob('llm-chats', name, body, 'application/json')
	return { path: `llm-chats/${name}`, titled: named !== null || !!rec.title }
}

/** 지은 제목을 붙인다 — 다시 읽어서 첫 질문이 아직 `key` 일 때만(그 사이 «고치기»로 바뀌었으면 버린다). updatedAt 은 건드리지 않는다(목록 순서). */
export async function setChatTitle(id: string, key: string, title: string): Promise<boolean> {
	if (!CHAT_ID_RE.test(id) || !title) return false
	const name = `${id}.json`
	const b = await getBlob('llm-chats', name)
	if (!b) return false
	const rec = JSON.parse(b.toString('utf8'))
	if (titleKey(Array.isArray(rec.msgs) ? rec.msgs : []) !== key) return false
	await putBlob('llm-chats', name, JSON.stringify({ ...rec, title, titleFor: key }, null, 1), 'application/json')
	return true
}

export type ChatSummary = { id: string; title: string; model: string; turns: number; createdAt: string; updatedAt: string; schedule?: ChatSchedRef }

/** 기록 하나를 사이드바 요약으로 — 제목 = 지은 제목(`title` · 첫 질문이 그대로일 때) · 없으면 첫 user 메시지 80자(공백 접힘). listChats · 대화 검색(#lib/server/llm-chat-search)이 같이 쓴다(순수 함수). */
export function chatSummary(id: string, rec: Record<string, unknown>): ChatSummary {
	const msgs: LoggedMsg[] = Array.isArray(rec.msgs) ? (rec.msgs as LoggedMsg[]) : []
	const u = msgs.find((m) => m.role === 'user')
	const first = u ? u.content || (u.images?.length ? `(이미지 ${u.images.length}장)` : '') : '(빈 대화)'
	const named = typeof rec.title === 'string' && rec.title && rec.titleFor === titleKey(msgs) ? rec.title : ''
	return {
		id,
		title: named || first.replace(/\s+/g, ' ').slice(0, 80),
		model: String(rec.model ?? ''),
		turns: msgs.filter((m) => m.role === 'user').length,
		createdAt: String(rec.createdAt ?? ''),
		updatedAt: String(rec.updatedAt ?? ''),
		...(rec.schedule && typeof (rec.schedule as ChatSchedRef).id === 'string' ? { schedule: rec.schedule as ChatSchedRef } : {})
	}
}

/** 세션 사이드바 — 최근 수정 순. 깨진 파일은 건너뛴다(목록 하나 때문에 화면 전체를 죽이지 않는다; 읽기는 loadChat 이 따로 실패를 밝힌다). */
export async function listChats(): Promise<ChatSummary[]> {
	const names = (await listBlobs('llm-chats')).map((e) => e.name).filter((n) => n.endsWith('.json') && CHAT_ID_RE.test(n.slice(0, -5)))
	const got = await mapLimit(names, 16, async (n): Promise<ChatSummary[]> => {
		try {
			const b = await getBlob('llm-chats', n)
			if (!b) return []
			return [chatSummary(n.slice(0, -5), JSON.parse(b.toString('utf8')))]
		} catch {
			return [] /* 깨진 파일 — 목록에서만 뺀다 */
		}
	})
	return got.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** 없으면 ENOENT 코드를 단 오류 — 호출자(`/api/llm/chats`)가 404 로 바꾼다. */
export async function loadChat(id: string) {
	if (!CHAT_ID_RE.test(id)) throw new Error('chatId 가 uuid 가 아니다')
	const b = await getBlob('llm-chats', `${id}.json`)
	if (!b) throw Object.assign(new Error('그 대화가 없다'), { code: 'ENOENT' })
	return JSON.parse(b.toString('utf8'))
}

export async function deleteChat(id: string) {
	if (!CHAT_ID_RE.test(id)) throw new Error('chatId 가 uuid 가 아니다')
	if (!(await deleteBlob('llm-chats', `${id}.json`))) throw Object.assign(new Error('그 대화가 없다'), { code: 'ENOENT' })
}
