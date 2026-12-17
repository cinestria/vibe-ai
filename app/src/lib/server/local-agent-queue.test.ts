import { describe, expect, it } from 'vitest';
import {
	clearQueue,
	dequeueQueue,
	enqueueQueue,
	unqueueQueue,
	type QueuedItem
} from './local-agent-queue';

const item = (prompt: string): QueuedItem => ({ prompt, ts: 1 });

describe('enqueueQueue — 일하는 중 지시 쌓기', () => {
	it('빈 대기열 → 1번', () => {
		const { queue, n } = enqueueQueue([], item('a'));
		expect(n).toBe(1);
		expect(queue.map((x) => x.prompt)).toEqual(['a']);
	});
	it('뒤에 붙고 번호는 자리(1부터)', () => {
		const q = [item('a')];
		const { queue, n } = enqueueQueue(q, item('b'));
		expect(n).toBe(2);
		expect(queue.map((x) => x.prompt)).toEqual(['a', 'b']);
	});
	it('입력을 고치지 않는다', () => {
		const q = [item('a')];
		enqueueQueue(q, item('b'));
		expect(q.map((x) => x.prompt)).toEqual(['a']);
	});
});

describe('dequeueQueue — 턴이 끝난 뒤 맨 앞', () => {
	it('맨 앞을 꺼내고 나머지는 그대로', () => {
		const { queue, item: got } = dequeueQueue([item('a'), item('b')]);
		expect(got?.prompt).toBe('a');
		expect(queue.map((x) => x.prompt)).toEqual(['b']);
	});
	it('빈 대기열 → item null', () => {
		expect(dequeueQueue([])).toEqual({ queue: [], item: null });
	});
});

describe('unqueueQueue — 취소', () => {
	it('번호(1부터)로 제거', () => {
		const { queue, removed } = unqueueQueue([item('a'), item('b'), item('c')], 2);
		expect(removed?.prompt).toBe('b');
		expect(queue.map((x) => x.prompt)).toEqual(['a', 'c']);
	});
	it('없는 번호·이상한 번호 → removed null, 대기열 그대로', () => {
		const q = [item('a')];
		expect(unqueueQueue(q, 2).removed).toBeNull();
		expect(unqueueQueue(q, 0).removed).toBeNull();
		expect(unqueueQueue(q, -1).removed).toBeNull();
		expect(unqueueQueue(q, 1.5).removed).toBeNull();
		expect(unqueueQueue([], 1).removed).toBeNull();
		expect(q.map((x) => x.prompt)).toEqual(['a']);
	});
});

describe('clearQueue — stop · discard', () => {
	it('비운다 — had 로 queue_cleared 를 낼지 정한다', () => {
		expect(clearQueue([item('a'), item('b')])).toEqual({ queue: [], had: true });
		expect(clearQueue([]).had).toBe(false);
		expect(clearQueue(undefined).had).toBe(false);
	});
});
