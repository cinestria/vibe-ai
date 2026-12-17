<script lang="ts">
	// [WHY 2026-12-09] 📎 이미지 첨부 버튼 + 숨은 파일 고르기 — Chat(/llm)·Code(/agent) 공용. 상태 = `#lib/image-attach.svelte`.
	//   [WHY 2026-12-12] round = 입력 카드의 동그란 «+» 모양(Open WebUI) — Chat · Code 입력창 공용.
	import type { ImageAttacher } from '#lib/image-attach.svelte.ts';
	let { att, disabled = false, round = false }: { att: ImageAttacher; disabled?: boolean; round?: boolean } = $props();
	let fileEl: HTMLInputElement | undefined = $state();
</script>

<button type="button" class="clip" class:round onclick={() => fileEl?.click()} {disabled} title="이미지 첨부 (붙여넣기 · 끌어다 놓기도 됨)" aria-label="이미지 첨부">{round ? '+' : '📎'}</button>
<input
	bind:this={fileEl}
	type="file"
	accept="image/*"
	multiple
	hidden
	onchange={(e) => {
		const el = e.currentTarget as HTMLInputElement;
		if (el.files) att.add([...el.files]);
		el.value = '';
	}}
/>

<style>
	.clip {
		padding: 8px 10px;
		border-radius: 9px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		cursor: pointer;
		font: inherit;
		font-size: 1rem;
		line-height: 1.2;
	}
	.clip:disabled {
		opacity: 0.45;
		cursor: default;
	}
	/* 동그란 «+»(Chat 입력 카드 아래줄) — 테두리 없는 얇은 원, 누르면 옅은 면. */
	.clip.round {
		width: 34px;
		height: 34px;
		padding: 0;
		border-radius: 50%;
		border-color: transparent;
		background: transparent;
		color: var(--text-secondary);
		font-size: 1.3rem;
		line-height: 1;
		display: grid;
		place-items: center;
	}
	.clip.round:hover:not(:disabled) {
		background: color-mix(in srgb, var(--text-primary) 8%, transparent);
		color: var(--text-primary);
	}
</style>
