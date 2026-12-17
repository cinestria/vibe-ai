<script lang="ts">
	// [WHY 2026-12-12] ChatV2 = Open WebUI(별도 프로세스 · 127.0.0.1:5200)를 iframe 으로 — 떠 있지 않으면 띄우는 법을 보여 주고 5초마다 다시 본다.
	import { invalidate } from '$app/navigation';
	import { onMount } from 'svelte';
	import { hostName } from '#lib/host-names.svelte.ts';

	let { data } = $props();
	let src = $state('');

	onMount(() => {
		src = `${location.protocol}//${location.hostname}:${data.port}/`;
		const t = setInterval(() => !data.up && invalidate('app:chatv2'), 5000);
		return () => clearInterval(t);
	});
</script>

<svelte:head><title>ChatV2 · vibe-ai</title></svelte:head>

{#if data.up && src}
	<iframe class="owui" {src} title="Open WebUI" allow="clipboard-read; clipboard-write; microphone"></iframe>
{:else}
	<div class="down">
		<h2>ChatV2 — Open WebUI 가 떠 있지 않다</h2>
		<p>
			맥에서 <code>bin/run-open-webui.command</code> 를 더블클릭해 띄운다(터미널 창이 열리고 처음엔 준비에 1~2분).
			뜨면 이 화면이 저절로 바뀐다.
		</p>
		<p class="dim">
			주소 127.0.0.1:{data.port} · 모델 = 관문의 <code>/auto/v1</code>({hostName('gpu1')}·{hostName('gpu2')} 중 덜 바쁜 Basalt) · 로그인 없음(이 맥에서만 열림)
		</p>
	</div>
{/if}

<style>
	.owui {
		display: block;
		width: 100%;
		height: 100%;
		border: 0;
		background: var(--bg-primary);
	}
	.down {
		max-width: 640px;
		margin: 4rem auto;
		padding: 0 1rem;
		line-height: 1.6;
	}
	.down code {
		background: var(--bg-secondary, #f3f4f6);
		padding: 0.05rem 0.35rem;
		border-radius: 4px;
	}
	.dim {
		color: var(--text-secondary);
		font-size: 0.9rem;
	}
</style>
