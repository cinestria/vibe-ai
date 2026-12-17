import { describe, expect, it } from 'vitest';
import { commentOnlyChange } from './local-agent-comment-only';

const BASE = `/**
 * 턴 감싸개.
 *   (원칙 = 노트 1r8z3h · 3282618). 폴더 0700.
 */
import { spawn } from 'child_process';
// 줄 주석
export const URL_RE = /https?:\\/\\/[^ ]+/g;
export const s = '// 문자열 안 — 주석 아님';
export const t = \`/* 템플릿 안 */ \${s}\`;
export function f(a: number) {
	return a + 1; // 끝 주석
}
`;

describe('주석만 바뀐 울타리 파일 — commentOnlyChange', () => {
	it('rz08 실측 — 블록 주석 속 노트 인용 한 줄만 바뀌면 통과', async () => {
		const after = BASE.replace('노트 1r8z3h', 'docs/wiki/digest/safety.md [1r8z3h]');
		expect(await commentOnlyChange('app/src/lib/server/local-agent-turn.ts', BASE, after)).toBe(true);
	});
	it('주석 추가 · 삭제 · 빈 줄 · 들여쓰기만 바뀌어도 통과', async () => {
		const after = BASE.replace('// 줄 주석\n', '').replace('return a + 1; // 끝 주석', '// 새 설명\n\t\treturn a + 1;');
		expect(await commentOnlyChange('gate/x.mjs', BASE.replace(': number', ''), after.replace(': number', ''))).toBe(true);
	});
	it('코드가 한 글자라도 바뀌면 검토', async () => {
		expect(await commentOnlyChange('a.ts', BASE, BASE.replace('a + 1', 'a + 2'))).toBe(false);
	});
	it('문자열 · 템플릿 · 정규식 속 «//» «/* */» 는 주석이 아니다', async () => {
		expect(await commentOnlyChange('a.ts', BASE, BASE.replace('// 문자열 안 — 주석 아님', '// 바꿈'))).toBe(false);
		expect(await commentOnlyChange('a.ts', BASE, BASE.replace('/* 템플릿 안 */', '/* 바꿈 */'))).toBe(false);
		expect(await commentOnlyChange('a.ts', BASE, BASE.replace('[^ ]+', '[^ ]*'))).toBe(false);
	});
	it('주석을 닫아 코드를 드러내면 검토', async () => {
		const after = BASE.replace(' *   (원칙 = 노트 1r8z3h · 3282618). 폴더 0700.', ' */ export const x = 1; /*');
		expect(await commentOnlyChange('a.ts', BASE, after)).toBe(false);
	});
	it('동작을 바꾸는 주석(지시문)이 달라지면 검토', async () => {
		expect(await commentOnlyChange('a.ts', BASE, BASE.replace('// 줄 주석', '// @ts-ignore'))).toBe(false);
		expect(await commentOnlyChange('a.ts', BASE, BASE.replace('// 줄 주석', '/// <reference path="x" />'))).toBe(false);
		expect(await commentOnlyChange('a.ts', BASE, BASE.replace('// 줄 주석', '// eslint-disable-next-line'))).toBe(false);
		const js = BASE.replace(': number', '');
		expect(await commentOnlyChange('a.mjs', js, js.replace('// 줄 주석', '/** @type {string} */'))).toBe(false);
	});
	it('구문 오류 · 다룰 수 없는 확장자 · 같은 내용은 검토', async () => {
		expect(await commentOnlyChange('a.ts', BASE, BASE + '\nconst = ;\n')).toBe(false);
		expect(await commentOnlyChange('a.ts', BASE + '\nconst = ;\n', BASE + '\nconst = ; // x\n')).toBe(false);
		expect(await commentOnlyChange('bin/qwen-local', '# a\necho 1\n', '# b\necho 1\n')).toBe(false);
		expect(await commentOnlyChange('guard/guard.py', '# a\nx = 1\n', '# b\nx = 1\n')).toBe(false);
		expect(await commentOnlyChange('a.svelte', '<!-- a -->', '<!-- b -->')).toBe(false);
		expect(await commentOnlyChange('a.ts', BASE, BASE)).toBe(false);
	});
});
