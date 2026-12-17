<script lang="ts">
	// [WHY 2026-12-09] 사용자 «워크트리 정리나 세션 정리 버튼». 로컬 에이전트 실행을 고른 만큼 정리한다 —
	//   워크트리 · local/ 브랜치(로컬 · 원격) · 시험 DB 삭제, 목록에서 내림(기록은 runs/archive/ 로 옮겨 둔다).
	//   정리 가능 = 잃을 것이 없음(버린 실행 · 또는 커밋 안 된 변경 없고 브랜치가 main 에 다 들어감). 나머지는 사유와 함께 회색으로 보인다.
	//   판정은 서버가 하고(GET), 지우기 직전에 서버가 한 번 더 본다(POST) — 화면 체크는 «어느 것을» 만 고른다.
	import { onMount } from 'svelte';

	type Item = { id: string; title: string; created: string; status: string; merged: boolean; why?: string };
	let { onclose, ondone }: { onclose: () => void; ondone: (done: string[]) => void } = $props();
	let items = $state<Item[] | null>(null);
	let pick = $state<Record<string, boolean>>({});
	let err = $state('');
	let busy = $state(false);
	let result = $state<{ done: string[]; kept: { id: string; why: string }[] } | null>(null);
	const ok = $derived((items ?? []).filter((x) => !x.why));
	const keep = $derived((items ?? []).filter((x) => x.why));
	const n = $derived(ok.filter((x) => pick[x.id]).length);
	const label = (s: string, merged: boolean) => (s === 'discarded' ? '버림' : merged ? '병합됨' : s === 'idle' ? '대기' : s === 'done' ? '끝남' : s);

	onMount(async () => {
		try {
			const r = await fetch('/api/agent/cleanup');
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			items = j.items;
			for (const x of j.items as Item[]) if (!x.why) pick[x.id] = true;
		} catch (e) {
			err = (e as Error).message;
		}
	});

	async function go() {
		busy = true;
		err = '';
		try {
			const r = await fetch('/api/agent/cleanup', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ids: ok.filter((x) => pick[x.id]).map((x) => x.id) })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			result = j;
			ondone(j.done);
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="bg" onclick={() => !busy && onclose()}>
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="box" onclick={(e) => e.stopPropagation()}>
		<h3>🧹 실행 정리</h3>
		<p class="hint">
			고른 실행의 워크트리 · <code>local/</code> 브랜치(로컬 · 원격) · 시험 DB 를 지우고 목록에서 내린다. 대화 기록은
			<code>$VIBE_AI_DATA/qwen-local/runs/archive/</code> 로 옮겨 둔다. main 에 없는 커밋이나 커밋 안 된 변경이 있는 실행은 정리하지 않는다.
		</p>
		{#if err}<p class="err">{err}</p>{/if}
		{#if result}
			<p>✅ {result.done.length}개 정리{result.kept.length ? ` · ${result.kept.length}개 남김` : ''}</p>
			{#each result.kept as k (k.id)}<p class="why">{k.id}: {k.why}</p>{/each}
			<div class="end"><button onclick={onclose}>닫기</button></div>
		{:else if !items}
			{#if !err}<p class="hint">판정 중…(origin/main 받는 중)</p>{/if}
		{:else}
			<div class="list">
				{#each ok as x (x.id)}
					<label class="row"><input type="checkbox" bind:checked={pick[x.id]} /> <span class="t">{x.title}</span><span class="m">{label(x.status, x.merged)}</span></label>
				{/each}
				{#if !ok.length}<p class="hint">정리할 수 있는 실행이 없다</p>{/if}
				{#each keep as x (x.id)}
					<div class="row off"><input type="checkbox" disabled /> <span class="t">{x.title}</span><span class="m">{x.why}</span></div>
				{/each}
			</div>
			<div class="end">
				<button onclick={onclose} disabled={busy}>취소</button>
				<button class="go" onclick={go} disabled={busy || !n}>{busy ? '정리 중…' : `${n}개 정리`}</button>
			</div>
		{/if}
	</div>
</div>

<style>
	.bg {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.45);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 50;
	}
	.box {
		width: min(720px, 92vw);
		max-height: 86vh;
		overflow: auto;
		background: var(--bg-primary);
		border: 1px solid var(--border-color);
		border-radius: 12px;
		padding: 16px 18px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	h3 {
		margin: 0;
	}
	.hint,
	.why {
		color: var(--text-secondary);
		font-size: 0.85rem;
		margin: 0;
	}
	.err {
		color: var(--danger, #e5484d);
		margin: 0;
	}
	.list {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: center;
		font-size: 0.9rem;
	}
	.row.off {
		opacity: 0.5;
	}
	.t {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.m {
		color: var(--text-secondary);
		font-size: 0.8rem;
		white-space: nowrap;
	}
	.end {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
	button {
		padding: 6px 12px;
		border-radius: 8px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		font: inherit;
		cursor: pointer;
	}
	button.go {
		background: var(--accent-color, #3b82f6);
		color: #fff;
		border-color: transparent;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
