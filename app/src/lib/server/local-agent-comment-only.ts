// [WHY 2026-12-12] 사용자 «주석만 바뀐 울타리 파일 자동 통과는 진행하고» — Qwen 노트 접기 실행(rz08)이 코드 주석 속 노트 인용 한 줄
//   (`노트 1r8z3h` → `docs/wiki/digest/safety.md [1r8z3h]`)만 바꿨는데, 그 파일이 울타리 경로라 사람 검토가 필요했다.
//   주석은 실행되지 않는다 ⇒ «주석을 다 지운 코드가 전후 같다»면 울타리를 바꾼 것이 아니다.
// 🔒 판정은 모델이 아니라 결정적 규칙 — Qwen 이 쓴 diff 를 읽는 모델은 주석 속 문장에 흔들릴 수 있다.
//   - TypeScript 파서로 구문 트리를 만들고 주석을 뺀 채 다시 찍어 비교한다(문자열 · 정규식 · 템플릿 속 `//` 는 주석이 아니다 — 파서가 가린다).
//   - 대상 = .ts · .mts · .cts · .js · .mjs · .cjs 만. 셸(heredoc 속 `#` 는 데이터) · 파이썬 · svelte · md · json 은 늘 «검토 필요».
//   - 어느 쪽이든 구문 오류가 있으면 «검토 필요»(파서가 복구한 트리는 믿지 않는다).
//   - 동작을 바꾸는 주석(지시문: `@ts-` · `///` · eslint · `@vite-ignore` · JS 의 JSDoc 타입 …)이 달라졌으면 «검토 필요».
//   - 파일 추가 · 삭제 · 이름 바꿈 · 실행 권한 바뀜은 이 함수 밖(local-agent.ts)에서 이미 «검토 필요»로 남긴다.
import type ts from 'typescript';

const EXT = /\.(ts|mts|cts|js|mjs|cjs)$/;
const DIRECTIVE = /\/\/\/|@ts-|eslint|@vite-|webpack[A-Z]|sourceMappingURL|@jsx|istanbul|[cv]8 ignore|prettier-ignore|vitest-environment|@vitest/;
// JS 파일에서는 JSDoc 이 타입 검사(checkJs)를 바꿀 수 있다 — 타입 꼬리표가 달라지면 주석이라도 검토로 남긴다.
const JSDOC_TYPE = /@(type|typedef|param|arg|argument|returns?|template|satisfies|import|callback|enum|overload|this|extends|augments|implements)\b/;

let tsMod: typeof ts | undefined;
async function loadTs(): Promise<typeof ts> {
	return (tsMod ??= (await import('typescript')).default);
}

function directiveLines(src: string, js: boolean): string {
	return src
		.split('\n')
		.filter((l) => DIRECTIVE.test(l) || (js && JSDOC_TYPE.test(l)))
		.map((l) => l.trim())
		.join('\n');
}

/** 파일 하나의 전후 내용 — 주석(과 공백)만 달랐으면 true. 모르거나 애매하면 false(= 사람 검토). */
export async function commentOnlyChange(file: string, before: string, after: string): Promise<boolean> {
	if (!EXT.test(file) || before === after) return false;
	const js = /\.(js|mjs|cjs)$/.test(file);
	if (directiveLines(before, js) !== directiveLines(after, js)) return false;
	const t = await loadTs();
	const kind = js ? t.ScriptKind.JS : t.ScriptKind.TS;
	const printer = t.createPrinter({ removeComments: true });
	const strip = (src: string) => {
		const sf = t.createSourceFile(file, src, t.ScriptTarget.Latest, false, kind);
		const diags = (sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
		if (!Array.isArray(diags) || diags.length) return null; // 구문 오류 · 내부 모양이 바뀐 판 = 모른다
		return printer.printFile(sf);
	};
	const a = strip(before);
	const b = strip(after);
	return a !== null && b !== null && a === b;
}
