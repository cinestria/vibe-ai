import { describe, expect, it } from 'vitest';
import { canRegenerate, withoutLastReply } from './llm-regen';

const u = { role: 'user', content: '질문' };
const a = { role: 'assistant', content: '답' };

describe('canRegenerate', () => {
	it('마지막이 assistant 답이고 일하는 중이 아니면 true', () => {
		expect(canRegenerate([u, a], false)).toBe(true);
		expect(canRegenerate([u, a, u, { ...a, content: '다음 답' }], false)).toBe(true);
	});
	it('일하는 중(busy)이면 false — 버튼은 감춘다', () => {
		expect(canRegenerate([u, a], true)).toBe(false);
	});
	it('대화가 비었거나 마지막이 user 면 false', () => {
		expect(canRegenerate([], false)).toBe(false);
		expect(canRegenerate([u], false)).toBe(false);
		expect(canRegenerate([u, a, u], false)).toBe(false);
	});
});

describe('withoutLastReply', () => {
	it('마지막 assistant 답 하나를 자른다 — 직전 user 메시지까지 남는다', () => {
		expect(withoutLastReply([u, a])).toEqual([u]);
		expect(withoutLastReply([u, a, u, { ...a, content: '다음 답' }])).toEqual([u, a, u]);
	});
	it('마지막이 답이 아니면 그대로(방어) — 원본도 건드리지 않는다', () => {
		const src = [u, a, u];
		expect(withoutLastReply(src)).toEqual(src);
		expect(src).toHaveLength(3);
		expect(withoutLastReply([u])).toEqual([u]);
		expect(withoutLastReply([])).toEqual([]);
	});
});