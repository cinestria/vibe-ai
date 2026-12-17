import { describe, expect, it, vi } from 'vitest'

// llm-backend 은 SvelteKit 런타임($app/env)을 읽는다 — cleanup 만 시험하므로 막아 둔다.
vi.mock('./llm-backend', () => ({}))
import { cleanup } from './image-enhance'

describe('cleanup — 다듬은 프롬프트의 머리말·감싸기 걷기', () => {
	it('머리말·마크다운·감싼 따옴표를 뗀다', () => {
		expect(cleanup('**Prompt:** A red fox in snow')).toBe('A red fox in snow')
		expect(cleanup('```\nA red fox\n```')).toBe('A red fox')
		expect(cleanup('"A red fox in snow"')).toBe('A red fox in snow')
		expect(cleanup('<think>hmm</think>\nEnhanced prompt: A fox')).toBe('A fox')
	})
	it('안쪽 큰따옴표(그림 속 글자)는 그대로 둔다', () => {
		const s = 'A poster with the title "나는 천재다" in bold brush lettering, and the subtitle "2026" below'
		expect(cleanup(s)).toBe(s)
	})
})
