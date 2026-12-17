import { describe, expect, it } from 'vitest';
import { speedText, summarizeMetrics } from './llm-speed';

describe('summarizeMetrics — Basalt /metrics → 헤더 속도', () => {
	it('생성 중이면 live.tok_s, 최근 평균은 출력 토큰 가중', () => {
		const s = summarizeMetrics({
			live: { state: 'generating', tok_s: 106.1, phase: 'writing a tool call: Edit', slots: { active: 1 } },
			requests: [
				{ output_tokens: 100, decode_tok_s: 100 },
				{ output_tokens: 300, decode_tok_s: 200 },
				{ output_tokens: 0, decode_tok_s: 0 }
			]
		});
		expect(s.state).toBe('generating');
		expect(s.tokS).toBe(106.1);
		expect(s.recentTokS).toBeCloseTo(175);
		expect(s.recentN).toBe(2);
		expect(s.active).toBe(1);
		expect(speedText(s)).toBe('⚡ 106 t/s');
	});
	it('쉬는 중이면 최근 평균만', () => {
		const s = summarizeMetrics({ live: { state: 'idle' }, requests: [{ output_tokens: 10, decode_tok_s: 1200 }] });
		expect(s.tokS).toBeNull();
		expect(speedText(s)).toBe('최근 1.2k t/s');
	});
	it('빈 응답·없음', () => {
		expect(speedText(summarizeMetrics({}))).toBe('속도 —');
		expect(speedText(null)).toBe('속도 —');
	});
});
