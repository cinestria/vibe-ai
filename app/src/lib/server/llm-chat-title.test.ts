import { describe, expect, it, vi } from 'vitest'

// [WHY 2026-12-17] llm-backend 은 SvelteKit 런타임($app/env)을 읽는다 — 순수 함수(cleanTitle · titleSource)만 시험하므로 막아 둔다.
vi.mock('./llm-backend', () => ({}))
import { cleanTitle, titleSource } from './llm-chat-title'

describe('cleanTitle — 모델이 낸 제목 다듬기', () => {
	it('머리말 · 따옴표 · 마침표 · 마크다운을 뗀다', () => {
		expect(cleanTitle('제목: "FRAX 급등 원인 분석".')).toBe('FRAX 급등 원인 분석')
		expect(cleanTitle('**Title:** 금리 전망 요약')).toBe('금리 전망 요약')
		expect(cleanTitle('## 「유튜브 영상 요약」')).toBe('유튜브 영상 요약')
	})
	it('생각 태그는 버리고 첫 줄만', () => {
		expect(cleanTitle('<think>음…</think>\n\nFRAX 급등 원인\n설명 줄')).toBe('FRAX 급등 원인')
	})
	it('40자로 자르고, 남는 게 없으면 빈 값', () => {
		expect(cleanTitle('가'.repeat(60))).toHaveLength(40)
		expect(cleanTitle('  \n "" ')).toBe('')
	})
})

describe('titleSource — 제목 재료', () => {
	it('첫 질문 + 그 뒤 첫 답 본문', () => {
		expect(titleSource([{ role: 'user', content: '왜 올라?' }, { role: 'assistant', content: '숏 스퀴즈' }])).toEqual({ question: '왜 올라?', answer: '숏 스퀴즈' })
	})
	it('그림을 보냈으면 질문 앞에 적는다', () => {
		expect(titleSource([{ role: 'user', content: '이거 뭐야', images: ['upload:a.png'] }, { role: 'assistant', content: '차트' }])?.question).toBe(
			'(사용자가 그림 1장을 함께 보냄)\n이거 뭐야'
		)
	})
	it('답이 아직 없거나 본문이 비었으면 null', () => {
		expect(titleSource([{ role: 'user', content: '질문' }])).toBeNull()
		expect(titleSource([{ role: 'user', content: '질문' }, { role: 'assistant', content: '', error: '끊김' }])).toBeNull()
		expect(titleSource([])).toBeNull()
	})
})
