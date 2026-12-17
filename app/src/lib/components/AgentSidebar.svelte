<script module lang="ts">
	export const STATUS_LABEL: Record<string, string> = {
		running: '일하는 중',
		idle: '대기',
		done: '끝남',
		error: '오류',
		discarded: '버림'
	};
</script>

<script lang="ts">
	// [WHY 2026-12-09] Code(/agent) 사이드바 — 실행 목록 · 새 작업 · 🧹 정리(AgentCleanup). 페이지가 1,000줄 상한을 넘어 떼어 냈다(bin/audit-file-size).
	import AgentCleanup from '#lib/components/AgentCleanup.svelte';
	import TargetPicker from '#lib/components/TargetPicker.svelte';
	import type { TargetData } from '#lib/components/TargetPicker.svelte';
	import { ctxPct, ctxTone } from '#lib/agent-ctx.ts';
	import AgentScheduleDialog from '#lib/components/AgentScheduleDialog.svelte';
	import { describeNext, describeWhen, inWorkTab, type Schedule } from '#lib/agent-schedule.ts';
	import { onMount } from 'svelte';

	type RunRow = {
		id: string;
		title: string;
		status: string;
		merged?: string;
		unmerged?: number; // [WHY 2026-12-12] 턴 끝에 잰 «main 에 없는 커밋 수» — 끝난 실행이 미병합이면 경고
		pushed?: boolean;
		verdict?: 'pass' | 'fail';
		lastCtx?: number;
		auto?: { on: boolean; cycle: number; max: number }; // [WHY 2026-12-10] 연속 실행 사슬 — 행에 «🔁 3/5» 로 남긴다
		schedule?: { id: string; title: string; talked?: boolean }; // [WHY 2026-12-17] 예약 작업이 띄운 실행 — 행에 «⏰» · talked 일 때만 작업 탭
	};
	let {
		runs,
		archived,
		cur,
		ctxLimit,
		targetData,
		onopen,
		oncleaned,
		curSched,
		schedRev,
		onopensched
	}: {
		runs: RunRow[];
		archived: RunRow[];
		cur: string | null;
		ctxLimit: number;
		targetData: TargetData;
		onopen: (id: string | null) => void;
		oncleaned: (done: string[]) => void;
		/** [WHY 2026-12-17] 본문에 열린 예약(AgentScheduleView) — 그 행을 칠한다 · schedRev 가 바뀌면 목록을 다시 받는다 */
		curSched: string | null;
		schedRev: number;
		onopensched: (id: string) => void;
	} = $props();
	let cleanOpen = $state(false);
	// [WHY 2026-12-10] 사용자 — «정리»로 내린(보관된) 실행도 볼 수 있게 목록 위에 탭: [작업 N] [보관됨 M]. 보관 항목은 흐린 색(읽기 전용).
	let tab = $state<'work' | 'archived' | 'sched'>('work');
	// [WHY 2026-12-17] 사용자 «클로드 처럼 매일 돌리는 예약작업» — 세 번째 탭 [예약 N]: 예약 목록 · ＋ 새 예약(만들기 창 AgentScheduleDialog).
	//   [WHY 2026-12-17] 사용자 «예약을 클릭하면 다이얼로그가 아니라 클로드 처럼» — 행을 누르면 본문에 상세(AgentScheduleView · onopensched).
	//   목록은 사이드바가 직접 받는다(고른 대상의 것 · 30초마다 · 창에서 바꾸면 바로). 다음 예정 · 마지막 기록이 시계를 따라 바뀐다.
	let schedules = $state<Schedule[]>([]);
	let schedErr = $state('');
	let editing = $state<Schedule | null | undefined>(undefined); // undefined = 창 닫힘 · null = 새 예약
	async function loadSchedules() {
		try {
			const r = await fetch('/api/agent/schedules');
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			schedules = j.schedules;
			schedErr = '';
		} catch (e) {
			schedErr = (e as Error).message;
		}
	}
	onMount(() => {
		const t = setInterval(() => document.visibilityState === 'visible' && loadSchedules(), 30_000);
		return () => clearInterval(t);
	});
	const lastHist = (s: Schedule) => s.history[0];
	// [WHY 2026-12-17] 사용자 «클로드 처럼 예약 작업에서 추가로 대화한 작업만 작업탭에» — 예약이 띄우고 사람이 아직 말을 건 적 없는 실행은
	//   작업 탭에서 뺀다(예약 상세의 «기록»에서 연다). 그런 실행이 열려 있으면 예약 탭에서 그 예약 행을 칠한다.
	const workRuns = $derived(runs.filter(inWorkTab));
	const curRunSched = $derived.by(() => {
		const r = runs.find((x) => x.id === cur);
		return r?.schedule && !inWorkTab(r) ? r.schedule.id : null;
	});
	$effect(() => {
		void schedRev;
		void loadSchedules();
	});
	$effect(() => {
		if (curSched || curRunSched) tab = 'sched';
	});
	// 열려 있는 실행이 보관 목록에 있으면(= ?run= 링크로 열린 보관 실행) 그 탭으로 옮긴다 — 목록에서 자기 항목이 보여야 한다.
	$effect(() => {
		if (cur && archived.some((a) => a.id === cur)) tab = 'archived';
	});
</script>

<aside class="side">
	<!-- [WHY 2026-12-12] 대상 저장소 고름 — 예전 머리줄 오른쪽 끝이 «너무 멀어서 인지가 힘들다»(사용자) ⇒ «+ 새 작업» 위로.
		값은 layout load(Code 페이지가 page.data 로) — 동작은 그대로(TargetPicker). -->
	<TargetPicker data={targetData} />
	{#snippet runItem(r: RunRow, dim: boolean)}
		<button
			class="run"
			class:dim
			class:cur={r.id === cur}
			onclick={() => onopen(r.id)}
			title={dim ? '보관된 실행이다 — 읽기 전용' : undefined}
		>
			<span class="run-title">{r.title}</span>
			<span class="run-meta">
				<span class="pill {r.status}">{STATUS_LABEL[r.status] ?? r.status}</span>
				{#if r.unmerged && r.status !== 'running'}· <span class="unmerged" title="main 에 없는 커밋 {r.unmerged}개 — 병합하거나 버린다">⚠ 미병합 {r.unmerged}</span>{:else if r.merged}· 병합됨{:else if r.pushed}· 푸시됨{/if}
				{#if r.verdict === 'pass'}· 🧪통과{:else if r.verdict === 'fail'}· 🧪실패{/if}
				{#if r.schedule}· <span class="sched" title="예약 작업 «{r.schedule.title}» 이(가) 띄운 실행">⏰</span>{/if}
				{#if r.auto?.on}· <span class="auto">🔁 {r.auto.cycle}/{r.auto.max === 0 ? '∞' : r.auto.max}</span>{/if}
				{#if ctxPct(r.lastCtx, ctxLimit) != null}
					· <span class="ctx {ctxTone(ctxPct(r.lastCtx, ctxLimit))}%"
						>ctx {Math.round(ctxPct(r.lastCtx, ctxLimit)!)}%</span
					>
				{/if}
			</span>
		</button>
	{/snippet}
	<!-- [WHY 2026-12-09] 사용자 «워크트리 정리나 세션 정리 버튼» — 잃을 것이 없는 실행만 고르는 다이얼로그(AgentCleanup). -->
	<div class="newrow">
		<button class="new" onclick={() => onopen(null)}>＋ 새 작업</button>
		<button
			class="new clean"
			onclick={() => (cleanOpen = true)}
			title="병합됐거나 버린 실행의 워크트리·브랜치·시험 DB 를 지우고 목록에서 내린다"
			>🧹 정리</button
		>
	</div>
	<!-- [WHY 2026-12-10] «정리»로 내린 실행도 본다 — [작업 N] [보관됨 M] 탭(ModeTabs 와 같은 모양). -->
	<div class="tabs">
		<button class="tab" class:on={tab === 'work'} onclick={() => (tab = 'work')}
			>작업 {workRuns.length}</button
		>
		<button class="tab" class:on={tab === 'archived'} onclick={() => (tab = 'archived')}
			>보관됨 {archived.length}</button
		>
		<button class="tab" class:on={tab === 'sched'} onclick={() => (tab = 'sched', loadSchedules())} title="정해진 때에 새 작업을 띄우는 예약"
			>예약 {schedules.length}</button
		>
	</div>
	<div class="runs">
		{#if tab === 'work'}
			{#each workRuns as r (r.id)}
				{@render runItem(r, false)}
			{:else}
				<p class="empty">아직 실행이 없다</p>
			{/each}
		{:else if tab === 'sched'}
			<button class="new-sched" onclick={() => (editing = null)}>＋ 새 예약</button>
			{#if schedErr}<p class="empty">{schedErr}</p>{/if}
			{#each schedules as s (s.id)}
				<button class="run" class:dim={!s.enabled} class:cur={s.id === (curSched ?? curRunSched)} onclick={() => onopensched(s.id)} title={s.prompt.slice(0, 400)}>
					<span class="run-title">⏰ {s.title}</span>
					<span class="run-meta">
						{describeWhen(s.when)}
						{#if !s.enabled}· 꺼짐{:else if s.nextAt}· 다음 {describeNext(s.nextAt)}{:else}· 끝남{/if}
					</span>
					{#if lastHist(s)}
						<span class="run-meta last {lastHist(s).state}">
							{lastHist(s).state === 'started' ? '▶' : lastHist(s).state === 'error' ? '⚠' : '⏭'}
							{new Date(lastHist(s).at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
							{lastHist(s).state === 'started' ? '시작' : lastHist(s).state === 'error' ? '실패' : lastHist(s).state === 'missed' ? '놓침' : '건너뜀'}
						</span>
					{/if}
				</button>
			{:else}
				<p class="empty">예약이 없다 — 매일 · 평일 · 매주 · 한 번 · cron 으로 새 작업을 띄운다</p>
			{/each}
		{:else}
			{#each archived as r (r.id)}
				{@render runItem(r, true)}
			{:else}
				<p class="empty">보관된 실행이 없다</p>
			{/each}
		{/if}
	</div>
</aside>
{#if editing !== undefined}
	<AgentScheduleDialog
		schedule={editing}
		onclose={() => (editing = undefined)}
		onchanged={loadSchedules}
		onopenrun={(id) => onopen(id)}
		onsaved={(s) => onopensched(s.id)}
	/>
{/if}
{#if cleanOpen}
	<AgentCleanup onclose={() => (cleanOpen = false)} ondone={oncleaned} />
{/if}

<style>
	.side {
		width: 264px;
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		border-right: 1px solid var(--border-color);
		background: var(--bg-primary);
		min-height: 0;
	}
	.newrow {
		display: flex;
		gap: 6px;
		margin: 12px;
	}
	.newrow .new {
		margin: 0;
		flex: 1;
	}
	.newrow .clean {
		flex: 0 0 auto;
	}
	.new {
		margin: 12px;
		padding: 9px 12px;
		border-radius: 8px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
		text-align: left;
	}
	/* [WHY 2026-12-10] [작업 N] [보관됨 M] 탭 — ModeTabs(.mtabs) 와 같은 모양(버튼 버전). */
	.tabs {
		display: flex;
		gap: 2px;
		margin: 0 12px 12px;
		padding: 3px;
		border-radius: 9px;
		background: var(--bg-secondary, rgba(127, 127, 127, 0.12));
		border: 1px solid var(--border-color);
	}
	.tab {
		flex: 1;
		text-align: center;
		padding: 6px 0;
		border: 0;
		border-radius: 7px;
		background: none;
		font: inherit;
		font-size: 0.9rem;
		font-weight: 600;
		color: var(--text-secondary);
		cursor: pointer;
	}
	.tab.on {
		background: var(--accent, #2563eb);
		color: #fff;
	}
	.runs {
		flex: 1;
		overflow-y: auto;
		padding: 0 8px 8px;
	}
	.run {
		display: flex;
		flex-direction: column;
		gap: 3px;
		width: 100%;
		text-align: left;
		padding: 8px 10px;
		border: 0;
		border-radius: 8px;
		background: none;
		color: var(--text-primary);
		font: inherit;
		cursor: pointer;
		margin-bottom: 2px;
	}
	.run:hover {
		background: var(--soft);
	}
	.run.cur {
		background: color-mix(in srgb, var(--accent) 14%, transparent);
	}
	/* [WHY 2026-12-10] 보관 항목 — 흐린 색(읽기 전용). */
	.run.dim {
		opacity: 0.55;
	}
	.run-title {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: 0.88rem;
	}
	.run-meta {
		font-size: 0.72rem;
		color: var(--text-secondary);
	}
	/* [WHY 2026-12-10] «ctx N%» — 헤더의 컨텍스트 계수와 같은 톤(80% 주황 · 95% 빨강). */
	.unmerged {
		color: var(--color-warning);
		font-weight: 600;
	}
	.ctx.warn {
		color: #f59e0b;
	}
	/* [WHY 2026-12-10] 연속 실행 «🔁 3/5» — 헤더 사슬 배지와 같은 초록. */
	.auto {
		color: #10b981;
	}
	/* [WHY 2026-12-17] 예약 탭 — «＋ 새 예약» · 마지막 기록이 실패 · 놓침이면 주황. */
	.new-sched {
		width: 100%;
		margin-bottom: 6px;
		padding: 7px 10px;
		border-radius: 8px;
		border: 1px dashed var(--border-color);
		background: none;
		color: var(--text-primary);
		font: inherit;
		font-size: 0.85rem;
		font-weight: 600;
		cursor: pointer;
		text-align: left;
	}
	.new-sched:hover {
		background: var(--soft);
	}
	.last.error,
	.last.missed {
		color: var(--color-warning, #f59e0b);
	}
	.ctx.bad {
		color: #ef4444;
	}
	.empty {
		color: var(--text-secondary);
		font-size: 0.85rem;
		padding: 8px;
	}
	.pill {
		display: inline-block;
		padding: 0 6px;
		border-radius: 999px;
		font-size: 0.7rem;
		background: var(--soft);
	}
	.pill.running {
		background: color-mix(in srgb, #f59e0b 25%, transparent);
	}
	.pill.done {
		background: color-mix(in srgb, #10b981 22%, transparent);
	}
	.pill.error {
		background: color-mix(in srgb, #ef4444 22%, transparent);
	}
</style>
