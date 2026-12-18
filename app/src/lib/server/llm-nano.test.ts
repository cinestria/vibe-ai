// [WHY 2026-12-18] 미스트랄 5 나노(gpu2 Basalt) — 호스트 판정 · 생각 단계 · 샘플링 · 제목 인자. 서버도 화면(llm-hosts hostAllowed)과 같은 규칙으로 거절한다.
import { describe, expect, it, vi } from 'vitest';
vi.mock('$app/env', () => ({ dev: true }));
vi.mock('$app/env/private', () => ({}));
vi.mock('./host-budget', () => ({ loadHostBudget: async () => [], hostBudget: async () => null }));
import { NANO_MODEL, isNanoModel, nanoHostError } from './llm-backend';
import { NANO_EFFORT, modelParams } from './llm-chat-run';
import { titleParams } from './llm-chat-title';

describe('nanoHostError', () => {
	it('머신 설정에 없으면 거절', () => {
		expect(nanoHostError('auto', [])).toMatch(/hosts\.<호스트>\.nano/);
	});
	it('자동 · 나노가 깔린 상자만 받는다', () => {
		expect(nanoHostError('auto', ['gpu2'])).toBeNull();
		expect(nanoHostError('gpu2', ['gpu2'])).toBeNull();
		expect(nanoHostError('gpu1', ['gpu2'])).toMatch(/에서만 돈다/);
		expect(nanoHostError('mac', ['gpu2'])).toMatch(/에서만 돈다/);
		// [WHY 2026-12-19] 사용자 «스피키에도 나노 설치해줘» — 두 상자 다 깔려 있으면 어느 쪽이든
		expect(nanoHostError('gpu1', ['gpu1', 'gpu2'])).toBeNull();
		expect(nanoHostError('mac', ['gpu1', 'gpu2'])).toMatch(/에서만 돈다/);
	});
});

describe('모델별 요청 인자', () => {
	it('나노 이름', () => {
		expect(NANO_MODEL).toBe('mistral-5-nano');
		expect(isNanoModel('mistral-5-nano')).toBe(true);
		expect(isNanoModel('qwen4-35b-a3b')).toBe(false);
	});
	it('나노는 생각을 끌 수 없고 medium 이 없다 — 끔 · low · medium → low, high → high', () => {
		expect(['false', 'none', 'low', 'medium', 'high'].map((t) => NANO_EFFORT[t])).toEqual(['low', 'low', 'low', 'low', 'high']);
	});
	it('나노 = 권장 샘플링 · Qwen4 = reasoning_effort 만', () => {
		expect(modelParams('mistral-5-nano', 'none')).toEqual({ reasoning_effort: 'low', temperature: 1, top_p: 1, min_p: 0.005, stream_options: { include_usage: true } });
		expect(modelParams('mistral-5-nano', 'weird')).toMatchObject({ reasoning_effort: 'high' });
		expect(modelParams('qwen4-35b-a3b', 'none')).toEqual({ reasoning_effort: 'none' });
		expect(modelParams('qwen4-35b-a3b', 'high')).toEqual({ reasoning_effort: 'high' });
	});
	it('제목 — 나노는 생각 몫까지 토큰을 더 준다', () => {
		expect(titleParams('qwen4-35b-a3b')).toEqual({ reasoning_effort: 'none', max_tokens: 60, temperature: 0.3 });
		expect(titleParams('mistral-5-nano')).toMatchObject({ reasoning_effort: 'low', max_tokens: 600 });
	});
});
