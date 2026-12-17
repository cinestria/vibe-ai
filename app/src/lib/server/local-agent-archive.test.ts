// [WHY 2026-12-10] 보관된 실행 목록의 정렬·필터 — ./local-agent-archive.ts 의 시험(vitest · 순수 노드).
import { describe, expect, it } from 'vitest';
import { ARCHIVE_LIMIT, sortArchivedRuns } from './local-agent-archive';

const m = (id: string, created: string) => ({ id, created });

describe('sortArchivedRuns — 보관된 실행 목록 정렬·필터', () => {
	it('빈 배열 → 빈 결과', () => {
		expect(sortArchivedRuns([])).toEqual([]);
	});

	it('최근 것(created 내림차순) 먼저', () => {
		const out = sortArchivedRuns([
			m('a', '2026-12-01T00:00:00.000Z'),
			m('b', '2026-12-10T00:00:00.000Z'),
			m('c', '2026-12-05T00:00:00.000Z')
		]);
		expect(out.map((x) => x.id)).toEqual(['b', 'c', 'a']);
	});

	it('상한만큼 자른다(기본 200)', () => {
		const many = Array.from({ length: ARCHIVE_LIMIT + 50 }, (_, i) =>
			m(`r${i}`, `2026-11-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`)
		);
		expect(sortArchivedRuns(many)).toHaveLength(ARCHIVE_LIMIT);
	});

	it('limit 인자를 따른다', () => {
		const many = Array.from({ length: 10 }, (_, i) =>
			m(`r${i}`, `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`)
		);
		const out = sortArchivedRuns(many, 3);
		expect(out).toHaveLength(3);
		expect(out.map((x) => x.id)).toEqual(['r9', 'r8', 'r7']);
	});

	it('id·created 가 없거나 빈(깨진) 항목은 버린다', () => {
		const out = sortArchivedRuns([
			m('a', '2026-12-01T00:00:00.000Z'),
			{ id: '', created: '2026-12-02T00:00:00.000Z' },
			{ id: 'b', created: '' },
			{ id: 'c' },
			{ created: '2026-12-03T00:00:00.000Z' }
		]);
		expect(out).toHaveLength(1);
		expect(out[0].id).toBe('a');
	});

	it('입력 배열을 고치지 않는다', () => {
		const input = [m('a', '2026-12-01T00:00:00.000Z'), m('b', '2026-12-10T00:00:00.000Z')];
		sortArchivedRuns(input);
		expect(input.map((x) => x.id)).toEqual(['a', 'b']);
	});
});
