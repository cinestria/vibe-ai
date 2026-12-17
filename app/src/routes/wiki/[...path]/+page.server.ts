import { error } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { Marked } from 'marked';
import { headingOf, listWiki, splitFrontmatter, WIKI_DIR } from '#lib/server/wiki.ts';
import type { PageServerLoad } from './$types';

// [WHY] 위키 문서를 서버에서 marked 로 그린다. mermaid 블록은 <pre class="mermaid"> 로 내보내 클라이언트가 그린다.
const md = new Marked({ gfm: true });
md.use({
	renderer: {
		code({ text, lang }: { text: string; lang?: string }) {
			if ((lang || '').trim() === 'mermaid') return `<pre class="mermaid">${text}</pre>`;
			return false as unknown as string;
		}
	}
});

export const load: PageServerLoad = async ({ params }) => {
	const groups = (await listWiki()).map((g) => ({ label: g.label, items: g.items.map(({ path, title }) => ({ path, title })) }));

	const cur = (params.path || 'README').replace(/\/$/, '');
	if (cur.includes('..') || cur.startsWith('/')) throw error(400, '잘못된 경로');
	let src: string;
	try {
		src = await readFile(join(WIKI_DIR, `${cur}.md`), 'utf8');
	} catch {
		throw error(404, `위키 문서 없음: ${cur}`);
	}
	const { body, fm } = splitFrontmatter(src);
	const title = cur === 'README' ? 'vibe-ai 위키' : headingOf(src, cur);
	const header = !/^#{1,2}\s+/m.test(body) && fm.name ? `# ${fm.name}\n\n${fm.description ? `> ${fm.description}\n\n` : ''}` : '';
	let html = (await md.parse(header + body)) as string;

	// 문서 안 .md 상대 링크 → /wiki/<경로>. 위키 밖(소스 코드 등)과 외부 주소는 그대로.
	const curDir = posix.dirname(cur);
	html = html.replace(/href="([^"#]+)\.md(#[^"]*)?"/g, (whole, p: string, anchor = '') => {
		if (/^https?:|^\//.test(p)) return whole;
		const target = posix.normalize(posix.join(curDir === '.' ? '' : curDir, p));
		if (target.startsWith('..')) return whole;
		return `href="/wiki/${target === 'README' ? '' : target}${anchor}"`.replace('/wiki/#', '/wiki#');
	});
	// 폴더 링크(notes/) → 그 폴더 첫 문서 대신 위키 첫 화면
	html = html.replace(/href="notes\/"/g, 'href="/wiki"');

	return { groups, current: cur, title, html };
};
