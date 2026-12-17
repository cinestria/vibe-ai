<script lang="ts">
	// [WHY 2026-12-12] Chat 의 assistant 답 아래 «답 복사» — 마크다운 원문 그대로 클립보드에 싣는다(사용자: Open WebUI 에서 좋던 것).
	//   복사·«복사됨» 잠깐 표시는 코드 블록 띠의 버튼과 같은 공용 `#lib/code-copy`(copyText · FLASH_MS).
	import { copyText, COPIED_LABEL, FAIL_LABEL, FLASH_MS } from '#lib/code-copy.ts';

	let { text }: { text: string } = $props();
	let flash = $state<'' | 'ok' | 'fail'>('');
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function copy() {
		flash = (await copyText(text)) ? 'ok' : 'fail';
		clearTimeout(timer);
		timer = setTimeout(() => (flash = ''), FLASH_MS);
	}

	$effect(() => () => clearTimeout(timer));
</script>

<button
	type="button"
	class="answer-copy"
	class:ok={flash === 'ok'}
	class:bad={flash === 'fail'}
	onclick={copy}
	title="답(마크다운 원문)을 클립보드에 복사"
>
	{flash === 'ok' ? COPIED_LABEL : flash === 'fail' ? FAIL_LABEL : '답 복사'}
</button>

<style>
	.answer-copy {
		margin-top: 6px;
		padding: 3px 10px;
		border: 1px solid var(--border-color);
		border-radius: 7px;
		background: var(--bg-secondary);
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.75rem;
		cursor: pointer;
	}
	.answer-copy:hover {
		color: var(--text-primary);
		border-color: var(--accent, #2563eb);
	}
	.answer-copy.ok {
		color: #16a34a;
		border-color: #16a34a;
	}
	.answer-copy.bad {
		color: #dc2626;
		border-color: #dc2626;
	}
</style>