<script lang="ts">
	// [WHY] 위키 뷰어(먼저 있던 다른 웹 앱 /wiki 를 옮겨 옴 — 사용자 «vibe-ai 에도 위키페이지») 좌측 그룹 사이드바 + 우측 본문(서버가 marked로 렌더).
	//   Mermaid 블록(<pre class="mermaid">)은 페이지/네비 변경마다 클라이언트서 mermaid.run()으로 그림 렌더.
	import { afterNavigate, goto } from "$app/navigation";
	import { tick } from "svelte";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();
	let contentEl: HTMLElement | undefined = $state();

	// ── 위키 전문 검색 ──────────────────────────────────────────────
	// [WHY] 최초 검색 시 /wiki/search-index(전 페이지 평문)를 1회 fetch→메모리 인덱스로 즉시 필터.
	//   서버 왕복 없이 제목/본문 매칭 + 스니펫 하이라이트. 키보드(↑↓/Enter/Esc) 네비 지원.
	interface IndexEntry { path: string; title: string; text: string }
	interface Hit { path: string; title: string; snippet: string; score: number }

	let query = $state("");
	let index: IndexEntry[] | null = $state(null);
	let loading = $state(false);
	let active = $state(0);
	let searchEl: HTMLInputElement | undefined = $state();

	async function ensureIndex() {
		if (index || loading) return;
		loading = true;
		try {
			const r = await fetch("/wiki/search-index");
			index = (await r.json()) as IndexEntry[];
		} catch (e) {
			console.warn("search index:", e);
			index = [];
		} finally {
			loading = false;
		}
	}

	function escapeHtml(s: string): string {
		return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] as string);
	}

	// 매칭 위치 주변 텍스트를 잘라 검색어를 <mark>로 감싼 스니펫 생성
	function makeSnippet(text: string, q: string): string {
		const lc = text.toLowerCase();
		const i = lc.indexOf(q);
		if (i < 0) return escapeHtml(text.slice(0, 90)) + (text.length > 90 ? "…" : "");
		const start = Math.max(0, i - 35);
		const end = Math.min(text.length, i + q.length + 55);
		const pre = (start > 0 ? "…" : "") + text.slice(start, i);
		const hit = text.slice(i, i + q.length);
		const post = text.slice(i + q.length, end) + (end < text.length ? "…" : "");
		return escapeHtml(pre) + "<mark>" + escapeHtml(hit) + "</mark>" + escapeHtml(post);
	}

	const results = $derived.by<Hit[]>(() => {
		const q = query.trim().toLowerCase();
		if (!q || !index) return [];
		const hits: Hit[] = [];
		for (const e of index) {
			const tl = e.title.toLowerCase();
			const bl = e.text.toLowerCase();
			const inTitle = tl.includes(q);
			const inBody = bl.includes(q);
			if (!inTitle && !inBody) continue;
			// 제목 매칭 가중, 본문은 출현 횟수 반영
			let score = inTitle ? 1000 - tl.indexOf(q) : 0;
			if (inBody) score += (bl.split(q).length - 1);
			hits.push({ path: e.path, title: e.title, snippet: makeSnippet(e.text, q), score });
		}
		hits.sort((a, b) => b.score - a.score);
		return hits.slice(0, 30);
	});

	// query 변경 시 활성 인덱스 리셋(참조로 반응성 트리거)
	$effect(() => { query; active = 0; });

	function go(path: string) {
		query = "";
		goto(path === "README" ? "/wiki" : `/wiki/${path}`);
	}

	function onSearchKey(e: KeyboardEvent) {
		if (e.key === "Escape") { query = ""; searchEl?.blur(); return; }
		if (!results.length) return;
		if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % results.length; }
		else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + results.length) % results.length; }
		else if (e.key === "Enter") { e.preventDefault(); go(results[active].path); }
	}

	async function renderMermaid() {
		await tick();
		if (!contentEl) return;
		const blocks = contentEl.querySelectorAll<HTMLElement>("pre.mermaid:not([data-done])");
		if (!blocks.length) return;
		const { default: mermaid } = await import("mermaid");
		const dark = document.documentElement.classList.contains("dark");
		mermaid.initialize({ startOnLoad: false, theme: dark ? "dark" : "default", securityLevel: "loose" });
		// [WHY] 2026-08-26: 블록을 **하나씩** 그린다. 한 벌(`run({nodes: blocks})`)로 부르면
		//   ① 첫 실패가 던져 나머지 블록이 아예 안 그려지고 ② 실패한 블록은 mermaid 가 «폭탄 그림
		//   Syntax error in text»으로 innerHTML 을 덮어써 **원인도 원문도 사라진다**(문법이 멀쩡한데
		//   dev 의존성 청크 로드 실패 같은 이유로도 같은 그림이 뜬다 = 오진 유도).
		//   ⇒ 실패한 블록만 «에러 문구 + 원문»으로 되돌린다. 진단은 시끄러워야 한다.
		for (const b of blocks) {
			const src = b.textContent ?? "";
			b.setAttribute("data-done", "");
			try {
				await mermaid.run({ nodes: [b] });
			} catch (e) {
				const msg = (e as { str?: string; message?: string })?.str
					?? (e as Error)?.message ?? String(e);
				console.warn("mermaid render:", msg, src.slice(0, 120));
				b.removeAttribute("data-processed");
				b.classList.add("mermaid-failed");
				b.textContent = `⚠ 다이어그램 렌더 실패: ${msg}\n\n${src}`;
			}
		}
	}

	// 페이지 진입/네비게이션마다(본문 교체 후) 렌더
	$effect(() => {
		data.current; // 의존성: 페이지 바뀌면 재실행
		renderMermaid();
	});
	afterNavigate(() => renderMermaid());
</script>

<svelte:head>
	<title>{data.title} — vibe-ai 위키</title>
</svelte:head>

<div class="wiki">
	<nav class="toc">
		<div class="toc-head">🗺️ 위키</div>

		<div class="search">
			<input
				bind:this={searchEl}
				bind:value={query}
				onfocus={ensureIndex}
				onkeydown={onSearchKey}
				type="search"
				placeholder="위키 검색…"
				aria-label="위키 검색"
			/>
			{#if query.trim()}
				<div class="results">
					{#if loading && !index}
						<div class="res-empty">인덱스 로딩…</div>
					{:else if results.length === 0}
						<div class="res-empty">결과 없음</div>
					{:else}
						{#each results as r, i}
							<button
								type="button"
								class="res"
								class:active={i === active}
								onmouseenter={() => (active = i)}
								onclick={() => go(r.path)}
							>
								<span class="res-title">{r.title}</span>
								<!-- eslint-disable-next-line svelte/no-at-html-tags -->
								<span class="res-snip">{@html r.snippet}</span>
							</button>
						{/each}
					{/if}
				</div>
			{/if}
		</div>

		{#each data.groups as g}
			<div class="group">
				<div class="group-label">{g.label}</div>
				<ul>
					{#each g.items as it}
						<li>
								<a
									href={it.path === "README" ? "/wiki" : `/wiki/${it.path}`}
									class:active={it.path === data.current}
								>{it.title}</a>
						</li>
					{/each}
				</ul>
			</div>
		{/each}
	</nav>

	<main class="content" bind:this={contentEl}>
		<!-- eslint-disable-next-line svelte/no-at-html-tags -->
		{@html data.html}
	</main>
</div>

<style>
	/* [WHY] 단일 스크롤 모델: 바깥 main.content만 스크롤하고 toc는 sticky로 고정.
	   (내부 overflow 중첩 → 이중 스크롤바 문제 회피) */
	.wiki {
		display: flex;
		gap: 1.5rem;
		align-items: flex-start;
	}
	.toc {
		position: sticky;
		top: 0;
		flex: 0 0 240px;
		max-height: calc(100vh - 60px);
		overflow-y: auto;
		padding: 1rem 0.5rem 2rem 1rem;
		border-right: 1px solid rgba(127, 127, 127, 0.2);
		font-size: 0.85rem;
	}
	.toc-head {
		font-weight: 700;
		font-size: 1rem;
		margin-bottom: 0.75rem;
	}
	.search { position: relative; margin-bottom: 1rem; }
	.search input {
		width: 100%;
		box-sizing: border-box;
		padding: 6px 9px;
		border: 1px solid rgba(127, 127, 127, 0.3);
		border-radius: 6px;
		background: rgba(127, 127, 127, 0.08);
		color: inherit;
		font-size: 0.82rem;
		outline: none;
	}
	.search input:focus { border-color: #6366f1; }
	.results {
		position: absolute;
		z-index: 20;
		top: calc(100% + 4px);
		left: 0;
		right: 0;
		max-height: 60vh;
		overflow-y: auto;
		background: var(--bg-primary, #1b1e27);
		border: 1px solid var(--border-color, rgba(127, 127, 127, 0.3));
		border-radius: 8px;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
	}
	.res-empty { padding: 10px 12px; opacity: 0.6; font-size: 0.8rem; }
	.res {
		display: block;
		width: 100%;
		text-align: left;
		background: none;
		border: none;
		border-bottom: 1px solid rgba(127, 127, 127, 0.12);
		padding: 7px 10px;
		color: inherit;
		cursor: pointer;
	}
	.res:last-child { border-bottom: none; }
	.res.active { background: rgba(99, 102, 241, 0.18); }
	.res-title { display: block; font-weight: 600; font-size: 0.8rem; }
	.res-snip {
		display: block;
		font-size: 0.72rem;
		opacity: 0.7;
		margin-top: 2px;
		line-height: 1.35;
	}
	.res-snip :global(mark) {
		background: rgba(250, 204, 21, 0.35);
		color: inherit;
		border-radius: 2px;
		padding: 0 1px;
	}
	.group { margin-bottom: 0.85rem; }
	.group-label {
		font-size: 0.72rem;
		text-transform: uppercase;
		opacity: 0.55;
		letter-spacing: 0.03em;
		margin: 0 0 0.25rem 0.25rem;
	}
	.toc ul { list-style: none; margin: 0; padding: 0; }
	.toc li a {
		display: block;
		padding: 4px 8px;
		border-radius: 5px;
		color: inherit;
		text-decoration: none;
		opacity: 0.8;
	}
	.toc li a:hover { background: rgba(127, 127, 127, 0.12); opacity: 1; }
	.toc li a.active {
		background: rgba(99, 102, 241, 0.18);
		opacity: 1;
		font-weight: 600;
	}
	.content {
		flex: 1 1 auto;
		min-width: 0;
		padding: 1rem 2rem 4rem;
		line-height: 1.6;
	}
	.content :global(h1) {
		font-size: 1.6rem;
		margin: 0.5rem 0 1rem;
		padding-bottom: 0.4rem;
		border-bottom: 2px solid rgba(127, 127, 127, 0.25);
	}
	.content :global(h2) { font-size: 1.25rem; margin: 1.5rem 0 0.75rem; }
	.content :global(h3) { font-size: 1.05rem; margin: 1.25rem 0 0.5rem; }
	.content :global(table) {
		border-collapse: collapse;
		width: 100%;
		margin: 0.75rem 0;
		font-size: 0.85rem;
	}
	.content :global(th),
	.content :global(td) {
		border: 1px solid rgba(127, 127, 127, 0.25);
		padding: 5px 9px;
		text-align: left;
		vertical-align: top;
	}
	.content :global(th) { background: rgba(127, 127, 127, 0.1); }
	.content :global(code) {
		background: rgba(127, 127, 127, 0.15);
		padding: 1px 5px;
		border-radius: 4px;
		font-size: 0.9em;
	}
	.content :global(pre) {
		background: rgba(127, 127, 127, 0.12);
		padding: 0.75rem;
		border-radius: 6px;
		overflow-x: auto;
	}
	.content :global(pre.mermaid) {
		background: transparent;
		text-align: center;
	}
	/* [WHY] 렌더 실패 블록은 «조용한 폭탄 그림» 대신 사유 + 원문을 그대로 보여준다. */
	.content :global(pre.mermaid.mermaid-failed) {
		background: rgba(239, 68, 68, 0.08);
		border: 1px solid rgba(239, 68, 68, 0.45);
		text-align: left;
		white-space: pre-wrap;
	}
	.content :global(a) { color: #6366f1; }
	.content :global(blockquote) {
		border-left: 3px solid rgba(127, 127, 127, 0.4);
		margin: 0.75rem 0;
		padding: 0.25rem 0 0.25rem 1rem;
		opacity: 0.9;
	}
</style>
