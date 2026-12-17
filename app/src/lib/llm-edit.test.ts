import { describe, expect, it } from 'vitest';
import { canEditQuestion, canResendEdit, withEditedQuestion } from './llm-edit';

type M = { role: string; content: string; images?: string[] };
const u1: M = { role: 'user', content: '질문1' };
const a1: M = { role: 'assistant', content: '답1' };
const u2: M = { role: 'user', content: '질문2', images: ['upload:img1.png'] };

describe('canEditQuestion', () => {
	it('user 자리이고 일하는 중이 아니면 true', () => {
		expect(canEditQuestion([u1, a1], 0, false)).toBe(true);
		expect(canEditQuestion([u1, a1, u2], 2, false)).toBe(true);
	});
	it('일하는 중(busy)이면 false — 버튼은 감춘다', () => {
		expect(canEditQuestion([u1, a1], 0, true)).toBe(false);
	});
	it('assistant 자리·범위 밖·빈 대화는 false', () => {
		expect(canEditQuestion([u1, a1], 1, false)).toBe(false);
		expect(canEditQuestion([u1], 5, false)).toBe(false);
		expect(canEditQuestion([], 0, false)).toBe(false);
	});
});

describe('canResendEdit', () => {
	it('글이 있으면 보낸다', () => {
		expect(canResendEdit('고친 질문', undefined)).toBe(true);
	});
	it('빈 글·공백뿐 — 그림 첨부가 없으면 못 보낸다', () => {
		expect(canResendEdit('', undefined)).toBe(false);
		expect(canResendEdit('   ', [])).toBe(false);
	});
	it('글이 없어도 그림 첨부가 있으면 보낸다(보내기 guard 와 같게)', () => {
		expect(canResendEdit('', ['upload:img1.png'])).toBe(true);
	});
});

describe('withEditedQuestion', () => {
	it('i 번째 user 글을 고치고 뒤를 모두 자른다', () => {
		expect(withEditedQuestion([u1, a1, u2, { ...a1, content: '답2' }], 0, '고친 질문1')).toEqual([{ role: 'user', content: '고친 질문1' }]);
	});
	it('그 메시지에 붙은 그림 첨부는 그대로 둔다', () => {
		const out = withEditedQuestion([u1, a1, u2], 2, '고친 질문2');
		expect(out).toHaveLength(3);
		expect(out[2]).toEqual({ ...u2, content: '고친 질문2' });
		expect(out[2]?.images).toEqual(['upload:img1.png']);
	});
	it('마지막이 user 였으면 자를 것이 없다 — 글만 고친다', () => {
		expect(withEditedQuestion([u1, a1, u2], 2, '고친')).toEqual([u1, a1, { ...u2, content: '고친' }]);
	});
	it('i 가 user 가 아니면 방어 — 원본 그대로, 원본도 건드리지 않는다', () => {
		const src = [u1, a1];
		expect(withEditedQuestion(src, 1, 'x')).toEqual(src);
		expect(src).toHaveLength(2);
		expect(src[0]).toEqual(u1);
	});
	it('원본 배열·원본 메시지 객체를 수정하지 않는다', () => {
		const src = [u1, a1];
		withEditedQuestion(src, 0, '고친');
		expect(src[0]).toEqual(u1);
		expect(src).toHaveLength(2);
	});
});