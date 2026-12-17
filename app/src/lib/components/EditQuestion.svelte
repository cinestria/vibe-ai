<script lang="ts">
	// [WHY 2026-12-12] user 메시지 «고치기» — 그 자리에서 질문을 고치는 상자(«보내기» · «취소» · Enter/ESC). Chat 다듬기 3/4.
	//   보내면 페이지가 그 메시지 뒤의 대화를 모두 자르고 고친 질문으로 다시 요청한다(보내기 같은 길 · ask).
	//   판정(빈 글 guard)은 `#lib/llm-edit` 순수 함수(시험 있음) — 그림 첨부는 그대로 둔다(사용자): 썸네일은 위에 남고 글만 고친다.
	import { onMount, untrack } from 'svelte';
	import { imgSrc } from '#lib/image-attach.svelte.ts';
	import { canResendEdit } from '#lib/llm-edit.ts';

	let { text, images, busy, onsend, oncancel }: {
		text: string;
		images?: string[];
		busy: boolean;
		onsend: (text: string) => void;
		oncancel: () => void;
	} = $props();

	// 처음 값만 쓴다(고치는 동안 원문이 바뀌어도 쓰던 글을 덮지 않는다) — untrack 으로 그 뜻을 밝힌다.
	let draft = $state(untrack(() => text));
	let el: HTMLTextAreaElement | undefined = $state();

	onMount(() => el?.focus());

	function submit() {
		if (busy || !canResendEdit(draft, images)) return;
		onsend(draft.trim());
	}

	function key(e: KeyboardEvent) {
		// 보내기와 같은 약속: Enter 보내기 · Shift+Enter 줄바꿈(한글 조합 중 Enter 는 글자 확정일 뿐) · ESC 취소.
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			e.preventDefault();
			submit();
		} else if (e.key === 'Escape' && !e.isComposing) {
			e.preventDefault();
			oncancel();
		}
	}
</script>

<div class="qedit">
	{#if images?.length}
		<div class="imgs">
			{#each images as ref, k (k)}<a href={imgSrc(ref)} target="_blank" rel="noopener"><img src={imgSrc(ref)} alt="첨부 이미지 {k + 1}" /></a>{/each}
		</div>
	{/if}
	<textarea
		bind:this={el}
		bind:value={draft}
		onkeydown={key}
		rows="3"
		placeholder="고친 질문… (Enter 보내기 · Shift+Enter 줄바꿈 · ESC 취소)"
	></textarea>
	<div class="btns">
		<button type="button" class="cancel" onclick={oncancel}>취소</button>
		<button type="button" class="send" disabled={busy || !canResendEdit(draft, images)} onclick={submit}>보내기</button>
	</div>
</div>

<style>
	/* 말풍선(파랑) 자리에 두는 편집 상자 — 보내기 입력창과 같은 약속, 모양은 말풍선 각을 그대로 따른다. */
	.qedit {
		max-width: 78%;
		display: flex;
		flex-direction: column;
		gap: 6px;
		background: var(--bg-primary);
		border: 1px solid var(--accent, #2563eb);
		border-radius: 16px 16px 4px 16px;
		padding: 8px 12px;
	}
	.imgs {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.imgs img {
		display: block;
		max-height: 120px;
		max-width: 100%;
		border-radius: 8px;
	}
	textarea {
		border: 0;
		outline: none;
		background: transparent;
		color: var(--text-primary);
		font: inherit;
		font-size: 0.95rem;
		line-height: 1.5;
		resize: none;
		min-height: 44px;
		padding: 2px 0;
	}
	.btns {
		display: flex;
		justify-content: flex-end;
		gap: 6px;
	}
	.btns button {
		padding: 4px 12px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-secondary);
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.8rem;
		font-weight: 600;
		cursor: pointer;
	}
	.btns .send {
		background: var(--accent, #2563eb);
		border-color: var(--accent, #2563eb);
		color: #fff;
	}
	.btns button:disabled {
		opacity: 0.45;
		cursor: default;
	}
</style>