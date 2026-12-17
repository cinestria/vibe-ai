import { describe, expect, it, vi } from 'vitest';
// [WHY 2026-12-12] 이 모듈이 blob-store($app/env/private)를 데려온다 — vitest 는 순수 노드 환경이라 alias 를 mock 한다(blob-store.test 와 같은 모양).
const envMock: Record<string, string | undefined> = {};
const ENV_KEYS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'LLM_LOG_DIR'];
vi.mock('$app/env/private', () => Object.defineProperties({}, Object.fromEntries(ENV_KEYS.map((k) => [k, { get: () => envMock[k], enumerable: true }]))));
// [WHY 2026-12-12] blob-store import 는 mock 등록 뒤로 — 정적 import 는 모듈 본문보다 먼저 돌아 alias 가 터진다(blob-store.test 의 동적 import 와 같은 이치).
const { chatSummary, titleKey } = await import('./llm-chat-log');

describe('chatSummary', () => {
	it('제목 = 첫 user 메시지(공백 접힘) · 턴 = user 수', () => {
		const s = chatSummary('id-1', { msgs: [{ role: 'user', content: '안녕하세요\n서장' }, { role: 'assistant', content: '답' }] });
		expect(s.id).toBe('id-1');
		expect(s.title).toBe('안녕하세요 서장');
		expect(s.turns).toBe(1);
	});
	it('연속 공백은 한 칸으로 접는다 — 앞뒤 공백은 그대로(예전 listChats 동작 보존)', () => {
		expect(chatSummary('x', { msgs: [{ role: 'user', content: ' 가   나 ' }] }).title).toBe(' 가 나 ');
	});
	it('제목은 80자로 자른다', () => {
		const s = chatSummary('x', { msgs: [{ role: 'user', content: '가'.repeat(100) }] });
		expect(s.title).toHaveLength(80);
	});
	it('user 메시지가 없으면 «(빈 대화)» · 글자가 없고 그림만이면 «(이미지 N장)»', () => {
		expect(chatSummary('x', {}).title).toBe('(빈 대화)');
		expect(chatSummary('x', { msgs: [] }).title).toBe('(빈 대화)');
		expect(chatSummary('x', { msgs: [{ role: 'user', content: '', images: ['upload:a.png', 'upload:b.png'] }] }).title).toBe('(이미지 2장)');
	});
	it('model·createdAt·updatedAt 은 문자열로', () => {
		const s = chatSummary('x', { model: 'qwen4', msgs: [], createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T01:00:00.000Z' });
		expect(s.model).toBe('qwen4');
		expect(s.createdAt).toBe('2026-12-12T00:00:00.000Z');
		expect(s.updatedAt).toBe('2026-12-12T01:00:00.000Z');
		expect(s.turns).toBe(0);
	});
	it('msgs 가 깨진 값이면 빈 대화로', () => {
		expect(chatSummary('x', { msgs: '아니오' }).title).toBe('(빈 대화)');
	});
	// [WHY 2026-12-17] 지은 제목 — 첫 질문이 그대로일 때만 쓴다(«고치기»로 바꾸면 첫 질문으로 돌아간다)
	it('지은 제목(title)은 titleFor 가 첫 질문 열쇠와 같을 때만', () => {
		const msgs = [{ role: 'user', content: '이거  왜 올라?' }, { role: 'assistant', content: '답' }];
		expect(titleKey(msgs as never)).toBe('이거 왜 올라?#0');
		expect(chatSummary('x', { msgs, title: 'FRAX 급등 원인', titleFor: '이거 왜 올라?#0' }).title).toBe('FRAX 급등 원인');
		expect(chatSummary('x', { msgs, title: 'FRAX 급등 원인', titleFor: '다른 질문#0' }).title).toBe('이거 왜 올라?');
	});
});
