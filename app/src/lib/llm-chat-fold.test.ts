import { describe, expect, it } from 'vitest';
import { foldChatEvent, inChatList, type FoldMsg } from './llm-chat-fold';

describe('foldChatEvent — 사건을 답 하나로(화면 ask() 와 같은 모양)', () => {
	it('생각 · 글 · 도구 · 그림 · 속도', () => {
		const m: FoldMsg = { role: 'assistant', content: '' };
		foldChatEvent(m, { t: 'think', v: '음' }, 0);
		foldChatEvent(m, { t: 'text', v: '찾아보겠다' }, 0);
		foldChatEvent(m, { t: 'tool', id: 'c1', name: 'web_search', args: { query: 'x' } }, 0);
		foldChatEvent(m, { t: 'tool_done', id: 'c1', ok: true, summary: '3건', shots: [{ ref: 'upload:a.png', label: '0:15' }] }, 0);
		foldChatEvent(m, { t: 'image', id: 'c2', image: { name: 'g.png', prompt: '고양이' } }, 0);
		foldChatEvent(m, { t: 'text', v: '답' }, 0);
		foldChatEvent(m, { t: 'stat', tokens: 10, tps: 5, rounds: 2 }, 7.5);
		expect(m).toEqual({
			role: 'assistant',
			thinking: '음',
			content: '찾아보겠다\n\n답',
			tools: [{ id: 'c1', name: 'web_search', args: { query: 'x' }, ok: true, summary: '3건', shots: [{ ref: 'upload:a.png', label: '0:15' }] }],
			gen: [{ name: 'g.png', prompt: '고양이' }],
			stat: { tokens: 10, tps: 5, totalSec: 7.5, loadSec: 0 }
		});
	});
	it('error 사건은 던진다', () => {
		expect(() => foldChatEvent({ role: 'assistant', content: '' }, { t: 'error', v: 'Basalt 503' }, 0)).toThrow('Basalt 503');
	});
});

describe('inChatList — 예약이 만든 대화는 이어서 물은 뒤에만', () => {
	it('보통 대화 · 예약 대화(한 턴) · 이어서 물은 예약 대화', () => {
		expect(inChatList({ turns: 1 })).toBe(true);
		expect(inChatList({ schedule: { id: 's' }, turns: 1 })).toBe(false);
		expect(inChatList({ schedule: { id: 's' }, turns: 2 })).toBe(true);
	});
});
