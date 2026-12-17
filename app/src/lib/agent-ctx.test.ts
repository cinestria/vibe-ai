import { describe, expect, it } from 'vitest';
import { DEFAULT_CTX_LIMIT, ctxPct, ctxTone, fmtK, resolveCtxLimit } from './agent-ctx';

const MODELS = [
	{ name: 'qwen4-35b-a3b', ctx: 131072, vision: true },
	{ name: 'small-model', ctx: 32768, vision: false },
	{ name: 'no-ctx', ctx: null, vision: false }
];

describe('resolveCtxLimit — 한도 = 모델 셀렉트가 읽는 출처', () => {
	it('이름을 찾으면 그 모델의 ctx', () => {
		expect(resolveCtxLimit(MODELS, ['small-model', 'qwen4-35b-a3b'])).toBe(32768);
		expect(resolveCtxLimit(MODELS, ['qwen4-35b-a3b'])).toBe(131072);
	});
	it('못 찾으면 다음 이름, 그것도 없으면 131072', () => {
		expect(resolveCtxLimit(MODELS, ['unknown', 'small-model'])).toBe(32768);
		expect(resolveCtxLimit(MODELS, ['unknown', 'no-ctx'])).toBe(DEFAULT_CTX_LIMIT);
		expect(resolveCtxLimit(MODELS, [null, undefined, ''])).toBe(DEFAULT_CTX_LIMIT);
		expect(resolveCtxLimit([], ['qwen4-35b-a3b'])).toBe(DEFAULT_CTX_LIMIT);
	});
	it('[WHY 2026-12-10] host mac = 64K — 모델 이름과 무관(맥 예비 실행의 init 사건은 Basalt 와 같은 이름)', () => {
		expect(resolveCtxLimit(MODELS, ['qwen4-35b-a3b'], 'mac')).toBe(65536);
		expect(resolveCtxLimit(MODELS, ['unknown'], 'mac')).toBe(65536);
		expect(resolveCtxLimit([], [], 'mac')).toBe(65536);
	});
	it('다른 호스트·호스트 없음 = 예전대로(모델 목록 → 저장된 모델 → 128K)', () => {
		expect(resolveCtxLimit(MODELS, ['qwen4-35b-a3b'], 'gpu1')).toBe(131072);
		expect(resolveCtxLimit(MODELS, ['qwen4-35b-a3b'], null)).toBe(131072);
		expect(resolveCtxLimit(MODELS, ['qwen4-35b-a3b'], undefined)).toBe(131072);
	});
});

describe('ctxPct — 쓴 %', () => {
	it('값 없음(usage 아직)·이상한 한도 → null', () => {
		expect(ctxPct(undefined, 131072)).toBeNull();
		expect(ctxPct(null, 131072)).toBeNull();
		expect(ctxPct(NaN, 131072)).toBeNull();
		expect(ctxPct(-1, 131072)).toBeNull();
		expect(ctxPct(1000, 0)).toBeNull();
	});
	it('0 → 0%', () => {
		expect(ctxPct(0, 131072)).toBe(0);
	});
	it('42% · 한도 초과면 100 넘는 raw 값', () => {
		expect(ctxPct(42_000, 100_000)).toBe(42);
		expect(ctxPct(200_000, 131072)).toBeCloseTo(152.59, 1);
	});
});

describe('ctxTone — 80% 주황 · 95% 빨강', () => {
	it('경계: 80 이상 warn · 95 이상 bad · 그 외 ok', () => {
		expect(ctxTone(0)).toBe('ok');
		expect(ctxTone(42)).toBe('ok');
		expect(ctxTone(79.9)).toBe('ok');
		expect(ctxTone(80)).toBe('warn');
		expect(ctxTone(94.9)).toBe('warn');
		expect(ctxTone(95)).toBe('bad');
		expect(ctxTone(152.6)).toBe('bad');
	});
	it('값 없음 → ok(«—» 는 색을 타지 않는다)', () => {
		expect(ctxTone(null)).toBe('ok');
	});
});

describe('fmtK — «54k»', () => {
	it('1024 로 나눠 반올림', () => {
		expect(fmtK(55_050)).toBe('54k');
		expect(fmtK(131072)).toBe('128k');
		expect(fmtK(0)).toBe('0k');
	});
});
