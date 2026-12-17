import { describe, expect, it } from 'vitest';
import { renderLlm } from './llm-markdown';

describe('renderLlm', () => {
	it('수식 끔 = 마크다운만, 원시 HTML 은 글자로', () => {
		const h = renderLlm('**굵게** <script>x</script> $a_1$', false);
		expect(h).toContain('<strong>굵게</strong>');
		expect(h).not.toContain('<script>');
		expect(h).toContain('$a_1$');
	});

	it('블록·인라인 수식을 KaTeX 로, 수식 안 _ 는 강조로 먹지 않는다', () => {
		const h = renderLlm('식: $x_1 + y_1$\n\n$$\\frac{a}{b}$$', true);
		expect(h).toContain('class="katex"');
		expect(h).toContain('katex-display');
		expect(h).not.toContain('<em>');
		expect(h).not.toContain('$');
	});

	it('금액의 $ 는 수식이 아니다', () => {
		const h = renderLlm('$100 과 $200 을 비교', true);
		expect(h).not.toContain('katex');
		expect(h).toContain('$100');
	});

	it('코드 안의 $ 는 건드리지 않는다', () => {
		const h = renderLlm('`echo $HOME$x`\n\n```\nprice = $a$\n```', true);
		expect(h).not.toContain('katex');
		expect(h).toContain('price = $a$');
	});

	it('\\( \\) 와 \\[ \\] 도 수식', () => {
		const h = renderLlm('인라인 \\(e^x\\) 와 블록 \\[\\int_0^1 x\\,dx\\]', true);
		expect(h).toContain('katex-display');
		expect((h.match(/class="katex"/g) ?? []).length).toBe(2);
	});
	it('링크는 http(s)만 새 탭으로, javascript: 는 글자로', () => {
		const h = renderLlm('[뉴스](https://example.com/a?b=1&c=2) [나쁨](javascript:alert(1))', false);
		expect(h).toContain('<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer nofollow">뉴스</a>');
		expect(h).not.toContain('javascript:');
		expect(h).toContain('나쁨');
	});
	it('코드 블록에 띠(언어 이름 · «복사» 버튼)가 붙고 원문 코드가 data 속성에 싣힌다', () => {
		const h = renderLlm('```\nlet a = 1 < 2;\n```', false);
		expect(h).toContain('llm-code-bar');
		expect(h).toContain('<span class="llm-code-lang">코드</span>');
		expect(h).toContain('data-llm-copy="let a = 1 &lt; 2;"');
		expect(h).toContain('<pre><code>let a = 1 &lt; 2;\n</code></pre>');
	});
	it('인라인 코드는 띠가 없다', () => {
		const h = renderLlm('`echo hi`', false);
		expect(h).toContain('<code>echo hi</code>');
		expect(h).not.toContain('llm-code-bar');
	});
	it('수식 켤 때도 코드 블록 띠는 그대로 — 수식 자리표시자는 코드에 침범하지 않는다', () => {
		const h = renderLlm('식: $x_1$\n\n```py\ny = 2\n```', true);
		expect(h).toContain('katex');
		expect(h).toContain('<span class="llm-code-lang">py</span>');
		expect(h).toContain('data-llm-copy="y = 2"');
		expect(h).not.toContain('KXMATHPH');
	});
});
