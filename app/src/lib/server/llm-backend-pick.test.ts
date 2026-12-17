// [WHY 2026-12-09] LLM 호스트 배분(`pickLlm`) — 꺼진 호스트는 잡 대기열 예산 여유가 LOAD_NEED_GB 이상일 때만 올린다(잡 OOM 방지).
import { describe, expect, it, vi } from 'vitest';
vi.mock('$app/env', () => ({ dev: true }));
vi.mock('$app/env/private', () => ({}));
vi.mock('./host-budget', () => ({ loadHostBudget: async () => [], hostBudget: async () => null }));
import { LLM_HOST_CHOICES, LLM_KEYS, LOAD_NEED_GB, isMacLlm, pickLlm } from './llm-backend';

const st = (key: 'llm' | 'llmGpu2', o: Partial<{ reachable: boolean; loaded: boolean; loading: boolean; running: number; queued: number; pending: number }> = {}) => ({
	key,
	host: key === 'llm' ? 'gpu1' : 'gpu2',
	reachable: true,
	loaded: false,
	loading: false,
	running: 0,
	queued: 0,
	pending: 0,
	...o
});
const free = (gpu1: number, gpu2: number) => new Map([['gpu1', gpu1], ['gpu2', gpu2]]);

describe('pickLlm', () => {
	it('① 올라가 있고 노는 호스트가 먼저 — 예산을 안 본다', () => {
		expect(pickLlm([st('llm'), st('llmGpu2', { loaded: true })], null)).toEqual({ key: 'llmGpu2' });
	});
	it('② 올라간 호스트가 바쁘면 여유 있는 꺼진 호스트를 올린다', () => {
		expect(pickLlm([st('llm', { loaded: true, running: 1 }), st('llmGpu2')], free(0, 60))).toEqual({ key: 'llmGpu2' });
	});
	it('③ 바쁜데 꺼진 쪽 여유가 모자라면 덜 바쁜 올라간 호스트', () => {
		expect(pickLlm([st('llm', { loaded: true, running: 2 }), st('llmGpu2')], free(0, LOAD_NEED_GB - 1))).toEqual({ key: 'llm' });
	});
	it('④ 둘 다 꺼져 있으면 여유가 큰 쪽', () => {
		expect(pickLlm([st('llm'), st('llmGpu2')], free(70, 55))).toEqual({ key: 'llm' });
		expect(pickLlm([st('llm'), st('llmGpu2')], free(51, 90))).toEqual({ key: 'llmGpu2' });
	});
	it('둘 다 꺼져 있고 여유가 모자라면 사유를 담아 실패', () => {
		const r = pickLlm([st('llm'), st('llmGpu2')], free(10, 49));
		expect('error' in r && r.error).toMatch(/올릴 자리가 없다.*gpu1 여유 10\.0GB.*gpu2 여유 49\.0GB/);
	});
	it('예산을 못 읽으면 꺼진 호스트를 올리지 않는다', () => {
		const r = pickLlm([st('llm'), st('llmGpu2')], null, 'db down');
		expect('error' in r && r.error).toMatch(/잡 대기열 예산을 못 읽었다\(db down\)/);
	});
	it('방금 보낸 요청(pending)도 부하로 친다', () => {
		const r = pickLlm([st('llm', { loaded: true, pending: 1 }), st('llmGpu2', { loaded: true })], null);
		expect(r).toEqual({ key: 'llmGpu2' });
	});
	it('방금 보낸 꺼진 호스트는 올리는 중으로 친다 — 다음 요청은 다른 호스트', () => {
		expect(pickLlm([st('llm', { pending: 1 }), st('llmGpu2')], free(114, 53))).toEqual({ key: 'llmGpu2' });
	});
	it('닿지 않는 호스트는 후보가 아니다', () => {
		expect(pickLlm([st('llm', { reachable: false }), st('llmGpu2')], free(100, 60))).toEqual({ key: 'llmGpu2' });
	});
	it('⓪ 지난 턴의 호스트가 올라가 있으면 바빠도 그곳 — 다른 호스트가 놀고 있어도(접두 캐시)', () => {
		expect(pickLlm([st('llm', { loaded: true }), st('llmGpu2', { loaded: true, running: 3 })], null, '', 'llmGpu2')).toEqual({ key: 'llmGpu2' });
	});
	it('⓪ 지난 호스트가 내려갔으면 놓는다 — 캐시도 이미 없다', () => {
		expect(pickLlm([st('llm', { loaded: true }), st('llmGpu2')], free(0, 100), '', 'llmGpu2')).toEqual({ key: 'llm' });
	});
	it('⓪ 지난 호스트 대기열이 찼으면(queued>0) 놓는다', () => {
		expect(pickLlm([st('llm', { loaded: true }), st('llmGpu2', { loaded: true, running: 64, queued: 2 })], null, '', 'llmGpu2')).toEqual({ key: 'llm' });
	});
	it('⓪ 지난 호스트가 닿지 않으면 놓는다', () => {
		expect(pickLlm([st('llm', { loaded: true }), st('llmGpu2', { reachable: false, loaded: true })], null, '', 'llmGpu2')).toEqual({ key: 'llm' });
	});
});

// [WHY 2026-12-10] 맥 예비(hosts/mac-llm · 사용자가 «예비호스트로 연결은 해놔») — 자동 배분은 절대 고르지 않는다(메모리 34.7/36GB 예비).
describe('mac 예비 분기 — auto 는 맥을 고르지 않는다', () => {
	it('배분 후보(LLM_KEYS) = gpu1 · gpu2 뿐 — pickLlm 이 맥을 볼 길 자체가 없다', () => {
		expect(LLM_KEYS).toEqual(['llm', 'llmGpu2']);
	});
	it('LLM_HOST_CHOICES 에는 맥이 있다 — 사람이 고르는 선택지', () => {
		expect(LLM_HOST_CHOICES).toEqual(['auto', 'gpu1', 'gpu2', 'mac']);
	});
	it('isMacLlm — «mac» 만 예비 분기(배분·held/sticky 없음) · auto/gpu1/gpu2 는 Basalt 배분으로', () => {
		expect(isMacLlm('mac')).toBe(true);
		expect(isMacLlm('auto')).toBe(false);
		expect(isMacLlm('gpu1')).toBe(false);
		expect(isMacLlm('gpu2')).toBe(false);
	});
});
