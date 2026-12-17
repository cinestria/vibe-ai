import { describe, expect, it, vi } from 'vitest';
import type { LoggedMsg } from './llm-chat-log';
// [WHY 2026-12-12] 이 모듈이 blob-store($app/env/private)를 데려온다 — vitest 는 순수 노드 환경이라 alias 를 mock 한다(blob-store.test 와 같은 모양).
const envMock: Record<string, string | undefined> = {};
const ENV_KEYS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'LLM_LOG_DIR'];
vi.mock('$app/env/private', () => Object.defineProperties({}, Object.fromEntries(ENV_KEYS.map((k) => [k, { get: () => envMock[k], enumerable: true }]))));
// [WHY 2026-12-12] blob-store import 는 mock 등록 뒤로 — 정적 import 는 모듈 본문보다 먼저 돌아 alias 가 터진다(blob-store.test 의 동적 import 와 같은 이치).
const { chatMatch, normalizeQuery, previewAround, HITS_MAX, PREVIEW_MAX, QUERY_MAX } = await import('./llm-chat-search');

describe('normalizeQuery', () => {
	it('자르고 소문자로 — 대소문자 무시의 기준', () => {
		expect(normalizeQuery('  Hello World  ')).toBe('hello world');
		expect(normalizeQuery('한글')).toBe('한글');
	});
	it('QUERY_MAX 글자로 자른다 · 빈 값은 검색이 아니다', () => {
		expect(normalizeQuery('x'.repeat(QUERY_MAX + 10))).toHaveLength(QUERY_MAX);
		expect(normalizeQuery('   ')).toBe('');
		expect(normalizeQuery('')).toBe('');
	});
});

describe('previewAround', () => {
	it('일치한 곳 앞뒤 한 줄', () => {
		const t = '앞 줄\n찾을 단어\n다음 줄';
		expect(previewAround(t, t.indexOf('찾을'))).toBe('앞 줄\n찾을 단어\n다음 줄');
	});
	it('첫 줄 일치 — 앞줄이 없다', () => {
		const t = '첫째줄\n둘째줄\n셋째줄';
		expect(previewAround(t, 0)).toBe('첫째줄\n둘째줄');
	});
	it('마지막 줄 일치 — 뒷줄이 없다', () => {
		const t = '둘째줄\n마지막줄';
		expect(previewAround(t, t.indexOf('마지막'))).toBe('둘째줄\n마지막줄');
	});
	it('줄마다 자른다', () => {
		expect(previewAround('  가  \n  찾을나  \n  다  ', 8)).toBe('가\n찾을나\n다');
	});
	it('빈 줄은 뺀다', () => {
		expect(previewAround('가\n\n찾을나\n다', 3)).toBe('찾을나\n다');
	});
	it('PREVIEW_MAX 를 넘으면 자르고 «…»', () => {
		const t = '가'.repeat(50) + '\n' + '나'.repeat(500) + '\n' + '다'.repeat(50);
		const p = previewAround(t, t.indexOf('나'));
		expect(p.length).toBe(PREVIEW_MAX + 1);
		expect(p.endsWith('…')).toBe(true);
	});
	it('범위 밖 위치는 빈 미리보기', () => {
		expect(previewAround('가나', 9)).toBe('');
	});
});

describe('chatMatch', () => {
	const msgs: LoggedMsg[] = [
		{ role: 'user', content: '바살트에 대해 물어보는 질문' },
		{ role: 'assistant', content: 'Basalt 는 로컬 모델이다.\n둘째 줄은 Basalt 가 아니다.' }
	];
	it('본문에 있으면 — 대소문자 무시 · 일치 곳 미리보기', () => {
		const r = chatMatch('질문', msgs, 'basalt');
		expect(r.matched).toBe(true);
		expect(r.hits).toHaveLength(1); // 일치처가 두 곳이어도 미리보기가 같으면 한 번만
		expect(r.hits[0]).toContain('Basalt 는 로컬 모델이다.');
	});
	it('한국어 본문 일치', () => {
		const r = chatMatch('질문', msgs, '바살트');
		expect(r.matched).toBe(true);
		expect(r.hits[0]).toContain('바살트에 대해 물어보는 질문');
	});
	it('제목만 일치하면 걸리고 미리보기는 없다', () => {
		const r = chatMatch('로컬 모델 이야기', [{ role: 'user', content: '뭘 물어볼까' }], '로컬 모델');
		expect(r.matched).toBe(true);
		expect(r.hits).toEqual([]);
	});
	it('아무 데도 없으면 걸리지 않는다', () => {
		expect(chatMatch('질문', msgs, '없다없다').matched).toBe(false);
		expect(chatMatch('질문', msgs, '')).toEqual({ matched: false, hits: [] });
	});
	it('일치처가 HITS_MAX 를 넘으면 잘린다', () => {
		const many: LoggedMsg[] = [{ role: 'user', content: Array.from({ length: 10 }, (_, i) => `줄${i} 검색어`).join('\n') }];
		const r = chatMatch('제목', many, '검색어');
		expect(r.matched).toBe(true);
		expect(r.hits.length).toBeLessThanOrEqual(HITS_MAX);
	});
	it('thinking 은 검색하지 않는다 — user·assistant 글만', () => {
		const r = chatMatch('제목', [{ role: 'assistant', content: '본문', thinking: '검색어는 생각 안에만' }], '검색어');
		expect(r.matched).toBe(false);
	});
});