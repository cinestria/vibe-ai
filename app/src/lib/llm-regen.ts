/**
 * «다시 만들기» 판정 — Chat 의 마지막 assistant 답을 지우고 직전 user 메시지까지의 대화로 다시 요청한다(사용자: Chat 다듬기 2/4).
 *
 * [WHY 2026-12-12] 요청 자체는 보내기와 같은 길(페이지의 ask() — 지금 화면 설정을 요청 순간에 읽는다)이라
 *   여기엔 «언제 버튼이 뜨고 뭘 자르는가» 판정만 순수 함수로 떼어 둔다(시험: llm-regen.test.ts).
 *   디스크 기록도 ask() 가 끝난 뒤 다음 logChat 이 지운 답이 빠진 모양으로 저장한다(/api/llm/chats 는 msgs 전체를 통째로 받는다).
 */

export type MsgRole = { role: string };

/** 버튼이 뜨고 눌릴 조건 — 일하는 중(busy)이 아니고, 마지막 메시지가 assistant 답일 때. */
export function canRegenerate(msgs: readonly MsgRole[], busy: boolean): boolean {
	return !busy && msgs.at(-1)?.role === 'assistant';
}

/** 그 답을 지운 대화 — 마지막이 assistant 답이면 하나 자른다(직전 user 메시지까지 남는다), 아니면 그대로(방어). */
export function withoutLastReply<T extends MsgRole>(msgs: readonly T[]): T[] {
	return canRegenerate(msgs, false) ? msgs.slice(0, -1) : [...msgs];
}