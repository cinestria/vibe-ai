import { describe, expect, it } from 'vitest';
import { codeLangLabel, escapeHtml, findCopyButton, renderCodeBlock, COPY_ATTR, LANG_FALLBACK, LANG_MAX } from './code-copy';

describe('codeLangLabel', () => {
	it('첫 단어만 이름으로 — 나머지는 버린다', () => {
		expect(codeLangLabel('js')).toBe('js');
		expect(codeLangLabel('  python   title=a.py  ')).toBe('python');
		expect(codeLangLabel('c++')).toBe('c++');
	});
	it('없거나 공백뿐이면 «코드»', () => {
		expect(codeLangLabel('')).toBe(LANG_FALLBACK);
		expect(codeLangLabel('   ')).toBe(LANG_FALLBACK);
		expect(codeLangLabel('\t')).toBe(LANG_FALLBACK);
	});
	it('LANG_MAX 자로 자른다', () => {
		expect(codeLangLabel('x'.repeat(LANG_MAX * 2))).toHaveLength(LANG_MAX);
		expect(codeLangLabel('js ' + 'y'.repeat(40))).toBe('js');
	});
});

describe('escapeHtml', () => {
	it('marked 와 같은 글자(& < > " \')를 엔티티로', () => {
		expect(escapeHtml(`<a href="?x=1&y='2'">`)).toBe('&lt;a href=&quot;?x=1&amp;y=&#39;2&#39;&quot;&gt;');
	});
	it('special 글자가 없으면 그대로', () => {
		expect(escapeHtml('let a = 1;')).toBe('let a = 1;');
	});
});

describe('renderCodeBlock', () => {
	it('띠 = 언어 이름 + «복사» 버튼 — 버튼에는 원문 코드가 싣힌다', () => {
		const h = renderCodeBlock({ text: 'a < b && "c"', lang: 'js' });
		expect(h).toContain('llm-code-bar');
		expect(h).toContain('<span class="llm-code-lang">js</span>');
		expect(h).toContain(`<button type="button" class="llm-code-copy" ${COPY_ATTR}="a &lt; b &amp;&amp; &quot;c&quot;">복사</button>`);
		expect(h).toContain('<pre><code class="language-js">a &lt; b &amp;&amp; &quot;c&quot;\n</code></pre>');
	});
	it('언어 없으면 «코드» — 정보 문자열의 두 번째 단어는 이름에 쓰지 않는다', () => {
		expect(renderCodeBlock({ text: 'x' })).toContain(`<span class="llm-code-lang">${LANG_FALLBACK}</span>`);
		expect(renderCodeBlock({ text: 'x', lang: 'js title=a' })).toContain('<span class="llm-code-lang">js</span>');
		expect(renderCodeBlock({ text: 'x', lang: 'js title=a' })).toContain('class="language-js"');
	});
	it('언어 이름에 HTML 글자가 섞여도 escaped 로 나간다', () => {
		expect(renderCodeBlock({ text: 'x', lang: '<b>' })).toContain('&lt;b&gt;');
		expect(renderCodeBlock({ text: 'x', lang: '<b>' })).not.toContain('<b>');
	});
	it('이상한 언어 이름은 class 에 쓰지 않는다', () => {
		expect(renderCodeBlock({ text: 'x', lang: 'js/foo' })).not.toContain('class="language-');
	});
	it('빈 코드 — 본문 없이 버튼만', () => {
		const h = renderCodeBlock({ text: '' });
		expect(h).toContain('<code></code>');
		expect(h).toContain(`${COPY_ATTR}=""`);
	});
	it('끝 줄바꿈은 marked 기본과 같은 모양 — 하나만 남긴다', () => {
		expect(renderCodeBlock({ text: 'a' })).toContain('<code>a\n</code>');
		expect(renderCodeBlock({ text: 'a\n' })).toContain('<code>a\n</code>');
		expect(renderCodeBlock({ text: 'a\n\n' })).toContain('<code>a\n\n</code>');
	});
	it('escaped 토큰은 다시 이스케이프하지 않는다(marked 기본 동작)', () => {
		expect(renderCodeBlock({ text: 'a < b', escaped: true })).toContain('<code>a < b\n</code>');
	});
});

describe('findCopyButton', () => {
	it('closest 있는 대상만 찾고, 없으면 null', () => {
		const btn = { tag: 'button' } as unknown as HTMLElement;
		const found = { closest: (sel: string) => (sel === `[${COPY_ATTR}]` ? btn : null) };
		expect(findCopyButton(found)).toBe(btn);
		expect(findCopyButton({ closest: () => null })).toBeNull();
		expect(findCopyButton(null)).toBeNull();
		expect(findCopyButton({})).toBeNull();
		expect(findCopyButton('문자')).toBeNull();
	});
});