<script lang="ts">
	// [WHY 2026-12-09] Chat(/llm) · Code(/agent) 상단 막대 = 한 컴포넌트(사용자 «Code 도 Chat 처럼 동일한 헤더를»).
	//   왼쪽 = 제목 + 상태 줄 · 오른쪽 = 조작/행동. 화면별 내용은 snippet 으로 받는다 — 헤더 형태는 두 탭이 항상 같다.
	import type { Snippet } from 'svelte';
	let { title, status, controls }: { title: string; status?: Snippet; controls?: Snippet } = $props();
</script>

<header class="bar">
	<div class="title-row">
		<h1>{title}</h1>
		{#if status}
			<div class="status">{@render status()}</div>
		{/if}
	</div>
	{#if controls}
		<div class="controls">{@render controls()}</div>
	{/if}
</header>

<style>
	.bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 16px;
		padding: 12px 24px;
		border-bottom: 1px solid var(--border-color);
		background: var(--bg-primary);
	}
	.title-row {
		display: flex;
		align-items: baseline;
		gap: 14px;
		flex-wrap: wrap;
		min-width: 0;
	}
	h1 {
		font-size: 1.15rem;
		margin: 0;
	}
	.status {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 0.8rem;
		color: var(--text-secondary);
		flex-wrap: wrap;
	}
	.controls {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
	}
	@media (max-width: 860px) {
		.bar {
			padding-left: 14px;
			padding-right: 14px;
		}
	}
</style>