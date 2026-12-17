// [WHY 2026-12-10] 보관된 실행 목록의 정렬·필터 — 순수 함수(파일과 무관). 서버 `listArchivedRuns` 가 정렬을 여기 맡긴다.
//   시험 = ./local-agent-archive.test.ts(vitest · 상대경로 import).
/** 보관 목록 상한 — 정리로 내려간 실행이 아무리 많아져도 화면 목록은 이만큼만. */
export const ARCHIVE_LIMIT = 200;

/** id·created 가 있는 것만 남기고(깨진 기록은 버린다), 최근 것(created 내림차순) 먼저 정렬해 상한만큼 자른다. 입력은 고치지 않는다. */
export function sortArchivedRuns<T extends { id?: unknown; created?: unknown }>(
	metas: readonly T[],
	limit: number = ARCHIVE_LIMIT
): T[] {
	return metas
		.filter(
			(m) =>
				typeof m.id === 'string' &&
				m.id.length > 0 &&
				typeof m.created === 'string' &&
				m.created.length > 0
		)
		.sort((a, b) => String(b.created).localeCompare(String(a.created)))
		.slice(0, limit);
}
