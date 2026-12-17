import { describe, expect, it } from 'vitest';
import { foldEvents, foldSummary, indexById, reuseRows, rowKey } from './fold';

const evs = (...ts: string[]) => ts.map((t) => ({ t }));
const shape = (rows: ReturnType<typeof foldEvents>) =>
	rows.map((r) =>
		r.kind === 'group' ? `G(${r.items.map((it) => it.e.t).join('+')})` : `s(${r.e.t})`
	);

describe('foldEvents — think·tool 연속 구간 묶기', () => {
	it('빈 배열 → 빈 결과', () => {
		expect(foldEvents([])).toEqual([]);
	});

	it('text 사이에 낀 그룹 — 그룹 앞뒤는 single, 아이템 i 는 입력 인덱스 그대로', () => {
		const rows = foldEvents(evs('text', 'think', 'tool', 'tool', 'text'));
		expect(shape(rows)).toEqual(['s(text)', 'G(think+tool+tool)', 's(text)']);
		expect(rows[0]).toEqual({ kind: 'single', e: { t: 'text' }, i: 0 });
		expect(rows[1].kind === 'group' && rows[1].items.map((it) => it.i)).toEqual([1, 2, 3]);
		expect(rows[2]).toEqual({ kind: 'single', e: { t: 'text' }, i: 4 });
	});

	it('맨 끝 그룹 — 뒤 경계가 없어도 묶고 마지막에 남긴다', () => {
		expect(shape(foldEvents(evs('text', 'tool', 'tool')))).toEqual(['s(text)', 'G(tool+tool)']);
		expect(shape(foldEvents(evs('tool', 'tool')))).toEqual(['G(tool+tool)']);
	});

	it('approval 이 끼면 그룹이 끊긴다 — 카드는 그룹 밖에 single 로', () => {
		const rows = foldEvents(evs('tool', 'tool', 'approval', 'tool', 'tool'));
		expect(shape(rows)).toEqual(['G(tool+tool)', 's(approval)', 'G(tool+tool)']);
		expect(rows[1]).toEqual({ kind: 'single', e: { t: 'approval' }, i: 2 });
	});

	it('그리지 않는 사건(tool_result · usage)은 묶음을 끊지 않고 건너뛴다 — 서버는 tool 마다 곧바로 tool_result 를 내보낸다', () => {
		expect(shape(foldEvents(evs('think', 'tool', 'tool_result', 'think', 'tool', 'tool_result', 'usage', 'tool')))).toEqual([
			'G(think+tool+think+tool+tool)'
		]);
		// 화면에 그려지는 log 는 여전히 경계
		expect(shape(foldEvents(evs('think', 'log', 'think')))).toEqual(['s(think)', 's(log)', 's(think)']);
	});

	it('하나인 think/tool 은 묶지 않는다 — 단독은 지금 행 그대로', () => {
		expect(shape(foldEvents(evs('text', 'think', 'text')))).toEqual([
			's(text)',
			's(think)',
			's(text)'
		]);
		expect(shape(foldEvents(evs('tool', 'text')))).toEqual(['s(tool)', 's(text)']);
	});

	it('같은 종류 반복도 한 구간 — think·think 이어지면 그룹', () => {
		expect(shape(foldEvents(evs('think', 'think', 'tool')))).toEqual(['G(think+think+tool)']);
	});

	it('입력을 고치지 않는다', () => {
		const input = evs('text', 'think', 'tool', 'approval');
		const copy = structuredClone(input);
		foldEvents(input);
		expect(input).toEqual(copy);
	});
});

describe('foldSummary — «실행됨 명령 N개» 요약', () => {
	const item = (t: string, id?: string) => ({ e: id ? { t, id } : { t }, i: 0 });

	it('도구만 · 결과 전부 ok → «실행됨 명령 2개»', () => {
		const items = [item('tool', 'a'), item('tool', 'b')];
		const s = foldSummary(
			items,
			new Map([
				['a', { ok: true }],
				['b', { ok: true }]
			])
		);
		expect(s).toEqual({ label: '실행됨 명령 2개', bad: false, pending: false });
	});

	it('생각이 섞이면 «· 생각 M개»', () => {
		const items = [item('think'), item('think'), item('tool', 'a')];
		const s = foldSummary(items, new Map([['a', { ok: true }]]));
		expect(s.label).toBe('실행됨 명령 1개 · 생각 2개');
	});

	it('실패 도구(ok=false)가 있으면 «· 실패 K» + bad', () => {
		const items = [item('tool', 'a'), item('tool', 'b')];
		const s = foldSummary(
			items,
			new Map([
				['a', { ok: true }],
				['b', { ok: false }]
			])
		);
		expect(s).toEqual({ label: '실행됨 명령 2개 · 실패 1', bad: true, pending: false });
	});

	it('아직 결과 없는 도구가 있으면 pending(실행 중 — 펼침 예외의 근거)', () => {
		const items = [item('tool', 'a'), item('tool', 'b')];
		const s = foldSummary(items, new Map([['a', { ok: true }]]));
		expect(s).toEqual({ label: '실행됨 명령 2개', bad: false, pending: true });
	});
});

describe('reuseRows · rowKey · indexById — 바뀐 행만 다시 그리기', () => {
	it('사건이 뒤에 붙어도 앞 행 객체는 그대로 · 자란 마지막 그룹만 새 객체', () => {
		const ev = evs('text', 'think', 'tool', 'text', 'tool', 'tool');
		const a = foldEvents(ev);
		const more = [...ev, { t: 'tool' }];
		const b = reuseRows(a, foldEvents(more));
		expect(b[0]).toBe(a[0]);
		expect(b[1]).toBe(a[1]);
		expect(b[2]).toBe(a[2]);
		expect(b[3]).not.toBe(a[3]);
		expect(b[3].kind === 'group' && b[3].items.length).toBe(3);
	});

	it('다른 실행(다른 사건 객체)이면 같은 모양이어도 새 행', () => {
		const a = foldEvents(evs('text', 'think', 'tool'));
		const b = reuseRows(a, foldEvents(evs('text', 'think', 'tool')));
		expect(b[0]).not.toBe(a[0]);
		expect(b[1]).not.toBe(a[1]);
	});

	it('하나짜리 think 가 그룹으로 자라면 같은 키 · 새 행', () => {
		const ev = evs('text', 'think');
		const a = foldEvents(ev);
		const b = reuseRows(a, foldEvents([...ev, { t: 'tool' }]));
		expect(rowKey(a[1])).toBe(1);
		expect(rowKey(b[1])).toBe(1);
		expect(b[1]).not.toBe(a[1]);
	});

	it('indexById — 내용이 같으면 앞 맵, 새 결과가 생기면 새 맵', () => {
		const r1 = { t: 'tool_result', id: 'a' };
		const ev = [{ t: 'tool', id: 'a' }, r1, { t: 'usage' }];
		const m1 = indexById(undefined, ev, 'tool_result');
		expect(m1.get('a')).toBe(r1);
		expect(indexById(m1, [...ev, { t: 'usage' }], 'tool_result')).toBe(m1);
		const m2 = indexById(m1, [...ev, { t: 'tool_result', id: 'b' }], 'tool_result');
		expect(m2).not.toBe(m1);
		expect(m2.size).toBe(2);
	});
});
