import { Marked } from 'marked';
import katex from 'katex';
// [WHY 2026-12-12] 코드 블록 띠(언어 이름 · «복사» 버튼)와 이스케이프 = 공용 `#lib/code-copy`(Chat 다듬기 1/4 · Open WebUI 벤치).
import { escapeHtml, renderCodeBlock } from './code-copy';

/**
 * gpu1 LLM 답변 렌더 — 마크다운 + (선택) LaTeX 수식.
 *
 * [WHY 2026-12-06] qwen4 가 수식을 `$$…$$`·`$…$` 로 내는데 마크다운만 그리면 기호가 날것으로 보였다(사용자: 체크박스로).
 * ⚠ 원시 HTML 은 글자로 바꾼다 — 모델 출력에 섞인 태그가 화면에서 실행되지 않게.
 * 순서가 핵심: 수식을 먼저 영숫자 자리표시자로 빼고 → 마크다운 → 자리표시자를 KaTeX 로 되돌린다.
 *   마크다운이 수식 안의 `_`·`*`·`\\` 를 강조·이스케이프로 먹기 때문이다. 코드(``` · `…`) 안의 `$` 는 건드리지 않는다.
 * ⚠ `$100 과 $200` 같은 금액을 수식으로 잡지 않도록 인라인 `$` 는 «여는 $ 뒤·닫는 $ 앞 공백 없음 · 닫는 $ 뒤 숫자 없음»일 때만.
 * [WHY 2026-12-12] 코드 블록에는 띠가 붙는다(언어 이름 · «복사» 버튼) — 마크다운이 `{@html}` 라서 버튼 핸들러는 페이지가
 *   `.md` 한 곳에서 위임으로 받는다(`#lib/code-copy` handleCodeCopy · Chat·Code 둘 다 붙임).
 */

const md = new Marked({ gfm: true, breaks: true });
// [WHY 2026-12-06] 인터넷 도구를 붙이면서 답에 웹 페이지 글이 섞인다(프롬프트 주입 가능) ⇒ 링크는 http(s)만 살리고 새 탭으로 연다.
//   `javascript:`·`data:` 링크가 스튜디오 화면에서 눌려 실행되지 않게. 그 밖의 주소는 글자로만 남긴다.
md.use({
	renderer: {
		html: ({ text }: { text: string }) => escapeHtml(text),
		link({ href, title, tokens }) {
			const inner = this.parser.parseInline(tokens);
			if (!/^https?:\/\//i.test(href)) return inner;
			return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow"${title ? ` title="${escapeHtml(title)}"` : ''}>${inner}</a>`;
		},
		// [WHY 2026-12-12] 코드 블록 — 띠(언어 이름 · «복사»)를 붙인 모양으로(`#lib/code-copy`). 인라인 코드는 건드리지 않는다.
		code(token) {
			return renderCodeBlock(token);
		}
	}
});

const CODE_RE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/;
const PH = (i: number) => `KXMATHPH${i}XK`;
const MATH_RES: [RegExp, boolean][] = [
	[/\$\$([\s\S]+?)\$\$/g, true],
	[/\\\[([\s\S]+?)\\\]/g, true],
	[/\\\(([\s\S]+?)\\\)/g, false],
	[/\$(?![\s$])([^$\n]+?)(?<!\s)\$(?!\d)/g, false]
];

export function renderLlm(text: string, math: boolean): string {
	if (!math) return md.parse(text, { async: false }) as string;
	const found: { tex: string; display: boolean }[] = [];
	const parts = text.split(CODE_RE).map((seg, i) => {
		if (i % 2 === 1) return seg; // 코드 조각
		for (const [re, display] of MATH_RES)
			seg = seg.replace(re, (_, tex: string) => {
				found.push({ tex: tex.trim(), display });
				return PH(found.length - 1);
			});
		return seg;
	});
	let html = md.parse(parts.join(''), { async: false }) as string;
	html = html.replace(/KXMATHPH(\d+)XK/g, (_, n: string) => {
		const m = found[Number(n)];
		return m ? katex.renderToString(m.tex, { displayMode: m.display, throwOnError: false, output: 'html' }) : '';
	});
	return html;
}
