<script lang="ts">
	// [WHY 2026-12-11] 사용자 «vibe-ai 탭에 머신 상태» — 잡 대기열 화면의 호스트 카드(예산 막대 · 실측 · CPU · GPU)
	//   + AI 모델 칸(HostModels)을 이 앱의 탭 하나로. 데이터 = 대상 설정 host_budget 어댑터(lib/server/host-budget.ts · 읽기만).
	//   🔴 «사용» 은 표시만 — 바꾸기(sched_hosts.paused 쓰기)는 대상 저장소의 잡 대기열 도구에서. 잡 표(실행 · 대기 · 최근)도 거기.
	//   막대 색 = 잡 대기열 화면과 같은 dataviz 검증 팔레트(실행 예약 · 규약 밖 · 실측 힙 · 실측 캐시 · CPU) — 숫자 범례가 늘 붙는다.
	//   10초마다 invalidate('app:machines') · 실측이 2분 넘게 안 오면 흐리게.
	// [WHY 2026-12-17] 사용자 «머신에 로컬 에이전트 사용 예약 스위치 — 켜져 있으면 로컬 에이전트 띄울 수 있는 메모리 예약».
	//   GPU 호스트 카드마다 «에이전트 예약» 스위치(폼 동작 ?/reserve → 장부 agent_reserve_gb). 켜면 잡 대기열이 그 몫(LOAD_NEED_GB)을
	//   비워 두고(규약 밖 = max(실측, 예약)), 막대에 빗금 조각 «에이전트 예약(비워 둠)»이 붙는다. 도는 잡은 그대로라 켠 직후엔
	//   «모델 자리»가 문턱보다 작을 수 있다 — 잡이 끝나며 찬다(카드가 그 상태를 말한다).
	// [WHY 2026-12-19] 사용자 «로컬 에이전트 예약을 10GB 단위로 조절할수 있게» — 켜져 있으면 크기를 고른다(RESERVE_STEP_GB 씩 · 한 단위 ~ 예산).
	//   «지금 올릴 수 있다» = 모델 자리 ≥ 고른 예약.
	// [WHY 2026-12-19] 사용자 «- + 로 고치게 하지말고 스크롤바 같은걸로» — 10GB 눈금 슬라이더(input range). 끄는 동안은 값만 보이고
	//   놓을 때(change) 한 번 보낸다. 눈금 밑에 모델 문턱(Qwen4 · 나노)을 적는다. 폼 칸: 스위치 = toggle(on · off) · 슬라이더 = gb.
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import HostModels from '#lib/components/HostModels.svelte';
	import { hostName } from '#lib/host-names.svelte.ts';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let pendingHost = $state<string | null>(null);
	let drafts = $state<Record<string, number>>({}); // 끄는 중인 슬라이더 값(호스트별) — 놓으면 보내고 지운다(10초 갱신이 끄는 손을 되돌리지 않게)

	let nowMs = $state(Date.now());
	let auto = $state(true);
	onMount(() => {
		const tick = setInterval(() => (nowMs = Date.now()), 1000);
		const refresh = setInterval(() => {
			if (auto && document.visibilityState === 'visible') invalidate('app:machines');
		}, 10000);
		return () => {
			clearInterval(tick);
			clearInterval(refresh);
		};
	});

	const ORDER = ['gpu2', 'gpu1', 'mac'];
	const rank = (h: string) => (ORDER.indexOf(h) < 0 ? ORDER.length : ORDER.indexOf(h));
	const MODEL_HOSTS = new Set(['gpu2', 'gpu1', 'mac']); // HostModels 가 아는 호스트(lib/llm-hosts)
	const machines = $derived((data.ok ? (data.machines ?? []) : []).slice().sort((a, b) => rank(a.host) - rank(b.host)));
	type M = (typeof machines)[number];

	const gb = (x: number | null | undefined) => (x == null ? '-' : `${Number(x).toFixed(1)}`);
	function dur(sec: number): string {
		const s = Math.max(0, sec);
		if (s < 60) return `${Math.round(s)}초`;
		if (s < 3600) return `${Math.round(s / 60)}분`;
		if (s < 86400) return `${(s / 3600).toFixed(1)}시간`;
		return `${(s / 86400).toFixed(1)}일`;
	}
	const since = (iso: string | null) => (iso ? dur((nowMs - Date.parse(iso)) / 1000) : '-');
	const stale = (iso: string | null) => iso != null && nowMs - Date.parse(iso) > 120_000;
	const pct = (part: number, whole: number) => (whole > 0 ? Math.max(0, (part / whole) * 100) : 0);
	const used = (x: M) => x.runGb + (x.unmanagedGb ?? 0) + x.heldGb;
	// [WHY 2026-12-17] 빨간색(카드 테두리 · 여유 음수) = 실제로 쓰는 몫(실행 예약 + 규약 밖)이 예산을 넘을 때만. 에이전트 예약 때문에 여유가
	//   음수인 것은 «새 잡이 예약을 비켜 기다린다»일 뿐이라 흐린 글씨로(실측: 한 호스트 실행 76 + 예약 50 → 여유 −10 이 초과처럼 빨갛게 보였다).
	const overrun = (x: M) => x.budgetGb != null && x.runGb + (x.unmanagedGb ?? 0) > x.budgetGb;
	const canReserve = (x: M) => data.ok && x.budgetGb != null && data.reserveHosts.includes(x.host);
	const gpuVal = (g: NonNullable<M['gpu']>) =>
		`${g.util != null ? `${Math.round(g.util)}%` : '—'} · ${g.power != null ? `${Math.round(g.power)}W` : '—'} · ${g.temp != null ? `${Math.round(g.temp)}°C` : '—'}`;
</script>

<svelte:head><title>Machines · vibe-ai</title></svelte:head>

<div class="page">
	<header class="page-head">
		<div>
			<h1>머신 상태</h1>
			<p class="sub">
				호스트마다 «실행 예약 + max(규약 밖, 에이전트 예약) + 새 예약 ≤ 예산»일 때만 잡이 들어간다 · AI 모델도 같은 메모리를 쓴다
				{#if data.ok} · {since(data.serverNow)} 전 갱신{/if}
			</p>
		</div>
		<label class="auto">
			<input type="checkbox" bind:checked={auto} />
			10초 자동 갱신
		</label>
	</header>

	{#if !data.ok}
		<div class="error">머신 상태를 읽지 못했다 — {data.error}</div>
	{:else if data.machines == null}
		<div class="empty">이 대상은 머신 예산을 두지 않는다(대상 설정 <code>host_budget.kind = none</code>).</div>
	{:else if machines.length === 0}
		<div class="empty">머신 표가 비어 있다.</div>
	{:else}
		<section class="hosts">
			{#each machines as x (x.host)}
				{@const scale = Math.max(x.budgetGb ?? 0, used(x))}
				<div class="host" class:paused={x.paused} class:over={overrun(x)}>
					<div class="host-head">
						<h2>{hostName(x.host)}</h2>
						<span class="use" class:off={x.paused} title="표시만 — 바꾸기는 대상 저장소의 잡 대기열 도구에서">
							{x.paused ? '사용 안 함' : '✅ 사용'}
						</span>
						{#if x.workerAlive === true}<span class="badge" title="공용 대기열 워커가 살아 있다">👷 워커</span>
						{:else if x.workerAlive === false}<span class="badge dim" title="워커가 60초 넘게 안 보인다 — 공용 잡을 안 집는다">워커 없음</span>{/if}
						{#if x.budgetGb != null}<span class="host-cap">예산 {gb(x.budgetGb)} GB{#if x.maxJobs != null} · 동시 {x.runN}/{x.maxJobs}잡{/if}</span>{/if}
					</div>

					{#if canReserve(x) && data.ok}
						{@const on = x.agentReserveGb != null}
						{@const cur = x.agentReserveGb ?? 0}
						{@const step = data.reserveStepGb}
						{@const maxGb = Math.floor((x.budgetGb ?? 0) / step) * step}
						{@const ready = on && x.agentRoomGb >= cur}
						{@const busy = pendingHost === x.host || !x.reserveReady}
						<form
							method="POST"
							action="?/reserve"
							class="reserve"
							class:on
							use:enhance={() => {
								pendingHost = x.host;
								return async ({ update }) => {
									await update({ reset: false });
									delete drafts[x.host];
									pendingHost = null;
								};
							}}
						>
							<input type="hidden" name="host" value={x.host} />
							<button
								type="submit"
								name="toggle"
								value={on ? 'off' : 'on'}
								class="switch"
								role="switch"
								aria-checked={on}
								aria-label="로컬 에이전트 예약"
								disabled={busy}
								title={on ? '끄면 잡 대기열이 이 몫도 다시 쓴다' : `켜면 잡 대기열이 ${data.reserveGb}GB 를 비워 둔다 — 도는 잡은 그대로`}
							>
								<span class="knob"></span>
							</button>
							<div class="reserve-text">
								<strong>🤖 로컬 에이전트 예약</strong>
								<span class="muted">
									{#if !x.reserveReady}장부에 예약 칸이 아직 없다 — 대상 저장소의 잡 대기열 마이그레이션 뒤에 켤 수 있다
									{:else if pendingHost === x.host}바꾸는 중…
									{:else if !on}꺼짐 — 켜면 잡이 {data.reserveGb} GB 를 비워 둔다
									{:else if ready}{gb(cur)} GB 확보 · 지금 올릴 수 있다
									{:else}{gb(cur)} GB 예약 · 도는 잡이 끝나기를 기다리는 중(모델 자리 {gb(x.agentRoomGb)} / {gb(cur)} GB){/if}
								</span>
							</div>
							{#if on && maxGb > step}
								{@const shown = drafts[x.host] ?? cur}
								{@const at = (v: number) => (v - step) / (maxGb - step)}
								<div class="slider">
									<div class="slider-row">
										<input
											type="range"
											name="gb"
											min={step}
											max={maxGb}
											{step}
											value={shown}
											list={`reserve-ticks-${x.host}`}
											disabled={busy}
											aria-label="예약 크기(GB)"
											aria-valuetext={`${shown} GB`}
											oninput={(e) => (drafts[x.host] = Number(e.currentTarget.value))}
											onchange={(e) => e.currentTarget.form?.requestSubmit()}
										/>
										<span class="step-val" class:draft={drafts[x.host] != null && drafts[x.host] !== cur}>{shown}<small>GB</small></span>
									</div>
									<datalist id={`reserve-ticks-${x.host}`}>
										{#each Array.from({ length: maxGb / step }, (_, i) => (i + 1) * step) as v (v)}<option value={v}></option>{/each}
									</datalist>
									<div class="marks" aria-hidden="true">
										<span style:--at={0}>{step}</span>
										{#each [{ v: data.reserveGb, label: 'Qwen4' }, { v: data.nanoNeedGb, label: '나노' }].filter((m) => m.v > step && m.v < maxGb) as m (m.label)}
											<span class="model" class:met={shown >= m.v} style:--at={at(m.v)}>{m.label} {m.v}</span>
										{/each}
										<span style:--at={1}>{maxGb}</span>
									</div>
								</div>
							{/if}
						</form>
						{#if form && 'error' in form && form.host === x.host}<p class="reserve-err">{form.error}</p>{/if}
					{/if}

					{#if x.budgetGb != null}
						<div class="meter" role="img" aria-label={`${hostName(x.host)} 메모리: 실행 ${gb(x.runGb)}, 규약 밖 ${gb(x.unmanagedGb)}, 여유 ${gb(x.freeGb)} GB`}>
							{#if x.runGb > 0}<span class="seg run" style:width={`${pct(x.runGb, scale)}%`} title={`실행 예약 ${gb(x.runGb)} GB`}></span>{/if}
							{#if (x.unmanagedGb ?? 0) > 0}<span class="seg unman" style:width={`${pct(x.unmanagedGb ?? 0, scale)}%`} title={`규약 밖 ${gb(x.unmanagedGb)} GB`}></span>{/if}
							{#if x.heldGb > 0}<span class="seg held" style:width={`${pct(x.heldGb, scale)}%`} title={`에이전트 예약(비워 둠) ${gb(x.heldGb)} GB`}></span>{/if}
						</div>
						<dl class="legend">
							<div>
								<dt><i class="sw run"></i>실행 예약</dt>
								<dd>{gb(x.runGb)} GB · {x.runN}잡{#if x.shares.length}<span class="muted" title="공유 타임라인 캐시 — 이름마다 한 번 · 장부는 절반만 센다"> · 공유 {x.shares.map((s) => `${s.name} ${gb(s.gb)}(장부 ${gb(s.counted)})`).join(', ')}</span>{/if}</dd>
							</div>
							<div>
								<dt><i class="sw unman"></i>규약 밖</dt>
								<dd>{gb(x.unmanagedGb ?? 0)} GB <span class="muted">· {x.observedAt ? `${since(x.observedAt)} 전 관측` : '관측 없음'}</span></dd>
							</div>
							{#if x.agentReserveGb != null}
								<div title="에이전트 예약 가운데 아직 모델이 안 쓰는 몫 — 모델이 올라가면 규약 밖(실측)이 이 몫을 대신한다">
									<dt><i class="sw held"></i>에이전트 예약</dt>
									<dd>{gb(x.heldGb)} GB <span class="muted">· 예약 {gb(x.agentReserveGb)}</span></dd>
								</div>
							{/if}
							<div class="total"><dt>여유</dt><dd class:neg={x.freeGb < 0 && overrun(x)} class:held-neg={x.freeGb < 0 && !overrun(x)} title={x.freeGb < 0 && !overrun(x) ? '에이전트 예약만큼 비워 두는 중 — 새 잡은 도는 잡이 끝나기를 기다린다' : undefined}>{gb(x.freeGb)} / {gb(x.budgetGb)} GB</dd></div>
							<div><dt>대기</dt><dd>{x.queuedN}잡{x.poolN ? ` + 공용 ${x.poolN}` : ''}</dd></div>
						</dl>
					{:else}
						<dl class="legend"><div class="total"><dt>여유</dt><dd class:neg={x.freeGb < 0}>{gb(x.freeGb)} GB</dd></div></dl>
					{/if}

					{#if x.real}
						{@const r = x.real}
						<div class="real" class:stale={stale(r.at)}>
							<div class="meter thin" role="img" aria-label={`${hostName(x.host)} 실측 메모리: 힙 ${gb(r.anon)}, 캐시 ${gb(r.cache)} / 상한 ${gb(r.limit)} GB`}>
								<span class="seg anon" style:width={`${pct(r.anon, r.limit)}%`} title={`힙(회수 안 됨) ${gb(r.anon)} GB`}></span>
								<span class="seg cache" style:width={`${pct(r.cache, r.limit)}%`} title={`페이지 캐시(모자라면 회수) ${gb(r.cache)} GB`}></span>
							</div>
							<dl class="legend">
								<div title="회수되지 않는 메모리 — 사용자 슬라이스 cgroup anon(맥 = 익명 + 고정 + 압축기)"><dt><i class="sw anon"></i>실측 힙</dt><dd>{gb(r.anon)} GB</dd></div>
								<div title="페이지 캐시 — 모자라면 커널이 회수"><dt><i class="sw cache"></i>실측 캐시</dt><dd>{gb(r.cache)} GB <span class="muted">· {since(r.at)} 전</span></dd></div>
								<div class="total" title="사용자 슬라이스 cgroup(맥 = vm_stat) — 커널 OOM 이 이 상한과 비교한다">
									<dt>실측 / 상한</dt><dd class:neg={r.anon > r.limit * 0.9}>{gb(r.anon + r.cache)} / {gb(r.limit)} GB</dd>
								</div>
							</dl>
						</div>
					{:else}
						<p class="real-none muted">실측 없음 — 워커·잡이 이 호스트에서 돌 때 10초마다 잰다</p>
					{/if}

					{#if x.cpu}
						{@const c = x.cpu}
						{@const cp = Math.min(100, pct(c.busy, c.cores))}
						<div class="gauge-block" class:stale={stale(c.at)} title="호스트 전체 — 직전 표본 구간에 바빴던 코어 수 / 논리 코어 수">
							<div class="gauge-head"><span>CPU</span><span class="gauge-val">{gb(c.busy)} / {c.cores} 코어 · {Math.round(cp)}%</span></div>
							<div class="gauge" role="meter" aria-label={`${hostName(x.host)} CPU`} aria-valuemin={0} aria-valuemax={c.cores} aria-valuenow={c.busy}>
								<span class="gauge-fill" style:width={`${cp}%`}></span>
							</div>
						</div>
					{/if}
					<div class="gauge-block" class:stale={stale(x.gpu?.at ?? null)} title="nvidia-smi — 사용률 · 전력 · 온도(첫 GPU · 리눅스 GPU 호스트만)">
						<div class="gauge-head"><span>GPU</span><span class="gauge-val">{x.gpu ? gpuVal(x.gpu) : '—'}</span></div>
						{#if x.gpu && x.gpu.util != null}
							<div class="gauge" role="meter" aria-label={`${hostName(x.host)} GPU 사용률`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(x.gpu.util)}>
								<span class="gauge-fill" style:width={`${Math.min(100, x.gpu.util)}%`}></span>
							</div>
						{/if}
					</div>

					{#if x.note}<p class="note">{x.note}</p>{/if}
					{#if MODEL_HOSTS.has(x.host)}<HostModels host={x.host as 'gpu2' | 'gpu1' | 'mac'} />{/if}
				</div>
			{/each}
		</section>
	{/if}
</div>

<style>
	.page {
		--seg-run: #2a78d6;
		--seg-unman: #1baf7a;
		--seg-anon: #eda100;
		--seg-cache: #e87ba4;
		--seg-cpu: #6250d6;
		--seg-held: #1baf7a;
		padding: 1.5rem;
		max-width: 1280px;
		margin: 0 auto;
		color: var(--text-primary);
	}
	:global(:root[class='dark']) .page {
		--seg-run: #3987e5;
		--seg-unman: #199e70;
		--seg-anon: #c98500;
		--seg-cache: #d55181;
		--seg-cpu: #9085e9;
		--seg-held: #199e70;
	}
	.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; }
	.page-head h1 { font-size: 1.6rem; margin-bottom: 0.2rem; }
	.sub { color: var(--text-secondary); font-size: 0.88rem; }
	.auto { display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.85rem; color: var(--text-secondary); white-space: nowrap; }
	.error { margin: 1rem 0; padding: 0.8rem 1rem; border: 1px solid var(--color-error); border-radius: 0.5rem; color: var(--color-error); }
	.empty { margin: 1rem 0; color: var(--text-secondary); }

	.hosts { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 1rem; margin: 1.25rem 0; align-items: start; }
	.host { background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 0.6rem; padding: 1rem 1.1rem; }
	.host.paused { border-style: dashed; opacity: 0.75; }
	.host.over { border-color: var(--color-error); }
	.host-head { display: flex; align-items: baseline; gap: 0.6rem; flex-wrap: wrap; margin-bottom: 0.7rem; }
	.host-head h2 { font-size: 1.15rem; }
	.host-cap { margin-left: auto; font-size: 0.8rem; color: var(--text-secondary); }
	.use { font-size: 0.78rem; font-weight: 600; padding: 0.1rem 0.55rem; border-radius: 999px; border: 1px solid var(--color-success); color: var(--color-success); }
	.use.off { border-color: var(--border-color); color: var(--text-secondary); }
	.badge { font-size: 0.75rem; font-weight: 500; padding: 0.05rem 0.5rem; border: 1px solid var(--border-color); border-radius: 999px; color: var(--text-primary); }
	.badge.dim { color: var(--text-secondary); }
	.note { margin-top: 0.6rem; font-size: 0.78rem; color: var(--text-secondary); }

	.meter { display: flex; gap: 2px; height: 14px; border-radius: 4px; background: var(--grid-color); overflow: hidden; }
	.meter.thin { height: 8px; }
	.seg { display: block; height: 100%; min-width: 3px; }
	.seg.run, .sw.run { background: var(--seg-run); }
	.seg.unman, .sw.unman { background: var(--seg-unman); }
	.seg.anon, .sw.anon { background: var(--seg-anon); }
	.seg.cache, .sw.cache { background: var(--seg-cache); }
	/* 에이전트 예약(비워 둠) = 규약 밖과 같은 색의 빗금 — 모델이 올라가면 실선(규약 밖)이 이 자리를 채운다 */
	.seg.held, .sw.held { background: repeating-linear-gradient(135deg, var(--seg-held) 0 3px, transparent 3px 6px); box-shadow: inset 0 0 0 1px var(--seg-held); }

	.reserve { display: flex; align-items: center; gap: 0.6rem; margin: -0.2rem 0 0.75rem; padding: 0.45rem 0.6rem; border: 1px solid var(--border-color); border-radius: 0.5rem; }
	.reserve.on { border-color: var(--seg-held); }
	.reserve-text { flex: 1; min-width: 0; display: grid; gap: 0.05rem; font-size: 0.82rem; line-height: 1.3; }
	.reserve-text .muted { font-size: 0.78rem; }
	.reserve { flex-wrap: wrap; }
	.slider { flex-basis: 100%; display: grid; gap: 0.1rem; padding: 0.15rem 0 0.05rem; }
	.slider-row { display: flex; align-items: center; gap: 0.6rem; }
	.slider input[type='range'] { flex: 1; min-width: 0; margin: 0; accent-color: var(--seg-held); cursor: pointer; }
	.slider input[type='range']:disabled { cursor: progress; opacity: 0.6; }
	.step-val { min-width: 3.4rem; text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; font-size: 0.9rem; }
	.step-val.draft { color: var(--seg-held); }
	.step-val small { margin-left: 0.1rem; font-weight: 400; font-size: 0.7rem; opacity: 0.7; }
	/* 눈금 글자 — 엄지(약 16px)의 가운데에 맞춘다: 왼끝 8px + (폭 − 16px) × 비율. 값 칸(3.4rem + 간격)만큼 오른쪽이 짧다 */
	.marks { position: relative; height: 1rem; margin-right: calc(3.4rem + 0.6rem); font-size: 0.68rem; color: var(--text-secondary); }
	.marks span { position: absolute; left: calc(8px + (100% - 16px) * var(--at)); transform: translateX(-50%); white-space: nowrap; font-variant-numeric: tabular-nums; }
	.marks .model { font-weight: 600; }
	.marks .model.met { color: var(--seg-held); opacity: 1; }
	.reserve-err { margin: -0.5rem 0 0.75rem; font-size: 0.78rem; color: var(--color-error); }
	.switch { flex: none; position: relative; width: 36px; height: 20px; border-radius: 999px; border: none; padding: 0; cursor: pointer; background: var(--grid-color); transition: background 0.15s; }
	.switch[aria-checked='true'] { background: var(--seg-held); }
	.switch:disabled { opacity: 0.6; cursor: progress; }
	.switch .knob { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--bg-primary); box-shadow: 0 1px 2px rgb(0 0 0 / 0.25); transition: left 0.15s; }
	.switch[aria-checked='true'] .knob { left: 18px; }
	.switch:focus-visible { outline: 2px solid var(--seg-run); outline-offset: 2px; }
	.real { margin-top: 0.75rem; padding-top: 0.6rem; border-top: 1px solid var(--border-color); }
	.real.stale, .gauge-block.stale { opacity: 0.5; }
	.real .legend { margin-top: 0.4rem; }
	.real-none { margin-top: 0.5rem; font-size: 0.8rem; }
	.legend { margin-top: 0.75rem; display: grid; gap: 0.25rem; font-size: 0.85rem; }
	.legend > div { display: flex; justify-content: space-between; gap: 0.5rem; }
	.legend dt { color: var(--text-secondary); display: inline-flex; align-items: center; gap: 0.4rem; }
	.legend dd { font-family: var(--font-mono); text-align: right; }
	.legend .total { font-weight: 600; border-top: 1px solid var(--border-color); padding-top: 0.25rem; margin-top: 0.15rem; }
	.sw { display: inline-block; width: 10px; height: 10px; border-radius: 2px; }

	.gauge-block { margin-top: 0.75rem; padding-top: 0.6rem; border-top: 1px solid var(--border-color); }
	.gauge-head { display: flex; justify-content: space-between; gap: 0.5rem; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.4rem; }
	.gauge-val { font-family: var(--font-mono); }
	.gauge { position: relative; height: 12px; border-radius: 6px; background: var(--grid-color); overflow: hidden; }
	.gauge-fill { display: block; height: 100%; min-width: 3px; border-radius: 6px; background: var(--seg-cpu); }
	.gauge::after { content: ''; position: absolute; inset: 0; pointer-events: none;
		background: repeating-linear-gradient(to right, transparent 0 calc(25% - 2px), var(--bg-primary) calc(25% - 2px) 25%); }
	.muted { color: var(--text-secondary); font-weight: 400; font-size: 0.85rem; }
	.neg { color: var(--color-error); }
	.held-neg { color: var(--text-secondary); }
	code { font-family: var(--font-mono); font-size: 0.85em; }

	@media (max-width: 640px) {
		.page { padding: 1rem; }
		.host-cap { margin-left: 0; width: 100%; }
	}
</style>
