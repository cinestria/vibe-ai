import { getBlob, listBlobs, mapLimit } from './blob-store'
import { CHAT_ID_RE, chatSummary, type ChatSummary, type LoggedMsg } from './llm-chat-log'

/**
 * 대화 검색 — `/api/llm/chats` 의 q 파라미터(사용자: Chat 다듬기 4/4).
 *
 * [WHY] 세션 사이드바 목록은 그대로 두고, 검색 칸에 쓴 글자가 제목이나 본문(user·assistant 글)에 들어간 대화만 남긴다.
 *   본문 검색은 서버가 디스크의 대화 json 을 훑는다(읽기만) — 대소문자 무시 · 빈 칸은 호출자(`/api/llm/chats`)가 전체 목록으로 보낸다.
 *   너무 많이 읽지 않게: 대화 수 SCAN_MAX · 대화당 SCAN_CHARS 글자 · 미리보기 HITS_MAX 개·PREVIEW_MAX 글자.
 *   미리보기 = 일치한 곳 앞뒤 한 줄(previewAround) — 판정은 전부 순수 함수(시험: llm-chat-search.test.ts).
 */

/** 훑을 대화 수 상한 — 그 밖의 파일은 읽지 않는다(목록 순서대로). */
export const SCAN_MAX = 300
/** 대화 하나에서 훑을 글자 수 상한 — 긴 대화는 앞 SCAN_CHARS 글자만 검색한다. */
export const SCAN_CHARS = 400_000
/** 대화 하나에 실을 미리보기 수 상한. */
export const HITS_MAX = 2
/** 미리보기 글자 수 상한 — 넘으면 자르고 «…»를 붙인다. */
export const PREVIEW_MAX = 160
/** 검색어 길이 상한 — 그 이상은 자른다. */
export const QUERY_MAX = 100

/** 검색어 다듬기 — 자르기 · 대소문자 무시(소문자) · QUERY_MAX 글자. 빈 값이면 검색이 아니다. */
export function normalizeQuery(q: string): string {
	return q.trim().toLowerCase().slice(0, QUERY_MAX)
}

/** 일치한 곳 앞뒤 한 줄 — 검색 결과 미리보기. 줄마다 자르고 빈 줄은 빼고, PREVIEW_MAX 글자를 넘으면 자르고 «…»를 붙인다. */
export function previewAround(text: string, at: number): string {
	const from = Math.max(0, at)
	if (from >= text.length) return ''
	// 일치한 곳이란 줄 — 그 앞줄·뒷줄로 창을 한 줄씩 넓힌다.
	const ls = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1
	let le = text.indexOf('\n', from)
	if (le < 0) le = text.length
	const prev = ls <= 1 ? 0 : text.lastIndexOf('\n', ls - 2) + 1
	let next = text.indexOf('\n', le + 1)
	if (next < 0) next = text.length
	const lines = text
		.slice(prev, next)
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean)
	const joined = lines.join('\n')
	return joined.length > PREVIEW_MAX ? joined.slice(0, PREVIEW_MAX) + '…' : joined
}

/** 이 대화에 q 가 걸리나 — 제목 또는 user·assistant 본문에 있으면 true · hits = 본문 일치 곳의 앞뒤 한 줄 미리보기(빈 값 = 제목만 일치). */
export function chatMatch(title: string, msgs: readonly LoggedMsg[], q: string): { matched: boolean; hits: string[] } {
	if (!q) return { matched: false, hits: [] }
	const titleHit = title.toLowerCase().includes(q)
	const hits: string[] = []
	for (const m of msgs) {
		if (hits.length >= HITS_MAX) break
		const content = typeof m.content === 'string' ? m.content : ''
		if (!content) continue
		const low = content.toLowerCase()
		let from = 0
		while (hits.length < HITS_MAX) {
			const at = low.indexOf(q, from)
			if (at < 0) break
			const p = previewAround(content, at)
			if (p && !hits.includes(p)) hits.push(p)
			from = at + q.length
		}
	}
	return { matched: titleHit || hits.length > 0, hits }
}

export type ChatHit = ChatSummary & { hits?: string[] }

/** 검색 — 제목·본문에 q 가 들어간 대화만 골라 최근 수정 순으로(listChats 와 같은 순서) · hits 는 일치 곳 미리보기. */
export async function searchChats(raw: string): Promise<ChatHit[]> {
	const q = normalizeQuery(raw)
	const names = (await listBlobs('llm-chats')).map((e) => e.name).filter((n) => n.endsWith('.json') && CHAT_ID_RE.test(n.slice(0, -5)))
	const got = await mapLimit(names.slice(0, SCAN_MAX), 16, async (n): Promise<ChatHit[]> => {
		try {
			const b = await getBlob('llm-chats', n)
			if (!b) return []
			const rec = JSON.parse(b.toString('utf8'))
			const msgs: LoggedMsg[] = Array.isArray(rec.msgs) ? rec.msgs : []
			// 대화당 읽기 상한 — 너무 긴 대화는 앞 SCAN_CHARS 글자만 훑는다(뒤는 검색에서 빠질 수 있다).
			let budget = SCAN_CHARS
			const scanned: LoggedMsg[] = []
			for (const m of msgs) {
				if (budget <= 0) break
				const content = typeof m.content === 'string' ? m.content : ''
				scanned.push(content.length <= budget ? m : { ...m, content: content.slice(0, budget) })
				budget -= content.length
			}
			const sum = chatSummary(n.slice(0, -5), rec)
			const { matched, hits } = chatMatch(sum.title, scanned, q)
			if (!matched) return []
			return [{ ...sum, ...(hits.length ? { hits } : {}) }]
		} catch {
			return [] /* 깨진 파일 — 검색에서도 빼는다 */
		}
	})
	return got.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}