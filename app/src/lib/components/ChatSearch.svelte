<script lang="ts">
	// [WHY 2026-12-12] Chat 사이드바 대화 검색 칸(사용자: Chat 다듬기 4/4) — 디바운스: 잠깐 멈출 때(300ms) 다듬긴 글자를 한 번 부른다.
	//   서버 훑기는 무겁다(대화 json 을 상한 안에서 읽음) ⇒ 글자마다가 아니라 멈춘 뒤. 빈 값이면 페이지가 전체 목록으로 돌린다.
	//   결과 미리보기(일치 곳 앞뒤 한 줄 · 흐리게)는 페이지의 목록이 그린다(hits).
	let { onsearch }: { onsearch: (q: string) => void } = $props();
	let q = $state('');
	let timer: ReturnType<typeof setTimeout> | undefined;

	function input() {
		clearTimeout(timer);
		timer = setTimeout(() => onsearch(q.trim()), 300);
	}

	$effect(() => () => clearTimeout(timer));
</script>

<input
	type="search"
	bind:value={q}
	oninput={input}
	placeholder="대화 검색 · 제목·본문"
	aria-label="대화 검색"
/>

<style>
	input {
		width: 100%;
		padding: 7px 10px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-secondary);
		color: var(--text-primary);
		font: inherit;
		font-size: 0.82rem;
	}
	input:focus {
		outline: none;
		border-color: var(--accent, #2563eb);
	}
</style>