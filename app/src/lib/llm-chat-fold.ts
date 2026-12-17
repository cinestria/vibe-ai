/**
 * Chat 사건(NDJSON — `#lib/server/llm-chat-run`)을 답 메시지 하나로 모은다 — 화면이 `ask()` 에서 하는 일과 같은 모양.
 *
 * [WHY 2026-12-17] 사용자 «Chat 탭에도 만들어줘»(예약 작업) — 예약은 브라우저 없이 서버가 대화를 만든다 ⇒ 화면이 하던 «사건 → 메시지»를
 *   서버에서도 해야 대화 파일이 화면에서 만든 것과 똑같이 열린다(생각 · 도구 줄 · 그린 그림 · 화면 썸네일 · 속도).
 */

export type FoldTool = { id: string; name: string; args: unknown; ok?: boolean; summary?: string; shots?: { ref: string; label: string }[]; proposal?: unknown };
export type FoldMsg = {
	role: 'assistant';
	content: string;
	thinking?: string;
	tools?: FoldTool[];
	gen?: Record<string, unknown>[];
	error?: string;
	stat?: { tokens: number; tps: number; totalSec: number; loadSec: number };
};

/** 사건 하나를 답에 접는다 — sec = 시작부터 지난 초(stat 의 totalSec). error 사건은 던진다(화면과 같이 · 호출자가 error 칸으로). */
export function foldChatEvent(m: FoldMsg, ev: Record<string, unknown>, sec: number): void {
	switch (ev.t) {
		case 'error':
			throw new Error(String(ev.v ?? '알 수 없는 오류'));
		case 'think':
			m.thinking = (m.thinking ?? '') + String(ev.v ?? '');
			return;
		case 'text':
			m.content += String(ev.v ?? '');
			return;
		case 'tool':
			// 도구 앞에 낸 말과 뒤의 답이 한 문단으로 붙지 않게(화면과 같다)
			if (m.content && !m.content.endsWith('\n')) m.content += '\n\n';
			(m.tools ??= []).push({ id: String(ev.id), name: String(ev.name), args: ev.args });
			return;
		case 'image':
			if (ev.image && typeof ev.image === 'object') (m.gen ??= []).push(ev.image as Record<string, unknown>);
			return;
		case 'tool_done': {
			const tc = m.tools?.find((x) => x.id === ev.id);
			if (!tc) return;
			tc.ok = ev.ok === true;
			tc.summary = typeof ev.summary === 'string' ? ev.summary : '';
			if (Array.isArray(ev.shots) && ev.shots.length) tc.shots = ev.shots as FoldTool['shots'];
			if (ev.proposal) tc.proposal = ev.proposal;
			return;
		}
		case 'stat':
			m.stat = { tokens: Number(ev.tokens) || 0, tps: Number(ev.tps) || 0, totalSec: sec, loadSec: 0 };
			return;
	}
}

/**
 * [WHY 2026-12-17] Chat 사이드바 «대화» 목록 — 예약이 만든 대화는 사람이 이어서 물은 뒤에만 보인다(Code 탭 `inWorkTab` 과 같은 결정 ·
 *   사용자 «예약 작업에서 추가로 대화한 작업만»). 이어서 물었나 = 질문이 둘 이상. 검색 결과에는 다 보인다(찾으면 나와야 한다).
 */
export function inChatList(c: { schedule?: unknown; turns: number }): boolean {
	return !c.schedule || c.turns > 1;
}
