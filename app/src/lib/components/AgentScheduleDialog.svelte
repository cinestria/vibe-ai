<script lang="ts">
	// [WHY 2026-12-17] 사용자 «클로드 처럼 매일 돌리는 예약작업» — 예약 하나 만들기 · 고치기 창(Code 사이드바 «예약» 탭에서 연다).
	//   예약 = 정해진 때에 이 지시로 «새 작업» 하나(서버 = #lib/server/local-agent-schedule · 규칙 = #lib/agent-schedule).
	//   실행 설정(모델 · 생각 · 압축 · 인터넷 · 한국어 · 호스트)은 저장하는 순간의 Code 헤더 값을 담는다 — 바꾸려면 헤더를 고치고 «헤더 설정으로»를 누른다.
	import {
		checkWhen,
		DAY_NAMES,
		schedPrefsText,
		describeNext,
		describeWhen,
		nextFire,
		type Schedule,
		type SchedPrefs,
		type When
	} from '#lib/agent-schedule.ts';
	import { headerSchedPrefs } from '#lib/llm-prefs.svelte.ts';
	import { onMount, untrack } from 'svelte';

	let {
		schedule,
		onclose,
		onchanged,
		onopenrun,
		onsaved,
		kind: sk = 'code',
		draft
	}: {
		schedule: Schedule | null; // null = 새 예약
		onclose: () => void;
		onchanged: () => void;
		onopenrun: (id: string) => void;
		onsaved?: (s: Schedule) => void; // [WHY 2026-12-17] 저장한 예약 — 새 예약이면 본문 상세(AgentScheduleView)로 연다
		/** [WHY 2026-12-17] 사용자 «Chat 탭에도» — chat = Chat 예약(/api/agent/chat-schedules · 때가 되면 새 대화 · 대상 · 먼저 돌릴 명령 없음 · 그림 도구 있음) */
		kind?: 'code' | 'chat';
		/** [WHY 2026-12-17] 새 예약의 처음 값 — Chat 모델이 낸 예약 제안(schedule_chat 카드의 «고쳐서 만들기») */
		draft?: { title: string; prompt: string; when: When };
	} = $props();
	const chat = untrack(() => sk) === 'chat';
	const API = chat ? '/api/agent/chat-schedules' : '/api/agent/schedules';

	const s0 = untrack(() => schedule); // 창은 열 때의 예약으로 그린다(목록이 새로 와도 쓰던 값을 덮지 않게)
	const d0 = untrack(() => draft);
	const w0: When = s0?.when ?? d0?.when ?? { kind: 'daily', time: '09:00' };
	const tomorrow = () => {
		const d = new Date(Date.now() + 86400_000);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	};
	let title = $state(s0?.title ?? d0?.title ?? '');
	let prompt = $state(s0?.prompt ?? d0?.prompt ?? '');
	let kind = $state<When['kind']>(w0.kind);
	let time = $state('time' in w0 ? w0.time : '09:00');
	let days = $state<number[]>(w0.kind === 'weekly' ? [...w0.days] : [1]);
	let onceDate = $state(w0.kind === 'once' ? w0.at.slice(0, 10) : tomorrow());
	let onceTime = $state(w0.kind === 'once' ? w0.at.slice(11) : '09:00');
	let cron = $state(w0.kind === 'cron' ? w0.expr : '0 10 * * 1-5');
	let enabled = $state(s0?.enabled ?? true);
	// [WHY 2026-12-17] 사용자 «무인 예약은 모델이 누구든 단단한 경계 안에서» — 먼저 돌릴 명령(샌드박스 밖 · 대상 설정의 허용 목록에서만 고른다).
	//   데몬이 그 명령을 돌리고 출력을 지시 끝에 붙인다 · 모델은 출력 글자만 받는다(#lib/agent-schedule.ts PreResult 머리말).
	let pre = $state(s0?.pre ?? '');
	let commands = $state<{ key: string; label: string; cmd: string }[]>([]);
	let notice = $state('');
	onMount(async () => {
		if (chat) return;
		const j = await fetch(API)
			.then((r) => r.json())
			.catch(() => ({}));
		commands = j.commands ?? [];
	});
	const preCmd = $derived(commands.find((c) => c.key === pre));
	const headerPrefs = (): SchedPrefs => headerSchedPrefs(chat);
	let sp = $state<SchedPrefs>(s0?.prefs ?? headerPrefs());
	let err = $state('');
	let busy = $state(false);

	const when = $derived.by((): When | string => {
		try {
			const w =
				kind === 'daily' || kind === 'weekdays'
					? { kind, time }
					: kind === 'weekly'
						? { kind, time, days }
						: kind === 'once'
							? { kind, at: `${onceDate}T${onceTime}` }
							: { kind, expr: cron };
			return checkWhen(w);
		} catch (e) {
			return (e as Error).message;
		}
	});
	const preview = $derived.by(() => {
		if (typeof when === 'string') return '';
		const n = nextFire(when, new Date());
		return n ? `${describeWhen(when)} · 다음 ${describeNext(n.toISOString())}` : `${describeWhen(when)} · 이미 지난 시각이다`;
	});
	const prefsText = $derived(schedPrefsText(sp));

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

	async function save() {
		if (typeof when === 'string') return void (err = when);
		const body = { title, prompt, when, enabled, prefs: sp, ...(chat ? {} : { pre }) };
		const j = s0 ? await call(`${API}/${s0.id}`, 'PATCH', body) : await call(API, 'POST', body);
		if (!j) return;
		onchanged();
		if (j.schedule) onsaved?.(j.schedule);
		onclose();
	}
	async function runNow() {
		if (!s0) return;
		const j = await call(`${API}/${s0.id}/run`, 'POST');
		if (!j) return;
		onchanged();
		if (j.pending) {
			// 먼저 돌릴 명령이 몇 분 걸린다 — 끝나면 작업 목록에 새 작업이 뜬다
			notice = `먼저 ${preCmd?.cmd ?? s0.pre} 를 돌리는 중이다 — 끝나면 작업 목록에 새 작업이 뜬다(최근 기록에도 남는다).`;
			return;
		}
		onopenrun(j.id);
		onclose();
	}
	async function remove() {
		if (!s0 || !confirm(`예약 «${s0.title}» 을(를) 지운다 — ${chat ? '이미 만든 대화' : '이미 띄운 실행'}는 그대로 남는다.`)) return;
		if (!(await call(`${API}/${s0.id}`, 'DELETE'))) return;
		onchanged();
		onclose();
	}
	const toggleDay = (d: number) => (days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort());
	const fmt = (iso: string) => {
		const d = new Date(iso);
		return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
	};
	const HIST_LABEL = { started: '▶ 시작', missed: '⏭ 놓침', skipped: '⏸ 건너뜀', error: '⚠ 실패' } as const;
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && !busy && onclose()} />
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="bg" onclick={() => !busy && onclose()}>
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="box" onclick={(e) => e.stopPropagation()}>
		<!-- [WHY 2026-12-17] 사용자 «켜짐 체크박스를 switch 로» · «위치를 다이얼로그 제일 위 오른쪽에» — 제목 줄 오른쪽 끝의 스위치(role=switch · Space 그대로).
			긴 설명은 title 로만. -->
		<div class="head">
			<h3>⏰ {s0 ? '예약 작업 고치기' : '새 예약 작업'}</h3>
			<label class="sw" title={enabled ? `켜짐 — 때가 되면 새 ${chat ? '대화를 만든다' : '작업을 띄운다'}` : '꺼짐 — 때가 와도 띄우지 않는다'}>
				<span class="sw-text"><b>{enabled ? '켜짐' : '꺼짐'}</b></span>
				<input type="checkbox" role="switch" bind:checked={enabled} />
				<span class="track" aria-hidden="true"><span class="knob"></span></span>
			</label>
		</div>
		{#if chat}
			<p class="hint">정해진 때에 이 질문으로 <b>새 대화</b>를 하나 만들고 답을 받아 둔다 — «예약» 탭의 기록에서 열고, 이어서 물으면 «대화» 목록에도 오른다. 이 맥이 켜져 있고 웹 앱이 떠 있을 때만 돈다.</p>
		{:else}
			<p class="hint">정해진 때에 이 지시로 <b>새 작업</b>을 하나 띄운다 — 평소 작업처럼 워크트리에서 일하고 커밋 · 푸시까지, 병합은 사람 버튼. 이 맥이 켜져 있고 실행 데몬이 떠 있을 때만 돈다.</p>
		{/if}

		<label class="f">
			<span>제목</span>
			<input bind:value={title} placeholder={chat ? '비우면 질문의 첫 줄' : '비우면 지시의 첫 줄'} maxlength="120" />
		</label>
		<label class="f">
			<span>{chat ? '질문' : '지시'}</span>
			<textarea
				bind:value={prompt}
				rows="7"
				placeholder={chat
					? '매번 새 대화의 첫 질문 — 예: 오늘 아침 주요 경제 뉴스를 찾아 다섯 줄로 요약해 줘'
					: '매번 Qwen 에게 줄 지시 — 예: 어제 실행 기록을 읽고 실패한 감시를 정리해 보고서를 docs/ 에 남겨라'}
			></textarea>
		</label>

		<div class="f">
			<span>언제</span>
			<div class="when">
				<select bind:value={kind}>
					<option value="daily">매일</option>
					<option value="weekdays">평일(월~금)</option>
					<option value="weekly">매주 고른 요일</option>
					<option value="once">한 번</option>
					<option value="cron">cron 식</option>
				</select>
				{#if kind === 'once'}
					<input type="date" bind:value={onceDate} />
					<input type="time" bind:value={onceTime} />
				{:else if kind === 'cron'}
					<input class="cron" bind:value={cron} placeholder="분 시 일 월 요일 — 예: 0 10 3 1,4,7,10 *" />
				{:else}
					<input type="time" bind:value={time} />
				{/if}
			</div>
			{#if kind === 'weekly'}
				<div class="days">
					{#each DAY_NAMES as n, i (i)}
						<button type="button" class="day" class:on={days.includes(i)} onclick={() => toggleDay(i)}>{n}</button>
					{/each}
				</div>
			{/if}
			<p class="preview" class:bad={typeof when === 'string'}>{typeof when === 'string' ? when : preview}</p>
		</div>

		<div class="f">
			<span>실행 설정</span>
			<div class="prefs">
				<code>{prefsText}</code>
				<button
					type="button"
					class="small"
					onclick={() => (sp = headerPrefs())}
					title={chat ? '지금 Chat 헤더의 모델 · 생각 · 인터넷 · 그림 · 한국어 · 호스트로 바꾼다' : '지금 Code 헤더의 모델 · 생각 · 압축 · 인터넷 · 한국어 · 호스트로 바꾼다'}
					>헤더 설정으로</button
				>
			</div>
		</div>

		{#if !chat}
		<div class="f">
			<span>먼저 돌릴 명령</span>
			<select bind:value={pre}>
				<option value="">없음 — 지시만으로 띄운다</option>
				{#each commands as c (c.key)}
					<option value={c.key}>{c.label}</option>
				{/each}
				{#if pre && !preCmd && commands.length}
					<option value={pre}>{pre} — 허용 목록에서 빠짐</option>
				{/if}
			</select>
			{#if preCmd}
				<p class="preview">
					띄우기 직전에 실행 데몬이 <b>샌드박스 밖</b>에서 <code>{preCmd.cmd}</code> 를 돌리고, 그 출력을 지시 끝에 붙인다 — 모델은 출력 글자만 받는다(DB · ssh 는 받지 않는다).
				</p>
			{:else if !commands.length}
				<p class="preview">이 대상의 허용 목록이 비었다 — 대상 설정 <code>vibe-ai.json</code> 의 <code>host_commands</code> 에 사람이 더한다.</p>
			{/if}
		</div>
		{/if}

		{#if err}<p class="err">{err}</p>{/if}
		{#if notice}<p class="preview">{notice}</p>{/if}

		<div class="end">
			{#if s0}
				<button class="danger" onclick={remove} disabled={busy}>지우기</button>
				<span class="sp"></span>
				<button onclick={runNow} disabled={busy} title="다음 예정은 그대로 두고 지금 한 번 띄운다">▶ 지금 실행</button>
			{:else}
				<span class="sp"></span>
			{/if}
			<button onclick={onclose} disabled={busy}>취소</button>
			<button class="go" onclick={save} disabled={busy || !prompt.trim() || typeof when === 'string'}>{busy ? '저장 중…' : '저장'}</button>
		</div>

		{#if s0?.history.length}
			<div class="hist">
				<h4>최근 기록</h4>
				{#each s0.history as h, i (i)}
					<div class="h {h.state}">
						<span class="when-at">{fmt(h.at)}</span>
						<span class="st">{HIST_LABEL[h.state]}{h.manual ? '(지금 실행)' : ''}</span>
						{#if h.run}
							<button class="link" onclick={() => (onopenrun(h.run!), onclose())}>{chat ? '대화 열기' : h.run}</button>
						{/if}
						{#if h.pre}<span class="note">{h.pre.key} {h.pre.timedOut ? '시간 초과' : `종료 ${h.pre.code}`} · {Math.round(h.pre.ms / 1000)}초</span>{/if}
						{#if h.note}<span class="note">{h.note}</span>{/if}
					</div>
				{/each}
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
		max-height: 88vh;
		overflow: auto;
		background: var(--bg-primary);
		border: 1px solid var(--border-color);
		border-radius: 12px;
		padding: 16px 18px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	h3,
	h4 {
		margin: 0;
	}
	h4 {
		font-size: 0.85rem;
		color: var(--text-secondary);
		margin-bottom: 4px;
	}
	.hint {
		color: var(--text-secondary);
		font-size: 0.83rem;
		margin: 0;
	}
	.f {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.f > span {
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--text-secondary);
	}
	input,
	textarea,
	select {
		font: inherit;
		font-size: 0.9rem;
		padding: 7px 9px;
		border-radius: 8px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
	}
	textarea {
		resize: vertical;
		min-height: 110px;
	}
	.when {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.cron {
		flex: 1;
		min-width: 220px;
		font-family: var(--font-mono, ui-monospace, monospace);
	}
	.days {
		display: flex;
		gap: 4px;
	}
	.day {
		width: 34px;
		padding: 5px 0;
	}
	.day.on {
		background: var(--accent, #2563eb);
		color: #fff;
		border-color: transparent;
	}
	.preview {
		margin: 0;
		font-size: 0.83rem;
		color: var(--text-secondary);
	}
	.preview.bad {
		color: var(--danger, #e5484d);
	}
	.prefs {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.prefs code {
		font-size: 0.8rem;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	.sw {
		position: relative;
		display: inline-flex;
		gap: 8px;
		align-items: center;
		font-size: 0.88rem;
		cursor: pointer;
		width: fit-content;
	}
	.sw input {
		position: absolute;
		opacity: 0;
		width: 1px;
		height: 1px;
	}
	.track {
		position: relative;
		flex: 0 0 auto;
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
	.sw-text {
		color: var(--text-secondary);
	}
	.err {
		color: var(--danger, #e5484d);
		margin: 0;
		font-size: 0.88rem;
	}
	.end {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	.sp {
		flex: 1;
	}
	button {
		padding: 6px 12px;
		border-radius: 8px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		font: inherit;
		font-size: 0.88rem;
		cursor: pointer;
	}
	button.small {
		padding: 3px 8px;
		font-size: 0.78rem;
	}
	button.go {
		background: var(--accent-color, #3b82f6);
		color: #fff;
		border-color: transparent;
	}
	button.danger {
		color: var(--danger, #e5484d);
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.hist {
		border-top: 1px solid var(--border-color);
		padding-top: 10px;
	}
	.h {
		display: flex;
		gap: 8px;
		align-items: baseline;
		font-size: 0.82rem;
		padding: 2px 0;
		flex-wrap: wrap;
	}
	.when-at {
		color: var(--text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.h.error .st,
	.h.missed .st {
		color: var(--color-warning, #f59e0b);
	}
	.note {
		color: var(--text-secondary);
	}
	button.link {
		border: 0;
		background: none;
		padding: 0;
		color: var(--accent, #2563eb);
		text-decoration: underline;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.8rem;
	}
</style>
