// [WHY 2026-12-12] 사용자 «vibe-ai 에도 위키페이지 만들어줘» — 이 저장소 docs/wiki/*.md 를 웹 앱에서 읽는다.
//   먼저 있던 다른 웹 앱 /wiki 의 모양(marked · mermaid 는 클라이언트)을 그대로 옮기되, 그룹은 둘(위키 · 노트)뿐이다.
//   사이드바와 검색 색인이 같은 목록(WIKI_GROUPS)을 본다 — 옛 앱에서 두 목록이 따로 놀아 검색 누락이 났던 것을 피한다.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// 웹 앱은 app/ 에서 돈다(npm --prefix app run dev · 데몬도 고정 판의 app/) ⇒ 위키 = ../docs/wiki
export const WIKI_DIR = join(process.cwd(), '..', 'docs', 'wiki');

export const WIKI_GROUPS: { label: string; dir: string; lead?: string[]; reverse?: boolean }[] = [
	{ label: '📚 위키', dir: '', lead: ['README', 'RUNTIME', 'GATE', 'USAGE', 'SAFETY', 'OPERATIONS', 'TRIED', 'SKILL'] },
	// [WHY 2026-12-12] 사용자 «vibe-ai 에도 /digest-archive-notes 스킬을 만들어줘» — 노트를 접는 digest 층과 얼린 선반(notes/legacy)이 생겼다.
	//   readdir 가 재귀가 아니라 하위 폴더는 그룹으로 따로 단다(폴더가 없으면 그 그룹은 빠진다).
	{ label: '🗜 압축본', dir: 'digest', lead: ['README'] },
	// 노트 이름 = <id>-<날짜>-… — 날짜 최신이 위로
	{ label: '🗒 노트', dir: 'notes', reverse: true },
	{ label: '🧊 얼린 노트', dir: 'notes/legacy', reverse: true }
];

export interface WikiItem {
	path: string; // 위키 기준 슬러그(.md 없음)
	title: string;
}

export function splitFrontmatter(md: string): { body: string; fm: Record<string, string> } {
	const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
	if (!m) return { body: md, fm: {} };
	const fm: Record<string, string> = {};
	for (const line of m[1].split(/\r?\n/)) {
		const kv = line.match(/^([A-Za-z_]+):\s*(.+)$/);
		if (kv) fm[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
	}
	return { body: md.slice(m[0].length), fm };
}

export function headingOf(md: string, fallback: string): string {
	const { body, fm } = splitFrontmatter(md);
	const m = body.match(/^#{1,2}\s+(.+)$/m);
	return m ? m[1].trim() : fm.name || fallback;
}

const noteDate = (n: string) => n.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '';

/** 그룹별 문서 목록 — 파일 이름과 본문(제목·검색용) */
export async function listWiki(): Promise<{ label: string; items: (WikiItem & { md: string })[] }[]> {
	const out: { label: string; items: (WikiItem & { md: string })[] }[] = [];
	for (const g of WIKI_GROUPS) {
		let names: string[];
		try {
			names = (await readdir(join(WIKI_DIR, g.dir), { withFileTypes: true }))
				.filter((e) => e.isFile() && e.name.endsWith('.md'))
				.map((e) => e.name.replace(/\.md$/, ''));
		} catch {
			continue;
		}
		const lead = g.lead ?? [];
		const idx = (n: string) => (lead.indexOf(n) < 0 ? lead.length : lead.indexOf(n));
		names.sort((a, b) =>
			g.reverse ? noteDate(b).localeCompare(noteDate(a)) || a.localeCompare(b) : idx(a) - idx(b) || a.localeCompare(b)
		);
		const items = [];
		for (const n of names) {
			const md = await readFile(join(WIKI_DIR, g.dir, n + '.md'), 'utf8');
			const path = (g.dir ? g.dir + '/' : '') + n;
			items.push({ path, md, title: path === 'README' ? '개요' : headingOf(md, n) });
		}
		if (items.length) out.push({ label: g.label, items });
	}
	return out;
}
