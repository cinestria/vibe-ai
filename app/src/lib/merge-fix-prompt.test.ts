import { describe, expect, it } from 'vitest';
import { FIX_TAIL, fixRequestPrompt, fixStepLabel } from './merge-fix-prompt';

describe('fixStepLabel — 출력에서 실패 단계', () => {
	it('마지막 ▶ 줄이 실패한 단계(처음 실패에서 멈추므로)', () => {
		expect(fixStepLabel(['▶ 스튜디오 타입·시험', 'error TS2345', '▶ 엔진 단위 시험', 'fail'])).toBe(
			'엔진 단위 시험'
		);
	});
	it('앞뒤 공백이 있는 ▶ 줄도 자른다', () => {
		expect(fixStepLabel(['  ▶ 셸 문법  ', 'bash: line 3'])).toBe('셸 문법');
	});
	it('▶ 줄이 없거나 라벨이 비면 null', () => {
		expect(fixStepLabel(['error TS2345', 'fail'])).toBeNull();
		expect(fixStepLabel(['▶', '▶ ', '▶   '])).toBeNull();
		expect(fixStepLabel([])).toBeNull();
	});
});

describe('fixRequestPrompt — 지시문 조립', () => {
	const base = { step: '엔진 단위 시험', cmd: 'cd apps/engine && cargo test -q --lib' };

	it('단계·명령·꼬리 문구가 그대로 들어간다', () => {
		const p = fixRequestPrompt({ ...base, lines: ['▶ 엔진 단위 시험', 'fail'] });
		expect(p).toContain('병합 전 검사가 실패했다');
		expect(p).toContain('실패 단계: 엔진 단위 시험');
		expect(p).toContain('명령: cd apps/engine && cargo test -q --lib');
		expect(p).toContain('출력 꼬리(마지막 60줄)');
		expect(p).toContain(
			'— 원인을 고치고 같은 검사를 워크트리에서 돌려 통과를 확인한 뒤 커밋하라. 검사 명령 자체가 잘못됐다고 판단되면 고치지 말고 그 이유를 보고하라.'
		);
	});
	it('100줄 중 마지막 60줄만 — 앞줄은 잘린다', () => {
		const lines = Array.from({ length: 100 }, (_, i) => `L${String(i).padStart(3, '0')}`);
		const p = fixRequestPrompt({ ...base, lines });
		expect(p).toContain('L040');
		expect(p).toContain('L099');
		expect(p).not.toContain('L039');
		expect(p).not.toContain('L000');
	});
	it('60줄 미만은 전부, tail 로 자르는 양을 바꾼다', () => {
		const p = fixRequestPrompt({ ...base, lines: ['a', 'b'], tail: 5 });
		expect(p).toContain('마지막 5줄');
		expect(p).toContain('a\nb');
	});
	it('출력에 백틱이 들어 있어도 펜스가 깨지지 않는다(연속보다 길게)', () => {
		const p = fixRequestPrompt({ ...base, lines: ['panic', '```', 'back ` tick'] });
		expect(p).toContain('````'); // 가장 긴 연속(3)보다 긴 4개 펜스
		expect(p).toContain('```');
		expect(p).toContain('back ` tick');
	});
	it('백틱이 3개 미만이면 펜스는 기본 3개', () => {
		const p = fixRequestPrompt({ ...base, lines: ['a ` b'] });
		expect(p).toContain('```\na ` b\n```');
	});
	it('단계·명령을 못 구하면 «?»', () => {
		const p = fixRequestPrompt({ step: null, cmd: '', lines: ['fail'] });
		expect(p).toContain('실패 단계: ?');
		expect(p).toContain('명령: ?');
	});
	it('빈 출력도 조립된다', () => {
		const p = fixRequestPrompt({ ...base, lines: [] });
		expect(p).toContain('```\n\n```');
		expect(FIX_TAIL).toBe(60);
	});
});
