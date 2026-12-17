<script lang="ts">
	// [WHY 2026-12-10] 사용자 «백그라운드 작업» — /agent 헤더 «백그라운드 N» 배지가 여는 패널. 모델이 bin/agent-bg 로 걸어 둔 일
	//   (원격 잡 완료 대기·긴 빌드·긴 스크립트)을 사람이 본다: 작업마다 이름·상태·경과(1초 갱신)·명령 앞·출력 꼬리(돌는 중 2초 갱신 · 고정폭),
	//   «중지»는 확인창 후 프로세스 그룹째 죽인다(자식 sleep·ssh 까지). 목록 출처 = 서버(RunMeta.bgJobs — 재시작 뒤에도 확인된다).
	import { onMount } from 'svelte';
	import { fmtElapsed } from '#lib/agent-activity.ts';

	type BgJob = {
		id: string;
		label: string;
		cmd: string[];
		status: 'running' | 'done' | 'failed' | 'stopped' | 'lost';
		exitCode?: number;
		startedAt: number;
		endedAt?: number;
	};

	let { runId }: { runId: string } = $props();

	let jobs = $state<BgJob[]>([]);
	let err = $state('');
	let now = $state(Date.now());
	let logs = $state<Record<string, string>>({});
	let openLog = $state<string | null>(null); // 출력 꼬리를 펼친 작업(없으면 돌는 것 첫 번째)
	let busy = $state(false);

	const ST_KO: Record<BgJob['status'], string> = {
		running: '돌는 중',
		done: '끝남',
		failed: '실패',
		stopped: '중지됨',
		lost: '사라짐(lost)'
	};
	const shown = $derived(openLog ?? jobs.find((j) => j.status === 'running')?.id ?? null);

	async function load() {
		if (!runId) return;
		try {
			const r = await fetch(`/api/agent/runs/${runId}/bg`);
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			jobs = j.jobs as BgJob[];
			err = '';
			if (openLog && !jobs.some((j) => j.id === openLog)) openLog = null;
		} catch (e) {
			err = String((e as Error).message ?? e);
		}
	}
	async function loadLog(id: string) {
		try {
			const r = await fetch(`/api/agent/runs/${runId}/bg/${encodeURIComponent(id)}/log?tail=40`);
			const j = await r.json();
			if (r.ok) logs = { ...logs, [id]: j.text ?? '' };
		} catch {
			/* 다음 주기에 */
		}
	}
	async function stop(j: BgJob) {
		if (!confirm(`백그라운드 작업을 중지할까요: ${j.label}\n프로세스 그룹째 죽입니다(자식 sleep·ssh 까지). 끝난 작업의 결과는 이어 가지 않는다.`)) return;
		busy = true;
		err = '';
		try {
			const r = await fetch(`/api/agent/runs/${runId}/bg/${encodeURIComponent(j.id)}/stop`, { method: 'POST' });
			const d = await r.json();
			if (!r.ok) err = d.error ?? `${r.status}`;
			await load();
		} catch (e) {
			err = String((e as Error).message ?? e);
		} finally {
			busy = false;
		}
	}

	onMount(() => {
		const tick = setInterval(() => (now = Date.now()), 1000); // 경과 1초 갱신
		const poll = setInterval(() => {
			if (document.visibilityState !== 'visible') return;
			if (jobs.some((j) => j.status === 'running')) {
				void load();
				if (shown) void loadLog(shown);
			}
		}, 2000); // 돌는 동안 목록·출력 2초 갱신
		return () => {
			clearInterval(tick);
			clearInterval(poll);
		};
	});
	// 다른 실행으로 가면(또는 처음 열리면) 목록을 다시 받는다 — shown 을 여기서 읽으면 jobs 와 묶여 반복된다
	$effect(() => {
		void runId;
		jobs = [];
		logs = {};
		openLog = null;
		void load();
	});
	// 펼친 작업(또는 돌는 것 첫 번째)의 출력 꼬리를 다시 받는다
	$effect(() => {
		const s = shown;
		if (s) void loadLog(s);
	});
</script>

<div class="bgpanel">
	<div class="head">
		<b>🌙 백그라운드 작업</b>
		<span class="hint">{jobs.filter((j) => j.status === 'running').length}돌는 중 / {jobs.length}건 — bin/agent-bg 로 걸고 턴을 끝내면 끝나면 이어서 깨어난다</span>
	</div>
	{#if err}<div class="bgerr">{err}</div>{/if}
	{#if !jobs.length}<div class="hint">이 실행에 걸어 둔 백그라운드 작업이 없다.</div>{/if}
	{#each jobs as j (j.id)}
		<div class="job" class:running={j.status === 'running'}>
			<div class="row1">
				<span class="st {j.status}">{ST_KO[j.status]}</span>
				<b>{j.label}</b>
				<span class="hint">
					{j.status === 'running'
						? `경과 ${fmtElapsed(now - j.startedAt)}`
						: `종료 코드 ${j.exitCode ?? '-'} · ${fmtElapsed((j.endedAt ?? j.startedAt) - j.startedAt)}`}
				</span>
				<span class="grow"></span>
				{#if j.status === 'running'}
					<button class="danger" onclick={() => stop(j)} disabled={busy}>중지</button>
				{/if}
				<button onclick={() => (openLog = shown === j.id ? null : j.id)}>{shown === j.id ? '출력 접기' : '출력'}</button>
			</div>
			<div class="cmd" title={j.cmd.join(' ')}>{j.cmd.join(' ')}</div>
			{#if shown === j.id}
				<pre class="out">{logs[j.id] ?? '…'}</pre>
			{/if}
		</div>
	{/each}
</div>

<style>
	.bgpanel {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px 12px;
		border-bottom: 1px solid var(--border-color);
		background: var(--bg-secondary);
		font-size: 0.85rem;
		max-height: 40vh;
		overflow-y: auto;
	}
	.head {
		display: flex;
		align-items: baseline;
		gap: 8px;
		flex-wrap: wrap;
	}
	.hint {
		color: var(--text-secondary);
		font-size: 0.75rem;
	}
	.bgerr {
		padding: 6px 10px;
		border-radius: 8px;
		background: color-mix(in srgb, #ef4444 14%, transparent);
	}
	.job {
		border: 1px solid var(--border-color);
		border-radius: 8px;
		padding: 6px 10px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.job.running {
		border-color: color-mix(in srgb, #f59e0b 55%, var(--border-color));
	}
	.row1 {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.grow {
		flex: 1;
	}
	.st {
		padding: 0 7px;
		border-radius: 999px;
		font-size: 0.7rem;
		background: var(--soft);
	}
	.st.running {
		background: color-mix(in srgb, #f59e0b 25%, transparent);
	}
	.st.done {
		background: color-mix(in srgb, #10b981 22%, transparent);
	}
	.st.failed,
	.st.lost {
		background: color-mix(in srgb, #ef4444 18%, transparent);
	}
	.cmd {
		font-family: var(--mono, monospace);
		font-size: 0.75rem;
		color: var(--text-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.out {
		margin: 0;
		padding: 6px 8px;
		border-radius: 6px;
		background: var(--bg-primary);
		font-family: var(--mono, monospace);
		font-size: 0.72rem;
		line-height: 1.45;
		white-space: pre-wrap;
		word-break: break-all;
		max-height: 220px;
		overflow-y: auto;
	}
	button {
		padding: 3px 9px;
		border-radius: 6px;
		border: 1px solid var(--border-color);
		background: var(--bg-primary);
		color: var(--text-primary);
		font: inherit;
		font-size: 0.75rem;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
	}
	button.danger {
		color: #ef4444;
		border-color: #ef4444;
	}
</style>