import { json } from '@sveltejs/kit';
import { listWiki, splitFrontmatter } from '#lib/server/wiki.ts';
import type { RequestHandler } from './$types';

// [WHY] 위키 전문 검색 색인 — 사이드바와 같은 목록(listWiki)의 제목 + 평문 본문. 클라이언트가 처음 검색할 때 한 번 받는다.
export const GET: RequestHandler = async () => {
	const out: { path: string; title: string; text: string }[] = [];
	for (const g of await listWiki())
		for (const it of g.items) {
			const text = splitFrontmatter(it.md)
				.body.replace(/```[\s\S]*?```/g, ' ')
				.replace(/[#>*`|[\]()]+/g, ' ')  // 식별자(client_ok · vibe-ai)는 그대로 — _ · - 는 지우지 않는다
				.replace(/\s+/g, ' ')
				.trim();
			out.push({ path: it.path, title: it.title, text });
		}
	return json(out);
};
