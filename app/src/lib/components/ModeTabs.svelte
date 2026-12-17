<script lang="ts">
	// [WHY 2026-12-09] 한 메뉴 아래 두 화면을 오가는 탭 줄(Claude 의 Chat/Code 같은 모양) — 이미지(생성|번역). (Chat|Code 는 2026-12-11 머리 줄 메뉴로 옮겨 걷음.)
	//   각 화면이 자기 왼쪽 위에 같은 줄을 둔다. 어느 탭이 켜졌는지는 주소가 정한다.
	import { page } from '$app/state';
	type Tab = { href: string; label: string; prefix: string };
	let { tabs }: { tabs: Tab[] } = $props();
	// 가장 긴 접두어가 이긴다(/image/translate 가 /image 보다 먼저)
	let cur = $derived(
		[...tabs].sort((a, b) => b.prefix.length - a.prefix.length).find((t) => page.url.pathname.startsWith(t.prefix))?.href
	);
</script>

<nav class="mtabs">
	{#each tabs as t (t.href)}
		<a href={t.href} class:on={cur === t.href} aria-current={cur === t.href ? 'page' : undefined}>{t.label}</a>
	{/each}
</nav>

<style>
	.mtabs {
		display: flex;
		gap: 2px;
		padding: 3px;
		border-radius: 9px;
		background: var(--bg-secondary, rgba(127, 127, 127, 0.12));
		border: 1px solid var(--border-color);
	}
	.mtabs a {
		flex: 1;
		text-align: center;
		padding: 6px 0;
		border-radius: 7px;
		font-size: 0.9rem;
		font-weight: 600;
		color: var(--text-secondary);
		text-decoration: none;
	}
	.mtabs a:hover {
		color: inherit;
	}
	.mtabs a.on {
		background: var(--accent, #2563eb);
		color: #fff;
	}
</style>
