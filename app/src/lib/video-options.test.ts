import { describe, expect, it } from 'vitest';
import { parseVideoParams } from './video-options';

const ok = { prompt: ' a cat ', aspect: '16:9', quality: '480p', seconds: 5, steps: 20 };

describe('parseVideoParams', () => {
	it('기본값을 채우고 프롬프트를 다듬는다', () => {
		expect(parseVideoParams(ok)).toEqual({ prompt: 'a cat', aspect: '16:9', quality: '480p', seconds: 5, steps: 20, turbo: false, lora: null, lora_strength: 0.8, seed: null });
	});
	it('틀린 값은 사유 문자열', () => {
		expect(parseVideoParams({ ...ok, prompt: '  ' })).toBe('프롬프트가 비었다');
		expect(parseVideoParams({ ...ok, aspect: '2:1' })).toMatch(/비율/);
		expect(parseVideoParams({ ...ok, quality: '4k' })).toMatch(/화질/);
		expect(parseVideoParams({ ...ok, seconds: 30 })).toMatch(/길이/);
		expect(parseVideoParams({ ...ok, steps: 2 })).toMatch(/단계/);
		expect(parseVideoParams({ ...ok, seed: -1 })).toMatch(/시드/);
	});
	it('LoRA 이름은 경로를 받지 않는다', () => {
		expect(parseVideoParams({ ...ok, lora: '../x.safetensors' })).toMatch(/LoRA/);
		expect(parseVideoParams({ ...ok, lora: 'a.pt' })).toMatch(/LoRA/);
		const p = parseVideoParams({ ...ok, lora: 'my-lora_v3.safetensors', lora_strength: 1.2, turbo: true, seed: '42' });
		expect(p).toMatchObject({ lora: 'my-lora_v3.safetensors', lora_strength: 1.2, turbo: true, seed: 42 });
	});
});
