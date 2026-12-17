import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import { planChecks as plan } from './local-agent-checks'

// [WHY 2026-12-11] 검사 목록 = 대상 설정 — 시험용 견본 대상(app/test/fixtures/demo/.local_llm/vibe-ai.json)으로 시험한다.
const RULES = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../test/fixtures/demo/.local_llm/vibe-ai.json'), 'utf8')).checks
const planChecks = (files: Parameters<typeof plan>[1], opts: Parameters<typeof plan>[2]) => plan(RULES, files, opts)

const f = (...ps: string[]) => ps.map((p) => ({ path: p, deleted: false }))
const labels = (p: ReturnType<typeof plan>) => p.steps.map((s) => s.label)

describe('planChecks — 바뀐 파일 → 병합 전 자동 검사', () => {
	it('웹 앱만 바꾸면 웹 검사 + 충돌 표식 — exclude 로 TS·JS 문법은 빠진다', () => {
		const p = planChecks(f('apps/web/src/routes/image/x.svelte', 'apps/web/src/lib/a.ts'), { base: 'abc', pg: false })
		expect(labels(p)).toEqual(['웹 타입·시험', '충돌 표식 없음'])
		expect(p.unchecked).toEqual([])
		expect(p.cmd).toContain('svelte-check')
	})
	it('코어의 DB 코드를 바꾸고 시험 DB 가 있으면 PG 시험도(needs pg · when_any)', () => {
		const p = planChecks(f('apps/core/src/db/store/x.rs'), { base: 'abc', pg: true })
		expect(labels(p)).toContain('DB PG 시험(런 전용 DB)')
		expect(labels(planChecks(f('apps/core/src/db/store/x.rs'), { base: 'abc', pg: false }))).not.toContain('DB PG 시험(런 전용 DB)')
		const other = planChecks(f('apps/core/src/api/x.rs'), { base: 'abc', pg: true })
		expect(labels(other)).toContain('코어 단위 시험')
		expect(labels(other)).not.toContain('DB PG 시험(런 전용 DB)')
	})
	it('cover 정규식 — 맞은 파일 중 그 정규식에 맞는 것만 «검사됨»', () => {
		const p = planChecks([{ path: 'apps/feed-hub/src/gone.ts', deleted: true }, ...f('apps/feed-hub/README.md', 'apps/feed-hub/src/a.ts')], { base: 'abc', pg: false })
		expect(labels(p)).toEqual(['feed-hub 시험', 'TS·JS 문법', '충돌 표식 없음'])
		expect(p.unchecked).toEqual(['apps/feed-hub/src/gone.ts'])
	})
	it('검사할 수 없는 파일은 unchecked 로 드러낸다 — 그래도 공통 단계는 돈다', () => {
		const p = planChecks(f('modules/standalone/x.rs', 'docs/wiki/ops/A.md'), { base: 'abc', pg: false })
		expect(p.unchecked).toEqual(['modules/standalone/x.rs', 'docs/wiki/ops/A.md'])
		expect(labels(p)).toEqual(['충돌 표식 없음'])
	})
	it('파일 단위 검사는 지운 파일을 빼고, 경로는 따옴표로 감싼다', () => {
		const p = planChecks([{ path: 'scripts/src/gone.py', deleted: true }, ...f("scripts/src/it's.py", 'bin/run-x')], { base: 'abc', pg: false })
		const py = p.steps.find((s) => s.label === '파이썬 문법')!
		expect(py.cmd).toContain(`'scripts/src/it'\\''s.py'`)
		expect(py.cmd).not.toContain('gone.py')
		expect(labels(p)).toContain('셸 문법')
		expect(p.unchecked).toEqual(['scripts/src/gone.py'])
	})
	it('노트를 바꾸면 색인 최신 검사', () => {
		expect(labels(planChecks(f('docs/wiki/notes/1abc-2026-12-09-x.md'), { base: 'abc', pg: false }))).toContain('노트 색인 최신')
	})
	it('대상 설정에 규칙이 없으면 공통 단계만 — 모든 파일이 unchecked', () => {
		const p = plan([], f('a.ts'), { base: 'abc', pg: false })
		expect(labels(p)).toEqual(['충돌 표식 없음'])
		expect(p.unchecked).toEqual(['a.ts'])
	})
})
