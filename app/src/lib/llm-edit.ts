/**
 * user 메시지 «고치기» 판정 — Chat 의 질문을 고쳐 다시 보낼 때(사용자: Chat 다듬기 3/4).
 *
 * [WHY 2026-12-12] 고친 질문 보내기 = 그 메시지 뒤의 대화를 모두 자르고 보내기와 같은 길(페이지의 ask())로 다시 요청한다.
 *   «언제 버튼이 뜨나 · 빈 글은 못 보내나 · 어떻게 자르나» 판정만 순수 함수로 떼어 둔다(시험: llm-edit.test.ts).
 *   그림 첨부는 그대로 둔다(사용자) — 자를 때 images 는 건드리지 않는다.
 *   디스크 기록도 ask() 가 끝난 뒤 다음 logChat 이 잘린 모양으로 저장한다(/api/llm/chats 는 msgs 전체를 통째로 받는다).
 */

export type EditMsg = { role: string; content: string; images?: string[] };

/** «고치기» 버튼이 뜨는 자리 — user 메시지고 일하는 중(busy)이 아닐 때. */
export function canEditQuestion(msgs: readonly EditMsg[], i: number, busy: boolean): boolean {
	return !busy && msgs[i]?.role === 'user';
}

/** 고친 글을 보내고 다시 요청할 수 있나 — 보내기와 같은 guard: 빈 글인데 그림 첨부도 없으면 못 보낸다. */
export function canResendEdit(text: string, images: string[] | undefined): boolean {
	return !!text.trim() || !!(images && images.length);
}

/** i 번째 user 글을 text 로 고치고 뒤를 모두 자른 대화 — i 가 user 가 아니면 방어(원본 그대로). */
export function withEditedQuestion<T extends EditMsg>(msgs: readonly T[], i: number, text: string): T[] {
	if (msgs[i]?.role !== 'user') return [...msgs];
	const cut = msgs.slice(0, i + 1);
	cut[i] = { ...cut[i], content: text };
	return cut;
}