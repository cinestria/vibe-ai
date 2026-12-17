/** 입력창 «/» 목록 — 고르는 규칙(화면 = components/SlashMenu.svelte · 재료 = server/local-agent-skills.ts). */

export type SlashItem = { name: string; desc: string; kind: 'project' | 'builtin' };

/** 목록을 띄울 글인가 — «/» 로 시작하고 아직 빈칸(인자)이 없을 때만. 돌려주는 값 = «/» 뒤의 글(거르는 말) · 아니면 null. */
export function slashQuery(text: string): string | null {
	const m = /^\/(\S*)$/.exec(text);
	return m ? m[1] : null;
}

/** 거르기 — 이름(또는 `플러그인:` 뒤 이름)이 그 글로 시작하는 것 먼저, 다음에 이름에 들어 있는 것, 끝으로 설명에 들어 있는 것. 대소문자 안 가린다. */
export function filterSlash(items: SlashItem[], q: string): SlashItem[] {
	const s = q.toLowerCase();
	if (!s) return items;
	const head: SlashItem[] = [];
	const mid: SlashItem[] = [];
	const tail: SlashItem[] = [];
	for (const it of items) {
		const n = it.name.toLowerCase();
		const short = n.slice(n.indexOf(':') + 1);
		if (n.startsWith(s) || short.startsWith(s)) head.push(it);
		else if (n.includes(s)) mid.push(it);
		else if (it.desc.toLowerCase().includes(s)) tail.push(it);
	}
	return [...head, ...mid, ...tail];
}
