<script lang="ts">
	// [WHY 2026-12-09] 입력창 위 첨부 미리보기(✕ 로 빼기) — Chat(/llm)·Code(/agent) 공용. 상태 = `#lib/image-attach.svelte`.
	import { imgSrc, type ImageAttacher } from '#lib/image-attach.svelte.ts';
	let { att }: { att: ImageAttacher } = $props();
</script>

{#if att.refs.length || att.pending || att.err}
	<div class="attach">
		{#each att.refs as ref, k (k)}
			<div class="thumb">
				<img src={imgSrc(ref)} alt="첨부 {k + 1}" />
				<button type="button" onclick={() => att.remove(k)} aria-label="첨부 빼기" title="빼기">✕</button>
			</div>
		{/each}
		{#if att.pending}<span class="small muted">올리는 중… {att.pending}장</span>{/if}
		{#if att.err}<span class="small err">{att.err}</span>{/if}
	</div>
{/if}

<style>
	.attach {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding-top: 2px;
	}
	.thumb {
		position: relative;
	}
	.thumb img {
		display: block;
		height: 64px;
		max-width: 120px;
		object-fit: cover;
		border-radius: 8px;
		border: 1px solid var(--border-color);
	}
	.thumb button {
		position: absolute;
		top: -6px;
		right: -6px;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		border: 0;
		background: #111;
		color: #fff;
		font-size: 0.65rem;
		cursor: pointer;
		line-height: 20px;
		padding: 0;
	}
	.small {
		font-size: 0.8rem;
	}
	.muted {
		color: var(--text-secondary);
	}
	.err {
		color: #e5484d;
	}
</style>
