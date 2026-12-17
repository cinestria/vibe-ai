<script lang="ts">
	// [WHY 2026-12-17] 사용자 «예약을 클릭하면 다이얼로그가 뜨는게 아니라 클로드 처럼 이런 비슷한 모양으로» — Code 본문(대화 칸 자리)에 예약 하나의 상세.
	//   Claude 데스크톱 «예약된 작업» 상세와 같은 짜임: 머리줄(예약된 작업 / 제목 · ✎ 고치기 · 🗑 지우기 · ▶ 지금 실행) ·
	//   왼쪽(상태 스위치 · 다음 실행 · 대상 · 반복 · 먼저 돌릴 명령 · 실행 설정) · 오른쪽(지시 — «모두 보기» · 기록 — 누르면 그 실행을 연다).
	//   고치기는 예전 창(AgentScheduleDialog)을 그대로 연다. 값은 이 화면이 직접 받는다(15초마다 · 바꾸면 바로).
	//   [WHY 2026-12-17] 사용자 «Chat 탭에도 만들어줘» — kind='chat' 이면 Chat 예약(/api/agent/chat-schedules): 대상 · 먼저 돌릴 명령 칸이 없고,
	//   기록 행을 누르면 그 대화를 연다(답하는 중인 대화엔 «답하는 중»).
	import { onMount, untrack } from 'svelte';
	import AgentScheduleDialog from '#lib/components/AgentScheduleDialog.svelte';
	import { describeNext, describeWhen, DAY_NAMES, schedPrefsText, type SchedHist, type Schedule } from '#lib/agent-schedule.ts';

	let {
		id,
		rev,
		onopenrun,
		onchanged,
		onclosed,
		kind: sk = 'code'
	}: {
		id: string;
		rev: number; // 바뀌면 다시 받는다(사이드바 창에서 고쳤을 때)
		onopenrun: (runId: string) => void;
		onchanged: () => void; // 사이드바 목록도 다시 받게
		onclosed: () => void; // 지워졌다 — 본문을 비운다
		kind?: 'code' | 'chat';
	} = $props();
	const chat = untrack(() => sk) === 'chat';
	const API = chat ? '/api/agent/chat-schedules' : '/api/agent/schedules';
	let running = $state<string[]>([]); // Chat — 답을 받는 중인 대화 id

	let s = $state<Schedule | null>(null);
	let commands = $state<{ key: string; label: string; cmd: string }[]>([]);
	let err = $state('');
	let notice = $state('');
	let busy = $state(false);
	let loaded = $state(false);
	let showAll = $state(false);
	let editing = $state(false);

	async function load() {
		try {
			const r = await fetch(API);
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			s = (j.schedules as Schedule[]).find((x) => x.id === id) ?? null;
			commands = j.commands ?? [];
			running = j.running ?? [];
			err = '';
		} catch (e) {
			err = (e as Error).message;
		} finally {
			loaded = true;
		}
	}
	$effect(() => {
		void id;
		void rev;
		showAll = false;
		notice = '';
		void load();
	});
	onMount(() => {
		const t = setInterval(() => document.visibilityState === 'visible' && load(), 15_000);
		return () => clearInterval(t);
	});

	async function call(url: string, method: string, body?: unknown) {
		busy = true;
		err = '';
		try {
			const r = await fetch(url, {
				method,
				...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			return j;
		} catch (e) {
			err = (e as Error).message;
			return null;
		} finally {
			busy = false;
		}
	}
	async function toggle() {
		if (!s) return;
		const j = await call(`${API}/${s.id}`, 'PATCH', { enabled: !s.enabled });
		if (j?.schedule) s = j.schedule;
		onchanged();
	}
	async function runNow() {
		if (!s) return;
		const j = await call(`${API}/${s.id}/run`, 'POST');
		if (!j) return;
		onchanged();
		if (j.pending) {
			notice = `먼저 ${preCmd?.cmd ?? s.pre} 를 돌리는 중이다 — 끝나면 작업 목록에 새 작업이 뜨고 아래 기록에도 남는다.`;
			void load();
			return;
		}
		onopenrun(j.id);
	}
	async function remove() {
		if (!s || !confirm(`예약 «${s.title}» 을(를) 지운다 — ${chat ? '이미 만든 대화' : '이미 띄운 실행'}는 그대로 남는다.`)) return;
		if (!(await call(`${API}/${s.id}`, 'DELETE'))) return;
		onchanged();
		onclosed();
	}

	const preCmd = $derived(s?.pre ? commands.find((c) => c.key === s!.pre) : undefined);
	const prefsText = $derived(schedPrefsText(s?.prefs ?? {}));
	const longPrompt = $derived((s?.prompt.split('\n').length ?? 0) > 6 || (s?.prompt.length ?? 0) > 500);

	const p2 = (n: number) => String(n).padStart(2, '0');
	/** 기록 시각 — «오늘 오전 10:21» · «어제 …» · «12월 15일 오전 10:21»(해가 다르면 연도). */
	function when(iso: string): string {
		const d = new Date(iso);
		const now = new Date();
		const h = d.getHours();
		const t = `${h < 12 ? '오전' : '오후'} ${h % 12 === 0 ? 12 : h % 12}:${p2(d.getMinutes())}`;
		const dd = Math.round(
			(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400_000
		);
		if (dd === 0) return `오늘 ${t}`;
		if (dd === 1) return `어제 ${t}`;
		return `${d.getFullYear() !== now.getFullYear() ? `${d.getFullYear()}년 ` : ''}${d.getMonth() + 1}월 ${d.getDate()}일(${DAY_NAMES[d.getDay()]}) ${t}`;
	}
	const ICON = { started: '✓', missed: '⏭', skipped: '⏸', error: '✕' } as const;
	function tag(h: SchedHist): string {
		const t = [
			h.manual ? '지금 실행' : '',
			h.state === 'error' ? '실패' : h.state === 'missed' ? '놓침' : h.state === 'skipped' ? '건너뜀' : '',
			h.run && running.includes(h.run) ? '답하는 중' : ''
		];
		return t.filter(Boolean).join(' · ');
	}
	function detail(h: SchedHist): string {
		const out: string[] = [];
		if (h.pre) out.push(`${h.pre.key} ${h.pre.timedOut ? '시간 초과' : `종료 ${h.pre.code}`} · ${Math.round(h.pre.ms / 1000)}초`);
		if (h.note) out.push(h.note);
		return out.join(' · ');
	}
</script>

<div class="sv">
	<header class="bar">
		<div class="crumb">
			<span class="root">예약된 작업</span>
			<span class="slash">/</span>
			<span class="name" title={s?.title}>{s?.title ?? (loaded ? '없는 예약' : '…')}</span>
		</div>
		{#if s}
			<div class="acts">
				<button class="icon" onclick={() => (editing = true)} disabled={busy} title={chat ? '고치기 — 제목 · 질문 · 반복 · 실행 설정' : '고치기 — 제목 · 지시 · 반복 · 먼저 돌릴 명령 · 실행 설정'}>✎</button>
				<button class="icon danger" onclick={remove} disabled={busy} title={chat ? '지우기 — 이미 만든 대화는 그대로 남는다' : '지우기 — 이미 띄운 실행은 그대로 남는다'}>🗑</button>
				<button class="run" onclick={runNow} disabled={busy} title={chat ? '다음 예정은 그대로 두고 지금 한 번 대화를 만든다' : '다음 예정은 그대로 두고 지금 한 번 띄운다'}>▶ 지금 실행</button>
			</div>
		{/if}
	</header>

	<div class="body">
		{#if err}<p class="err">{err}</p>{/if}
		{#if notice}<p class="notice">{notice}</p>{/if}
		{#if loaded && !s && !err}
			<p class="muted">이 예약을 찾지 못했다 — {chat ? '지워진 예약이다.' : '지워졌거나 다른 대상의 예약이다. 사이드바에서 대상을 바꿔 본다.'}</p>
		{:else if s}
			<div class="cols">
				<section class="left">
					<div class="f">
						<h4>제목</h4>
						<p class="v">{s.title}</p>
					</div>
					<div class="f">
						<h4>상태</h4>
						<div class="state">
							<label class="sw" title={s.enabled ? '켜짐 — 누르면 끈다' : '꺼짐 — 누르면 켠다'}>
								<input type="checkbox" role="switch" checked={s.enabled} disabled={busy} onchange={toggle} />
								<span class="track" aria-hidden="true"><span class="knob"></span></span>
							</label>
							<span class="pill" class:off={!s.enabled}>{s.enabled ? '✓ 활성' : '꺼짐'}</span>
							<span class="muted">
								{#if !s.enabled}때가 와도 띄우지 않는다{:else if s.nextAt}다음 실행: {describeNext(s.nextAt)}{:else}더 돌 때가 없다{/if}
							</span>
						</div>
						{#if s.retryAt}<p class="muted small">띄우기가 실패해 {describeNext(s.retryAt)} 에 다시 해 본다</p>{/if}
					</div>
					{#if !chat}
						<div class="f">
							<h4>대상</h4>
							<span class="chip">🎯 {s.target}</span>
						</div>
					{/if}
					<div class="f">
						<h4>반복</h4>
						<p class="v">{describeWhen(s.when)}</p>
					</div>
					{#if !chat}
					<div class="f">
						<h4>먼저 돌릴 명령</h4>
						{#if s.pre}
							<p class="v"><code>{preCmd?.cmd ?? s.pre}</code></p>
							<p class="muted small">
								{preCmd ? '띄우기 직전에 실행 데몬이 샌드박스 밖에서 돌리고, 그 출력만 지시 끝에 붙인다' : '허용 목록에서 빠진 명령이다 — 고치기에서 다시 고른다'}
							</p>
						{:else}
							<p class="v muted">없음 — 지시만으로 띄운다</p>
						{/if}
					</div>
					{/if}
					<div class="f">
						<h4>실행 설정</h4>
						<div class="box-v"><code>{prefsText}</code></div>
					</div>
					<p class="muted small">만든 때 {when(s.created)}{s.updated ? ` · 고친 때 ${when(s.updated)}` : ''}</p>
				</section>

				<section class="right">
					<div class="f">
						<h4>{chat ? '질문' : '지시'}</h4>
						<pre class="prompt" class:clamp={longPrompt && !showAll}>{s.prompt}</pre>
						{#if longPrompt}
							<button class="more" onclick={() => (showAll = !showAll)}>{showAll ? '접기 ⌃' : '모두 보기 ⌄'}</button>
						{/if}
					</div>
					<div class="f">
						<h4>기록</h4>
						{#each s.history as h, i (i)}
							<button
								class="hrow {h.state}"
								disabled={!h.run}
								onclick={() => h.run && onopenrun(h.run)}
								title={h.run ? (chat ? '이 대화 열기' : `실행 ${h.run} 열기`) : (h.note ?? '')}
							>
								<span class="ic">{ICON[h.state]}</span>
								<span class="at">{when(h.at)}</span>
								{#if detail(h)}<span class="dt">{detail(h)}</span>{/if}
								<span class="sp"></span>
								{#if tag(h)}<span class="tg">{tag(h)}</span>{/if}
							</button>
						{:else}
							<p class="muted">아직 기록이 없다 — 때가 되거나 «지금 실행»을 누르면 여기에 남는다{chat ? '(행을 누르면 그 대화가 열린다)' : ''}</p>
						{/each}
					</div>
				</section>
			</div>
		{/if}
	</div>
</div>

{#if editing && s}
	<AgentScheduleDialog
		kind={sk}
		schedule={s}
		onclose={() => (editing = false)}
		onchanged={() => (void load(), onchanged())}
		onopenrun={onopenrun}
	/>
{/if}

<style>
	.sv {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 20px;
		border-bottom: 1px solid var(--border-color);
	}
	.crumb {
		flex: 1;
		min-width: 0;
		display: flex;
		gap: 8px;
		align-items: baseline;
		font-size: 0.92rem;
	}
	.root,
	.slash {
		color: var(--text-secondary);
		white-space: nowrap;
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.acts {
		display: flex;
		gap: 6px;
		align-items: center;
	}
	button {
		font: inherit;
		cursor: pointer;
		color: var(--text-primary);
	}
	button:disabled {
		cursor: default;
		opacity: 0.55;
	}
	.icon {
		width: 32px;
		height: 32px;
		border: 0;
		border-radius: 8px;
		background: none;
		font-size: 1rem;
	}
	.icon:hover:not(:disabled) {
		background: var(--soft);
	}
	.run {
		padding: 6px 12px;
		border-radius: 8px;
		border: 0;
		background: var(--text-primary);
		color: var(--bg-primary);
		font-size: 0.88rem;
		font-weight: 600;
	}
	.body {
		flex: 1;
		overflow-y: auto;
		padding: 28px 40px 40px;
	}
	.cols {
		display: grid;
		grid-template-columns: minmax(260px, 1fr) minmax(320px, 1.4fr);
		gap: 40px;
		max-width: 1300px;
	}
	@media (max-width: 1000px) {
		.cols {
			grid-template-columns: 1fr;
		}
	}
	section {
		display: flex;
		flex-direction: column;
		gap: 22px;
		min-width: 0;
	}
	.f {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	h4 {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 500;
		color: var(--text-secondary);
	}
	.v {
		margin: 0;
		font-size: 0.93rem;
		line-height: 1.5;
		word-break: break-word;
	}
	.muted {
		color: var(--text-secondary);
		font-size: 0.85rem;
		margin: 0;
	}
	.small {
		font-size: 0.78rem;
	}
	.err {
		color: var(--danger, #e5484d);
		margin: 0 0 12px;
	}
	.notice {
		margin: 0 0 12px;
		font-size: 0.88rem;
	}
	.state {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}
	.pill {
		font-size: 0.78rem;
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--soft);
		border: 1px solid var(--border-color);
	}
	.pill.off {
		color: var(--text-secondary);
	}
	.chip {
		width: fit-content;
		font-size: 0.85rem;
		padding: 3px 8px;
		border-radius: 6px;
		background: var(--soft);
	}
	.box-v {
		padding: 10px 12px;
		border-radius: 10px;
		background: var(--soft);
	}
	.box-v code {
		font-size: 0.8rem;
		white-space: normal;
	}
	.prompt {
		margin: 0;
		font: inherit;
		font-size: 0.88rem;
		line-height: 1.55;
		white-space: pre-wrap;
		word-break: break-word;
		color: var(--text-secondary);
	}
	.prompt.clamp {
		max-height: 8.5em;
		overflow: hidden;
		-webkit-mask-image: linear-gradient(to bottom, #000 55%, transparent);
		mask-image: linear-gradient(to bottom, #000 55%, transparent);
	}
	.more {
		width: fit-content;
		border: 0;
		background: none;
		padding: 2px 6px;
		border-radius: 6px;
		font-size: 0.85rem;
	}
	.more:hover {
		background: var(--soft);
	}
	.hrow {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		text-align: left;
		padding: 8px 12px;
		border: 0;
		border-radius: 8px;
		background: var(--soft);
		font-size: 0.88rem;
		margin-bottom: 6px;
	}
	.hrow:disabled {
		opacity: 1;
	}
	.hrow:hover:not(:disabled) {
		background: color-mix(in srgb, var(--text-primary) 10%, transparent);
	}
	.ic {
		width: 16px;
		text-align: center;
		color: var(--text-secondary);
	}
	.hrow.error .ic {
		color: var(--danger, #e5484d);
	}
	.hrow.missed .ic,
	.hrow.skipped .ic {
		color: var(--color-warning, #f59e0b);
	}
	.at {
		white-space: nowrap;
	}
	.dt {
		color: var(--text-secondary);
		font-size: 0.78rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}
	.sp {
		flex: 1;
	}
	.tg {
		color: var(--text-secondary);
		font-size: 0.78rem;
		white-space: nowrap;
	}
	/* 켜짐 스위치 — AgentScheduleDialog 와 같은 모양 */
	.sw {
		position: relative;
		display: inline-flex;
		cursor: pointer;
	}
	.sw input {
		position: absolute;
		opacity: 0;
		width: 1px;
		height: 1px;
	}
	.track {
		position: relative;
		width: 38px;
		height: 22px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--text-secondary) 35%, transparent);
		transition: background 0.15s;
	}
	.knob {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: #fff;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
		transition: transform 0.15s;
	}
	.sw input:checked + .track {
		background: var(--accent-color, #3b82f6);
	}
	.sw input:checked + .track .knob {
		transform: translateX(16px);
	}
	.sw input:focus-visible + .track {
		outline: 2px solid var(--accent-color, #3b82f6);
		outline-offset: 2px;
	}
</style>
