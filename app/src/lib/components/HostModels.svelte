<script lang="ts">
	// [WHY 2026-12-09] gpu1 AI 모델 패널 — 무엇이 메모리에 올라가 있나 + 올리기·내리기(사용자 «어떤 AI 모델이 올라가 있는지 확인하고
	//   켜고 끌 수 있게 — 메모리가 부족해 H3 를 못 올리는데 다른 모델을 내릴 수도 없네»). 머신 상태 gpu1 카드 · 이미지 화면이 같이 쓴다.
	//   조작 = `/api/models` → gpu1 그림 서버 /models/*(같은 박스 localhost). 올리기는 뒤에서 돌고 5초마다 다시 읽는다.
	import { onMount } from 'svelte';
	import { hostName } from '#lib/host-names.svelte.ts';

	type Row = { id: string; kind?: string; label: string; use: string; state: 'loaded' | 'unloaded' | 'loading' | 'down'; gb: number; need_gb?: number; mem?: string };
	// [WHY 2026-12-09] gpu2 카드에도 쓴다(사용자 «gpu2에도 AI 모델 추가») — gpu2 는 Basalt 하나, 올리기 문턱 = 잡 대기열 예산 여유(`sched_free_gb`).
	// [WHY 2026-12-10] mac 카드에도 쓴다(사용자 «예비호스트로 연결은 해놔») — 맥 예비(llama.cpp Qwen4 · hosts/mac-llm) 하나, 상주 크기 = 프로세스 RSS(`mem`).
	// [WHY 2026-12-17] «잡 예산 여유» → «모델 자리»(예산 − 실행 예약 − 규약 밖) — 에이전트 예약(머신 상태 스위치)은 모델 몫이라 이 값에서 빼지 않는다.
	type Data = { mem_available_gb: number; mem_total_gb: number; image_busy: boolean; sched_free_gb?: number; models: Row[] };
	let { compact = false, host = 'gpu1' }: { compact?: boolean; host?: 'gpu1' | 'gpu2' | 'mac' } = $props();
	const api = $derived(host === 'mac' ? '/api/models?host=mac' : host === 'gpu2' ? '/api/models?host=gpu2' : '/api/models');

	let data = $state<Data | null>(null);
	// 올리기 문턱의 기준(행마다) — Qwen4(basalt)는 잡 예산 여유(서버가 같은 값으로 거절한다), 그림 모델은 가용 메모리(그림 서버가 거절한다)
	const budgeted = (m: Row) => m.id === 'basalt' || m.kind === 'basalt' || m.kind === 'nano'; // 잡 예산(모델 자리)으로 올리는 모델
	const basisOf = (m: Row) => (budgeted(m) && data?.sched_free_gb != null ? data.sched_free_gb : (data?.mem_available_gb ?? 0));
	const basisName = (m: Row) => (budgeted(m) && data?.sched_free_gb != null ? '모델 자리' : '가용');
	// [WHY 2026-12-10] mac 올리기 버튼 = 확인 문구(맥 메모리를 거의 다 씀 — 예비라 예산 관문 대신 사람이 본다). gpu2·gpu1 은 예전 그대로.
	const loadTitle = (m: Row) =>
		host === 'mac'
			? '맥 메모리를 거의 다 쓴다(실측 34.7/36GB · 스왑) — 맥의 다른 잡·앱이 느려진다'
			: m.need_gb && basisOf(m) < m.need_gb
				? `${basisName(m)} ${m.need_gb}GB 필요 — 지금 ${basisOf(m).toFixed(0)}GB.${budgeted(m) ? ' 잡이 끝나야 올릴 수 있다' : ' 다른 모델을 먼저 내려라'}`
				: '미리 올려 둔다(첫 요청의 로딩을 건너뛴다)';
	let err = $state('');
	let acting = $state<string | null>(null);
	let actErr = $state('');

	async function load() {
		try {
			const r = await fetch(api);
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			data = j;
			err = '';
		} catch (e) {
			err = (e as Error).message;
		}
	}
	async function act(row: Row, action: 'load' | 'unload') {
		acting = row.id;
		actErr = '';
		try {
			const r = await fetch(api, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id: row.id, action })
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
		} catch (e) {
			actErr = `${row.label}: ${(e as Error).message}`;
		} finally {
			acting = null;
			load();
		}
	}
	onMount(() => {
		load();
		const t = setInterval(() => document.visibilityState === 'visible' && load(), 5000);
		return () => clearInterval(t);
	});

	const STATE: Record<Row['state'], string> = { loaded: '올라감', loading: '올리는 중…', unloaded: '내려감', down: '꺼짐' };
	const used = $derived(data ? data.models.reduce((n, m) => n + (m.state === 'loaded' ? m.gb : 0), 0) : 0);
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="sm" class:compact onclick={(e) => e.stopPropagation()}>
	<div class="head">
		<b>AI 모델</b>
		{#if data}<span class="muted">올라간 모델 {used.toFixed(1)} GB · 가용 메모리 {data.mem_available_gb.toFixed(0)} / {data.mem_total_gb.toFixed(0)} GB{#if data.sched_free_gb != null} · 모델 자리 {data.sched_free_gb.toFixed(0)} GB{/if}</span>{/if}
	</div>
	{#if err && !data}<div class="err">{err}</div>{/if}
	{#if data}
		<ul>
			{#each data.models as m (m.id)}
				<li class:on={m.state === 'loaded'}>
					<span class="dot {m.state}"></span>
					<span class="name" title={m.use}>{m.label}</span>
					<span class="st">{STATE[m.state]}{#if m.state === 'loaded' && host === 'mac'} · {m.mem ?? '—'}{:else if m.state === 'loaded' && m.gb} · {m.gb.toFixed(1)} GB{/if}</span>
					{#if m.state === 'loaded'}
						<button onclick={() => act(m, 'unload')} disabled={!!acting || (m.id.startsWith('image:') && data.image_busy)}>{acting === m.id ? '…' : '내리기'}</button>
					{:else if m.state === 'unloaded'}
						<button
							onclick={() => act(m, 'load')}
							disabled={!!acting}
							title={loadTitle(m)}
							class:short={!!m.need_gb && basisOf(m) < m.need_gb}>{acting === m.id ? '…' : '올리기'}</button
						>
					{:else}
						<span></span>
					{/if}
				</li>
			{/each}
		</ul>
		{#if !compact && host === 'mac'}<p class="muted note">느린 예비(생성 ~35 t/s · {hostName('gpu1')} 의 1/3) · 작업 호스트에서 «맥»을 고를 때만 쓴다 · 10분 유휴 뒤 스스로 내린다</p>
		{:else if !compact && host === 'gpu2'}<p class="muted note">Qwen4 는 {hostName('gpu1')} 의 것과 같은 모델이다 — 스튜디오가 요청을 두 곳에 나눠 보낸다. 올라가 있으면 그만큼(~44GB) 잡 입장이 줄고, 잡 예산 여유가 {data.models[0]?.need_gb ?? 50}GB 미만이면 새로 올리지 않는다 · 5분 쉬면 저절로 내려간다.</p>
		{:else if !compact}<p class="muted note">그림 모델은 메모리가 되면 같이 두고 모자라면 오래 안 쓴 것부터 내린다 · Qwen4·검사 모델은 요청이 오면 저절로 다시 올라가고 5분 쉬면 저절로 내려간다.</p>{/if}
	{/if}
	{#if actErr}<div class="err">{actErr}</div>{/if}
</div>

<style>
	.sm {
		position: relative;
		z-index: 1; /* 카드 전체 링크(덮개) 위 */
		margin-top: 0.7rem;
		border-top: 1px solid var(--border-color);
		padding-top: 0.6rem;
		font-size: 0.8rem;
		cursor: default;
	}
	.sm.compact {
		margin-top: 0;
		border-top: 0;
		padding-top: 0;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: baseline;
		margin-bottom: 0.35rem;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.25rem;
	}
	li {
		display: grid;
		grid-template-columns: 0.7rem 1fr auto auto;
		align-items: center;
		gap: 0.45rem;
		color: var(--text-secondary);
	}
	li.on {
		color: var(--text-primary);
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.st {
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.dot {
		width: 0.55rem;
		height: 0.55rem;
		border-radius: 50%;
		background: var(--border-color);
	}
	.dot.loaded {
		background: var(--color-success, #22c55e);
	}
	.dot.loading {
		background: #f59e0b;
	}
	.dot.down {
		background: transparent;
		border: 1px solid var(--border-color);
	}
	button {
		font: inherit;
		font-size: 0.75rem;
		padding: 0.1rem 0.55rem;
		border-radius: 6px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.45;
		cursor: default;
	}
	button.short {
		border-color: #f59e0b;
	}
	.muted {
		color: var(--text-secondary);
	}
	.note {
		margin: 0.4rem 0 0;
		font-size: 0.72rem;
	}
	.err {
		color: #e5484d;
		margin-top: 0.3rem;
	}
</style>
