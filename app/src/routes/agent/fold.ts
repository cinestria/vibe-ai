// [WHY 2026-12-10] 사용자 «연속된 도구 호출을 Claude 앱처럼 접어 보여 줘» — /agent 대화의 think·tool 이벤트가 한 줄씩 길게 쌓이던 것을
//   연속 구간째 한 덩어리로 묶는다. 이벤트 순서만 보는 순수 함수(서버·상태 못 건드림) — 묶음 규칙:
//   · think·tool 이 아닌 사건(text · user · approval · tool_result · 커밋·푸시·카드 등)은 항상 경계 — approval 카드는 그룹 안에 들어가지 않는다.
//   · 2개 이상 이어진 think/tool 만 그룹. 하나인 think/tool 은 지금 행 그대로(단독 명령이 «실행됨 명령 1개» 요약 뒤로 숨지 않게).
export type FoldItem<T extends { t: string } = { t: string }> = { e: T; i: number };
export type FoldRow<T extends { t: string } = { t: string }> =
	| { kind: 'single'; e: T; i: number }
	| { kind: 'group'; items: FoldItem<T>[] };

const FOLDABLE = new Set(['think', 'tool']);
// [WHY 2026-12-10] 사용자 «실행됨 명령이 합쳐지지 않는다» — 도구마다 뒤따르는 tool_result(화면에 따로 그리지 않음 · results 맵으로만 읽는다)와
//   usage(컨텍스트 게이지만 읽는다)가 경계로 세어져 «실행됨 명령 1개 · 생각 1개» 가 줄줄이 생겼다 ⇒ 그리지 않는 사건은 묶음을 끊지 않고 건너뛴다.
const INVISIBLE = new Set(['tool_result', 'usage']);

/** offset = events[0] 의 절대 번호(화면이 끝의 창만 받을 때) — 행 · 아이템의 i 는 절대 번호다(펼침 기억 키가 이전 기록을 앞에 붙여도 그대로). */
export function foldEvents<T extends { t: string }>(events: T[], offset = 0): FoldRow<T>[] {
	const rows: FoldRow<T>[] = [];
	let run: FoldItem<T>[] = [];
	const flush = () => {
		if (!run.length) return;
		rows.push(
			run.length >= 2 ? { kind: 'group', items: run } : { kind: 'single', e: run[0].e, i: run[0].i }
		);
		run = [];
	};
	for (let i = 0; i < events.length; i++) {
		if (INVISIBLE.has(events[i].t)) continue;
		if (FOLDABLE.has(events[i].t)) run.push({ e: events[i], i: offset + i });
		else {
			flush();
			rows.push({ kind: 'single', e: events[i], i: offset + i });
		}
	}
	flush();
	return rows;
}

export type FoldSummary = { label: string; bad: boolean; pending: boolean };

/** 그룹 요약 — «실행됨 명령 N개» (+ «· 생각 M개» · «· 실패 K»). bad = 실패 도구가 하나라도 · pending = 아직 결과 없는 도구(실행 중). */
export function foldSummary(
	items: readonly { e: { t: string; id?: string } }[],
	results: Map<any, any>
): FoldSummary {
	let tools = 0;
	let thinks = 0;
	let bad = 0;
	let pending = 0;
	for (const it of items) {
		if (it.e.t === 'tool') {
			tools++;
			const res = results.get(it.e.id);
			if (!res) pending++;
			else if (!res.ok) bad++;
		} else if (it.e.t === 'think') thinks++;
	}
	let label = `실행됨 명령 ${tools}개`;
	if (thinks) label += ` · 생각 ${thinks}개`;
	if (bad) label += ` · 실패 ${bad}`;
	return { label, bad: bad > 0, pending: pending > 0 };
}

// [WHY 2026-12-13] 사용자 «글이 너무 길어져서 스크롤이 버벅인다» — 사건 하나가 올 때마다 foldEvents 가 행 객체를 전부 새로 만들어
//   {#each} 가 모든 행(긴 실행 = 3천 행 · 답변 마크다운 500여 건 포함)을 다시 그렸다(실측: 사건 1건에 메인 스레드 약 87ms).
//   앞 결과와 같은 행은 앞 객체를 그대로 돌려준다 ⇒ 바뀐 행(대개 마지막 하나)만 다시 그린다. 같음 = 같은 사건 객체(참조)들로 이뤄짐.
export function reuseRows<T extends { t: string }>(prev: readonly FoldRow<T>[], next: FoldRow<T>[]): FoldRow<T>[] {
	for (let k = 0; k < next.length; k++) {
		const a = prev[k];
		if (a && sameRow(a, next[k])) next[k] = a;
	}
	return next;
}

function sameRow<T extends { t: string }>(a: FoldRow<T>, b: FoldRow<T>): boolean {
	if (a.kind === 'single') return b.kind === 'single' && a.e === b.e && a.i === b.i;
	if (b.kind !== 'group' || a.items.length !== b.items.length) return false;
	for (let j = 0; j < a.items.length; j++) if (a.items[j].e !== b.items[j].e) return false;
	return true;
}

/** 행의 고정 키 — 첫 사건 번호(사건은 뒤에만 붙으므로 행이 자라도 같다). {#each} 키 · 그룹 펼침 기억에 쓴다. */
export const rowKey = (r: FoldRow<{ t: string }>): number => (r.kind === 'single' ? r.i : r.items[0].i);

/** t 사건을 id 로 모은 맵 — 내용이 앞 맵과 같으면 앞 맵을 그대로 돌려준다(행들이 새 맵 때문에 다시 그려지지 않게). */
export function indexById<T extends { t: string; id?: unknown }>(
	prev: Map<unknown, T> | undefined,
	events: readonly T[],
	t: string
): Map<unknown, T> {
	const m = new Map<unknown, T>();
	for (const e of events) if (e.t === t) m.set(e.id, e);
	if (!prev || prev.size !== m.size) return m;
	for (const [k, v] of m) if (prev.get(k) !== v) return m;
	return prev;
}
