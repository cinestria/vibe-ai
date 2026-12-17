<script lang="ts">
	// [WHY 2026-12-12] Chat 의 마지막 assistant 답 아래 «다시 만들기» — 그 답을 지우고 보내기와 같은 길로 다시 요청한다(사용자: Chat 다듬기 2/4).
	//   판정(언제 뜨나 · 뭘 자르나) = `#lib/llm-regen` 순수 함수(시험 있음) · 누르면 일어나는 일은 페이지가 정한다(regenerate → ask).
	let { onregen }: { onregen: () => void } = $props();
</script>

<button
	type="button"
	class="regen"
	onclick={onregen}
	title="이 답을 지우고 지금 화면 설정(작업 호스트 · 모델 · 생각 · 인터넷 · 그림 · 수식 · 한국어 고정)대로 다시 묻습니다"
>
	다시 만들기
</button>

<style>
	.regen {
		margin-top: 8px;
		padding: 4px 12px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-secondary);
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.78rem;
		cursor: pointer;
	}
	.regen:hover {
		color: var(--text-primary);
		border-color: var(--accent, #2563eb);
	}
</style>