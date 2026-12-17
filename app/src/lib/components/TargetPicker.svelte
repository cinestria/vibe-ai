<script lang="ts">
	// [WHY 2026-12-12] 대상 저장소 고름 — 예전엔 웹 앱 머리줄 오른쪽 끝이라 «너무 멀어서 인지가 힘들다»(사용자)
	//   ⇒ Code(/agent) 사이드바 맨 위(«+ 새 작업» 버튼 위)로 옮겼다. 동작은 그대로: 고르면 쿠키(vibe_ai_target)에 남기고
	//   다시 읽는다(실행 데몬 하나가 그 이름으로 대상을 가른다 — 목록·새 작업·정리가 그 대상의 것) · 대상이 하나면 select 대신 이름만 ·
	//   대상이 없으면 이유를 보여 준다. 값은 layout load(+layout.server.ts)가 싣는다 — Code 페이지가 page.data 로 넘겨 받는다.
	export type TargetData = {
		targets: string[]; // 고를 수 있는 대상 목록(app/.env + app/.env.<이름> — lib/server/target.ts)
		current: string | null; // 지금 고른 대상(쿠키)
		target: { name: string; config: string } | null; // 이 대상의 이름 · 설정 폴더
		targetError: string | null; // 설정을 못 읽은 이유
	};
	let { data }: { data: TargetData } = $props();

	function pickTarget(name: string) {
		document.cookie = `vibe_ai_target=${encodeURIComponent(name)}; path=/; max-age=31536000; samesite=lax`;
		location.reload();
	}
</script>

{#if data.targets.length > 1}
	<label
		class="target"
		title="대상 저장소 — 고르면 쿠키에 남기고 다시 읽는다 · 실행 목록·새 작업·정리가 그 대상의 것이 된다"
	>
		<span class="name">🎯 대상</span>
		<select value={data.current} onchange={(e) => pickTarget(e.currentTarget.value)}>
			{#each data.targets as t (t)}<option value={t}>{t}</option>{/each}
		</select>
	</label>
{:else if data.target}
	<div class="target" title="대상 저장소 · 설정 {data.target.config}">
		<span class="name">🎯 대상</span>
		<span class="value">{data.current ?? data.target.name}</span>
	</div>
{:else if data.targetError}
	<div class="target bad" title={data.targetError}>
		<span class="name">🎯 대상</span>
		<span class="value">저장소 없음</span>
	</div>
{/if}

<style>
	/* [WHY 2026-12-12] 사이드바(264px) 맨 위 한 줄 — «+ 새 작업»(.newrow) 위에 붙는다. 이름표 + 셀렉트가 너비 꽉. */
	.target {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 12px 12px 0;
		font-size: 0.85rem;
		color: var(--text-secondary);
	}
	.name {
		flex: none;
		font-weight: 600;
	}
	.value {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.target select {
		flex: 1;
		min-width: 0;
		font: inherit;
		color: var(--text-primary);
		background: var(--bg-secondary);
		border: 1px solid var(--border-color);
		border-radius: 6px;
		padding: 4px 6px;
	}
	.target.bad {
		color: var(--color-error);
	}
</style>