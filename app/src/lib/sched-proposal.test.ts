import { describe, expect, it } from 'vitest';
import { checkProposal, listForModel, normalizeProposal, proposalHead, proposalLines, scheduleBlocks, type Existing } from './sched-proposal';

const L = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const now = L(2026, 12, 17, 23);
const ex: Existing[] = [
	{ id: 's1', title: '아침 뉴스', prompt: '경제 뉴스 정리', when: { kind: 'daily', time: '09:00' }, enabled: true },
	{ id: 's2', title: '감시', prompt: '감시 출력 판독', when: { kind: 'weekdays', time: '10:20' }, enabled: true, pre: 'watch' }
];

describe('checkProposal — 만들기 · 고치기 · 지우기', () => {
	it('op 없음 = 만들기 · 제목 없으면 첫 줄', () => {
		expect(checkProposal({ prompt: '첫 줄\n둘', when: { kind: 'daily', time: '08:00' } }, ex, { now })).toEqual({
			op: 'create',
			title: '첫 줄',
			prompt: '첫 줄\n둘',
			when: { kind: 'daily', time: '08:00' }
		});
	});
	it('고치기 — 바뀌는 칸만 patch · 지금 값은 before', () => {
		const p = checkProposal({ op: 'update', id: 's1', when: { kind: 'daily', time: '08:00' }, enabled: true, title: '아침 뉴스' }, ex, { now });
		expect(p).toMatchObject({ op: 'update', id: 's1', patch: { when: { kind: 'daily', time: '08:00' } }, before: { title: '아침 뉴스', enabled: true } });
		expect(proposalLines(p as never)).toEqual(['언제: 매일 오전 9:00 → 매일 오전 8:00']);
		expect(proposalHead(p as never)).toBe('✎ 예약 고치기 · 아침 뉴스');
	});
	it('끄기 · 지우기', () => {
		expect(proposalLines(checkProposal({ op: 'update', id: 's1', enabled: false }, ex, { now }) as never)).toEqual(['상태: 켜짐 → 꺼짐']);
		expect(checkProposal({ op: 'delete', id: 's2' }, ex, { now })).toMatchObject({ op: 'delete', id: 's2', title: '감시', before: { pre: 'watch' } });
	});
	it('거절 — 없는 id · 바뀌는 것 없음 · 지난 한 번 · 허용 목록 밖 pre · Chat 의 pre', () => {
		const bad = [
			checkProposal({ op: 'update', id: 'nope', enabled: false }, ex, { now }),
			checkProposal({ op: 'update', id: 's1', enabled: true }, ex, { now }),
			checkProposal({ prompt: 'x', when: { kind: 'once', at: '2026-12-01T09:00' } }, ex, { now }),
			checkProposal({ prompt: 'x', when: { kind: 'daily', time: '09:00' }, pre: 'rm' }, ex, { now, preKeys: ['watch'] }),
			checkProposal({ prompt: 'x', when: { kind: 'daily', time: '09:00' }, pre: 'watch' }, ex, { now }),
			checkProposal({ op: 'rename' }, ex, { now })
		];
		for (const b of bad) expect(b).toHaveProperty('error');
		expect((bad[0] as { error: string }).error).toContain('s1 «아침 뉴스»');
	});
	it('Code 는 허용 목록의 pre 를 받는다 · null = 없앰', () => {
		expect(checkProposal({ prompt: 'x', when: { kind: 'daily', time: '09:00' }, pre: 'watch' }, ex, { now, preKeys: ['watch'] })).toMatchObject({ pre: 'watch' });
		expect(checkProposal({ op: 'update', id: 's2', pre: null }, ex, { now, preKeys: ['watch'] })).toMatchObject({ patch: { pre: null } });
	});
});

describe('normalizeProposal — 저장된 것 다시 읽기', () => {
	it('옛 Chat 제안(op 없음) = 만들기 · 고치기는 그대로 · 깨진 것 = null', () => {
		expect(normalizeProposal({ title: 't', prompt: 'p', when: { kind: 'daily', time: '09:00' } })).toMatchObject({ op: 'create' });
		const u = checkProposal({ op: 'update', id: 's1', enabled: false }, ex, { now });
		expect(normalizeProposal(JSON.parse(JSON.stringify(u)))).toEqual(u);
		expect(normalizeProposal({ op: 'update', id: 's1' })).toBeNull();
	});
});

describe('scheduleBlocks — Code 답 끝 블록', () => {
	it('객체 · 배열 · 줄마다 · 못 읽은 줄', () => {
		const t = 'x\n```schedule\n{"op":"delete","id":"s1"}\n```\n```schedule\n[{"op":"update","id":"s2","enabled":false}]\n```\n```schedule\n{"prompt":"a","when":{"kind":"daily","time":"09:00"}}\nnot json\n```';
		const b = scheduleBlocks(t);
		expect(b).toHaveLength(4);
		expect(checkProposal(b[3], ex, { now })).toHaveProperty('error');
	});
});

describe('listForModel', () => {
	it('한 줄에 하나 + 지시 앞부분', () => {
		const s = listForModel(ex, now);
		expect(s).toContain('id=s1 «아침 뉴스» · 매일 오전 9:00 · 켜짐');
		expect(s).toContain('먼저 돌릴 명령 watch');
		expect(listForModel([], now)).toBe('(예약 없음)');
	});
});
