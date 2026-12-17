import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// 진짜 모델 · 저장소 없이 — 데이터 폴더 = 임시 폴더, 대화 저장 = 메모리, 생성 = 가짜(샌드박스 안에서도 돈다).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-sched-test-'));
vi.mock('./target', () => ({ dataDir: () => dir }));
const chats = new Map<string, Record<string, unknown>>();
vi.mock('./llm-chat-log', () => ({
	titleKey: (m: { role: string; content: string }[]) => m.find((x) => x.role === 'user')?.content ?? '',
	saveChat: async (id: string, rec: Record<string, unknown>) => void chats.set(id, structuredClone(rec)),
	loadChat: async (id: string) => {
		const c = chats.get(id);
		if (!c) throw Object.assign(new Error('없다'), { code: 'ENOENT' });
		return c;
	}
}));
let prepFail = '';
let release: (() => void) | null = null;
const reqs: Record<string, unknown>[] = [];
vi.mock('./llm-chat-run', () => ({
	checkChatReq: (b: Record<string, unknown>) => (reqs.push(b), b),
	prepareChat: async (r: unknown) => {
		if (prepFail) throw new Error(prepFail);
		return { req: r };
	},
	runChat: async (_p: unknown, emit: (e: object) => void) => {
		emit({ t: 'think', v: '생각' });
		emit({ t: 'text', v: '오늘의 ' });
		await new Promise<void>((r) => (release = r));
		emit({ t: 'text', v: '요약' });
		emit({ t: 'stat', tokens: 3, tps: 1 });
	}
}));

const S = await import('./llm-schedule');
const L = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const flush = () => new Promise((r) => setTimeout(r, 0));
const prefs = { model: 'qwen4', think: 'low', web: true, korean: true, host: 'gpu1' };

beforeEach(() => {
	fs.rmSync(path.join(dir, 'llm-schedules.json'), { force: true });
	fs.rmSync(path.join(dir, 'llm-schedules.owner'), { force: true });
	S._resetForTest();
	chats.clear();
	reqs.length = 0;
	prepFail = '';
	release = null;
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Chat 예약', () => {
	it('만들기 — 모델이 있어야 한다 · 파일에 남는다', () => {
		expect(() => S.createChatSchedule({ prompt: '뉴스 요약', when: { kind: 'daily', time: '09:00' }, prefs: {} })).toThrow('모델이 비었다');
		const s = S.createChatSchedule({ prompt: '뉴스 요약\n둘째 줄', when: { kind: 'daily', time: '09:00' }, prefs });
		expect(s.title).toBe('뉴스 요약');
		expect(s.nextAt).toBeTruthy();
		S._resetForTest();
		expect(S.listChatSchedules().map((x) => x.id)).toEqual([s.id]);
	});

	it('때가 되면 새 대화 — 지시는 첫 질문 · 한국어 고정은 system · 답은 끝나면 저장 · 다음 예정으로', async () => {
		const s = S.createChatSchedule({ title: '아침 뉴스', prompt: '뉴스 요약', when: { kind: 'daily', time: '09:00' }, prefs });
		s.nextAt = L(2026, 12, 17, 9).toISOString();
		await S.tickChatSchedules(L(2026, 12, 17, 9, 0));
		const h = S.listChatSchedules()[0].history[0];
		expect(h.state).toBe('started');
		const chatId = h.run!;
		expect(S.runningChats()).toEqual([chatId]);
		expect(reqs[0]).toMatchObject({ model: 'qwen4', think: 'low', web: true, host: 'gpu1', session: chatId });
		expect((reqs[0].messages as { role: string }[]).map((m) => m.role)).toEqual(['system', 'user']);
		const c0 = chats.get(chatId)!;
		expect(c0.schedule).toEqual({ id: s.id, title: '아침 뉴스' });
		// 제목 날짜 = 실제로 만든 때(시계가 늦게 따라 돈 날도 그날로) — 시험이 도는 날짜에 매이지 않게
		const t = new Date();
		expect(String(c0.title)).toMatch(new RegExp(`^아침 뉴스 · ${t.getMonth() + 1}/${t.getDate()} `));
		// 답하는 중 — 같은 예약의 다음 때는 건너뛴다
		S.listChatSchedules()[0].nextAt = L(2026, 12, 18, 9).toISOString();
		await S.tickChatSchedules(L(2026, 12, 18, 9, 0));
		expect(S.listChatSchedules()[0].history[0].state).toBe('skipped');
		release!();
		await flush();
		await flush();
		const msgs = chats.get(chatId)!.msgs as { role: string; content: string; thinking?: string }[];
		expect(msgs).toEqual([
			{ role: 'user', content: '뉴스 요약' },
			expect.objectContaining({ role: 'assistant', content: '오늘의 요약', thinking: '생각' })
		]);
		expect(S.runningChats()).toEqual([]);
	});

	it('호스트에 못 닿으면 «실패» · 5분 뒤 다시', async () => {
		const s = S.createChatSchedule({ prompt: 'x', when: { kind: 'daily', time: '09:00' }, prefs });
		s.nextAt = L(2026, 12, 17, 9).toISOString();
		prepFail = 'gpu1 자리 없음';
		await S.tickChatSchedules(L(2026, 12, 17, 9, 0));
		const t = S.listChatSchedules()[0];
		expect(t.history[0]).toMatchObject({ state: 'error', note: 'gpu1 자리 없음' });
		expect(t.retryAt).toBe(L(2026, 12, 17, 9, 5).toISOString());
		expect(chats.size).toBe(0);
	});

	it('사람이 답을 기다리지 않고 이어서 물었으면 예약은 그 대화를 더 쓰지 않는다', async () => {
		const s = S.createChatSchedule({ prompt: '뉴스 요약', when: { kind: 'daily', time: '09:00' }, prefs });
		const chatId = await S.runChatScheduleNow(s.id);
		const human = [{ role: 'user', content: '뉴스 요약' }, { role: 'assistant', content: '' }, { role: 'user', content: '더 자세히' }];
		chats.set(chatId, { ...chats.get(chatId)!, msgs: human });
		release!();
		await flush();
		await flush();
		expect(chats.get(chatId)!.msgs).toEqual(human);
		expect(S.listChatSchedules()[0].history[0]).toMatchObject({ manual: true, run: chatId });
	});

	it('다른 살아 있는 프로세스가 시계를 쥐고 있으면 돌지 않는다', async () => {
		const s = S.createChatSchedule({ prompt: 'x', when: { kind: 'daily', time: '09:00' }, prefs });
		s.nextAt = L(2026, 12, 17, 9).toISOString();
		fs.writeFileSync(path.join(dir, 'llm-schedules.owner'), String(process.ppid));
		await S.tickChatSchedules(L(2026, 12, 17, 9, 0));
		expect(S.listChatSchedules()[0].history).toEqual([]);
	});
});
