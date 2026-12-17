<script lang="ts">
	// [WHY 2026-12-12] Chat 메시지 입력창 — 하나의 둥근 카드(Open WebUI 모양 · 사용자 «이 부분도 V2 처럼 디자인 깔끔하게», Chat 다듬기 5/5).
	//   카드 = 글칸(자동 높이 1줄~약 10줄 · 그 뒤 스크롤) + 첨부 썸네일(글칸 위) + 아래 한 줄(왼쪽 ＋ 첨부 · 오른쪽 동그란 보내기/■ 중지).
	//   동작은 예전과 그대로: Enter 보내기 · Shift+Enter 줄바꿈(한글 조합 중 Enter 는 글자 확정) · 붙여넣기 · 끌어다 놓기(테두리 강조) —
	//   보내기/중지 판단은 페이지가 정한다(sendDisabled · send · stop). 글칸 요소는 bindable inputEl 로 페이지에 준다(보낸 뒤·대화 열 때 포커스).
	import AttachButton from '#lib/components/AttachButton.svelte';
	import AttachThumbs from '#lib/components/AttachThumbs.svelte';
	import type { ImageAttacher } from '#lib/image-attach.svelte.ts';
	import { hostName } from '#lib/host-names.svelte.ts';

	let {
		att,
		input = $bindable(''),
		inputEl = $bindable<HTMLTextAreaElement | undefined>(),
		busy,
		connected,
		visionOn,
		sendDisabled,
		onsend,
		onstop
	}: {
		att: ImageAttacher;
		input: string;
		inputEl: HTMLTextAreaElement | undefined;
		busy: boolean;
		connected: boolean;
		visionOn: boolean;
		sendDisabled: boolean;
		onsend: () => void;
		onstop: () => void;
	} = $props();

	function onKey(e: KeyboardEvent) {
		// 한글 조합 중 Enter 는 글자 확정일 뿐이다 — 보내지 않는다.
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			e.preventDefault();
			onsend();
		}
	}
</script>

<form
	class="composer"
	onsubmit={(e) => {
		e.preventDefault();
		onsend();
	}}
>
	<div
		class="card"
		class:drag={att.dragOver}
		role="group"
		ondragover={att.onDragOver}
		ondragleave={att.onDragLeave}
		ondrop={att.onDrop}
	>
		<AttachThumbs {att} />
		<textarea
			bind:this={inputEl}
			bind:value={input}
			onkeydown={onKey}
			onpaste={att.onPaste}
			rows="2"
			placeholder={connected ? '메시지 보내기' : `${hostName('gpu1')} 연결을 기다리는 중`}
			disabled={!connected}
		></textarea>
		<div class="actions">
			{#if visionOn}
				<AttachButton {att} disabled={busy} round />
			{/if}
			{#if busy}
				<button type="button" class="round stop" onclick={onstop} title="중지" aria-label="중지">■</button>
			{:else}
				<button type="submit" class="round send" disabled={sendDisabled} title="보내기" aria-label="메시지 보내기">↑</button>
			{/if}
		</div>
	</div>
</form>

<style>
	.composer {
		padding: 10px 24px 18px;
	}
	/* 하나의 둥근 카드 — 대화 목록과 같은 칼럼 너비 · 얇은 테두리 · 아주 옅은 그림자 · 화면 배경과 구분되는 면.
		포커스 때 테두리만 살짝 진해지고(굵은 파란 링 없음) · 끌어다 놓기 위에서는 테두리가 강조된다(accent). */
	.card {
		width: 100%;
		max-width: 860px;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: 6px;
		background: var(--bg-primary);
		border: 1px solid var(--border-color);
		border-radius: 24px;
		padding: 10px 14px;
		box-shadow: 0 1px 6px rgba(0, 0, 0, 0.05);
	}
	.card:focus-within {
		border-color: color-mix(in srgb, var(--text-secondary) 45%, var(--border-color));
	}
	.card.drag {
		border-color: var(--accent, #2563eb);
		background: color-mix(in srgb, var(--accent, #2563eb) 6%, var(--bg-primary));
	}
	/* 글칸 — 카드 너비 꽉 · 테두리·배경 없음 · 내용에 따라 1줄~약 10줄, 그 뒤엔 스크롤(field-sizing 은 지금처럼). */
	textarea {
		width: 100%;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--text-primary);
		font: inherit;
		font-size: 0.95rem;
		line-height: 1.5;
		resize: none;
		min-height: 1.5em;
		max-height: 14.25rem;
		padding: 2px 0;
		field-sizing: content;
	}
	/* 아래 한 줄 — 왼쪽 ＋(이미지 안내는 버튼 title) · 오른쪽 동그란 보내기/중지(같은 자리). */
	.actions {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.actions > :last-child {
		margin-left: auto;
	}
	.round {
		width: 34px;
		height: 34px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		display: grid;
		place-items: center;
		font: inherit;
		font-size: 1.05rem;
		line-height: 1;
		cursor: pointer;
	}
	.round.send {
		background: var(--text-primary);
		color: var(--bg-primary);
	}
	.round.send:hover:not(:disabled) {
		opacity: 0.85;
	}
	.round.send:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.round.stop {
		background: var(--color-error, #dc2626);
		color: #fff;
		font-size: 0.8rem;
	}
	@media (max-width: 860px) {
		.composer {
			padding-left: 14px;
			padding-right: 14px;
		}
	}
</style>