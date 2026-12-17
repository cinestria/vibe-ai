// [WHY 2026-12-10] 사용자 «실행이 일하는 중에 보낸 이어서 지시가 거부돼서 화면에 안 보인다» — 거부 대신 RunMeta.queue 에 쌓고
//   턴이 끝난 지점에서 맨 앞부터 같은 실행으로 이어서 시작한다(기존 이어서 시작 경로 재사용). 넣기·꺼내기·취소는 순수 함수로 두는다.
import type { LlmHostChoice } from './llm-backend';
import type { PreResult } from '#lib/agent-schedule.ts';

/** 대기열 한 칸 — 시작할 때의 지시(그때 그 설정 그대로 나간다) + 넣은 시각. */
export type QueuedItem = {
	prompt: string;
	images?: string[];
	model?: string;
	think?: string;
	compact?: number;
	web?: boolean;
	korean?: boolean;
	host?: LlmHostChoice;
	/** [WHY 2026-12-17] 다시 돌린 명령의 출력 — 지시와 따로 보이고(사건 pre) 모델에게는 «데이터» 울타리로 붙는다(beginTurn) */
	pre?: PreResult;
	ts: number;
};

/** 대기열에 넣기 — 새 배열과 대기 번호(자리, 1부터)를 돌려준다(입력 불변). */
export function enqueueQueue(
	queue: readonly QueuedItem[],
	item: QueuedItem
): { queue: QueuedItem[]; n: number } {
	const next = [...queue, item];
	return { queue: next, n: next.length };
}

/** 맨 앞 꺼내기 — 빈 대기열이면 item 은 null(시작할 것이 없다). */
export function dequeueQueue(queue: readonly QueuedItem[]): {
	queue: QueuedItem[];
	item: QueuedItem | null;
} {
	if (!queue.length) return { queue: [], item: null };
	return { queue: queue.slice(1), item: queue[0] };
}

/** 번호(n, 1부터 자리)로 꺼내기 — 없으면 removed 는 null(남은 대기열은 그대로). */
export function unqueueQueue(
	queue: readonly QueuedItem[],
	n: number
): { queue: QueuedItem[]; removed: QueuedItem | null } {
	// [WHY 2026-12-10] n 은 1부터 정수 자리만 — 1.5 같은 소수를 trunc 하면 1번과 헷갈려 남의 것을 지운다.
	if (!Number.isInteger(n) || n < 1 || n > queue.length)
		return { queue: [...queue], removed: null };
	const i = n - 1;
	return { queue: queue.filter((_, k) => k !== i), removed: queue[i] };
}

/** 대기열 비우기(stop · discard 가 부른다) — had = 비어 있었는지(false 면 queue_cleared event 를 내지 않는다). */
export function clearQueue(queue: readonly QueuedItem[] | undefined): {
	queue: QueuedItem[];
	had: boolean;
} {
	return { queue: [], had: !!queue?.length };
}
