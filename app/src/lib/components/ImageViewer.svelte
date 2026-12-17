<script lang="ts">
	// [WHY 2026-12-17] 사용자 «화면 도구를 쓰면 어떤 화면인지 나오게 — 먼저 썸네일이 나오고 누르면 다이얼로그로 원본 크기나 브라우저 크기로».
	//   그림 하나를 띄우는 창 — «브라우저에 맞춤»(창 크기에 맞춰 키우거나 줄임 · 비율 유지) ↔ «원본 크기»(픽셀 그대로 · 넘치면 창 안에서 스크롤).
	//   여러 장이면 ‹ › 버튼과 ← → 키로 넘긴다. 닫기 = ✕ · Esc · 바깥(배경) 누르기 · 그림(검은 영역)을 한 번 더 누르기.
	//   [WHY 2026-12-17] 사용자 «한번 더 클릭하면 다이얼로그가 꺼지게» — 썸네일을 눌러 연 그대로 한 번 더 누르면 닫힌다(위 막대의 버튼은 그대로).
	type Shot = { src: string; label: string };
	let { shots, index = $bindable(-1) }: { shots: Shot[]; index?: number } = $props();

	let dlg = $state<HTMLDialogElement>();
	let full = $state(false);
	let natural = $state<{ w: number; h: number } | null>(null);
	const cur = $derived(index >= 0 && index < shots.length ? shots[index] : null);

	$effect(() => {
		if (!dlg) return;
		if (cur && !dlg.open) dlg.showModal();
		else if (!cur && dlg.open) dlg.close();
	});
	$effect(() => {
		void cur?.src;
		natural = null;
	});

	function go(d: number) {
		if (shots.length > 1) index = (index + d + shots.length) % shots.length;
	}
	function onkey(e: KeyboardEvent) {
		if (e.key === 'ArrowRight') go(1);
		else if (e.key === 'ArrowLeft') go(-1);
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions — 배경 누르기 = 닫기(키보드는 Esc · 닫기 버튼) -->
<dialog
	bind:this={dlg}
	class="viewer"
	class:full
	onclose={() => (index = -1)}
	onkeydown={onkey}
	onclick={(e) => {
		if (e.target === dlg) index = -1;
	}}
>
	{#if cur}
		<div class="bar">
			<span class="label">{cur.label}{#if shots.length > 1}<span class="hint"> · {index + 1}/{shots.length}</span>{/if}</span>
			{#if natural}<span class="hint">{natural.w}×{natural.h}</span>{/if}
			<span class="sp"></span>
			{#if shots.length > 1}
				<button type="button" onclick={() => go(-1)} title="이전 그림 (←)">‹</button>
				<button type="button" onclick={() => go(1)} title="다음 그림 (→)">›</button>
			{/if}
			<button type="button" class:on={!full} onclick={() => (full = false)} title="창 크기에 맞춰 키우거나 줄여서(비율 유지)">브라우저에 맞춤</button>
			<button type="button" class:on={full} onclick={() => (full = true)} title="픽셀 그대로 — 넘치면 스크롤">원본 크기</button>
			<a href={cur.src} target="_blank" rel="noopener" title="새 탭에서 열기">새 탭</a>
			<button type="button" class="x" onclick={() => (index = -1)} title="닫기 (Esc)">✕</button>
		</div>
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions — 그림 누르기 = 닫기(키보드는 Esc · 닫기 버튼) -->
		<div class="stage" title="누르면 닫힘" onclick={() => (index = -1)}>
			<img src={cur.src} alt={cur.label} onload={(e) => {
					const im = e.currentTarget as HTMLImageElement;
					natural = { w: im.naturalWidth, h: im.naturalHeight };
				}} />
		</div>
	{/if}
</dialog>

<style>
	/* app.css 의 `* { margin: 0 }` 가 dialog 의 가운데 정렬(margin: auto)을 지운다 — 되살린다 */
	.viewer {
		margin: auto;
		padding: 0;
		border: 1px solid var(--border-color);
		border-radius: 12px;
		background: var(--bg-primary);
		color: var(--text-primary);
		width: 96vw;
		height: 94vh;
		max-width: 96vw;
		max-height: 94vh;
		overflow: hidden;
	}
	.viewer[open] {
		display: flex;
		flex-direction: column;
	}
	.viewer::backdrop {
		background: rgb(0 0 0 / 0.6);
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 8px 10px;
		border-bottom: 1px solid var(--border-color);
		font-size: 13px;
		flex: none;
	}
	.label {
		font-weight: 600;
	}
	.hint {
		color: var(--text-secondary);
		font-weight: 400;
	}
	.sp {
		flex: 1;
	}
	.bar button,
	.bar a {
		font: inherit;
		font-size: 12px;
		padding: 3px 9px;
		border: 1px solid var(--border-color);
		border-radius: 6px;
		background: transparent;
		color: inherit;
		cursor: pointer;
		text-decoration: none;
	}
	.bar button.on {
		background: #2563eb;
		border-color: #2563eb;
		color: #fff;
	}
	/* 브라우저에 맞춤 = 창 남은 자리를 다 쓰도록 키우거나 줄인다(비율 유지) */
	.stage {
		cursor: zoom-out;
		flex: 1;
		min-height: 0;
		background: #111;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.stage img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	/* 원본 크기 = 픽셀 그대로 · 넘치면 이 안에서 스크롤 */
	.full .stage {
		display: block;
		overflow: auto;
	}
	.full .stage img {
		width: auto;
		height: auto;
		max-width: none;
		margin: auto;
	}
</style>
