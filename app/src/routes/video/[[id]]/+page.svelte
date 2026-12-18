<script lang="ts">
	// [WHY 2026-12-18] 사용자 «Vibe-Ai 에 Video 탭을 만들어서 영상 생성해 볼 수 있게». gpu1 그림 서버의 영상 모델(MiniMax-H3 FL2VA · ComfyUI 자식)로
	//   글(+첫 프레임 그림) → 소리 붙은 영상. 한 편에 수 분 ⇒ «생성» = 잡 넣기(gpu1 이 줄 세운다) · 이 화면이 3초마다 잡을 물어
	//   끝나면 저장된 영상을 연다. 잡 목록은 localStorage 에 둔다 — 새로고침·탭 닫기 뒤에도 다시 물어 가져온다(gpu1 은 끝난 잡을 1시간 둔다).
	//   주소 = /video/<파일 이름(확장자 뺀)> — 그림 탭과 같은 모양(새로고침·링크가 같은 영상을 연다).
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { hostName } from '#lib/host-names.svelte.ts';
	import HostModels from '#lib/components/HostModels.svelte';
	import {
		VIDEO_ASPECTS,
		VIDEO_QUALITIES,
		VIDEO_SECONDS,
		VIDEO_STEPS,
		isAspect,
		isQuality,
		type VideoAspect,
		type VideoMeta,
		type VideoParams,
		type VideoQuality
	} from '#lib/video-options.ts';

	type Job = { id: string; params: VideoParams; first: boolean; state: string; created: number; run_at?: number; error?: string; size?: string };
	type Status = { busy?: boolean; active?: string | null; loaded_models?: string[]; loading_model?: string | null };
	const KEY = 'video-gen:form';
	const JOBS = 'video-gen:jobs';
	const ACTIVE = ['queued', 'loading', 'running'];
	const FIRST_MAX = 4_200_000;

	let prompt = $state('');
	let aspect = $state<VideoAspect>('16:9');
	let quality = $state<VideoQuality>('480p');
	let seconds = $state(VIDEO_SECONDS.def);
	let steps = $state(VIDEO_STEPS.def);
	let turbo = $state(false);
	let lora = $state('');
	let loraStrength = $state(0.8);
	let seed = $state('');
	let first = $state<string | null>(null); // data URL
	let loras = $state<string[]>([]);
	let turboOk = $state(false);
	let lorasErr = $state('');
	let jobs = $state<Job[]>([]);
	let history = $state<VideoMeta[]>([]);
	let loaded = $state(false);
	let err = $state('');
	let sending = $state(false);
	let status = $state<Status | null>(null);
	let now = $state(Date.now());
	let fileInput: HTMLInputElement | undefined = $state();

	const stem = (n: string) => n.replace(/\.mp4$/, '');
	const vidUrl = (n: string) => `/video/${stem(n)}`;
	const fileUrl = (n: string) => `/api/video/file/${n}`;
	let id = $derived(page.params.id ?? '');
	let cur = $derived(id ? (history.find((m) => stem(m.name) === id) ?? null) : null);
	const secs = (t: number) => Math.max(0, Math.floor((now - t) / 1000));
	const fmtS = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}분 ${Math.round((ms % 60_000) / 1000)}초` : `${(ms / 1000).toFixed(1)}초`);
	const videoLoaded = $derived(!!status?.loaded_models?.includes('video'));

	function save() {
		localStorage.setItem(KEY, JSON.stringify({ aspect, quality, seconds, steps, turbo, lora, loraStrength, seed }));
	}
	function saveJobs() {
		localStorage.setItem(JOBS, JSON.stringify(jobs));
	}
	function setJob(jid: string, p: Partial<Job>) {
		jobs = jobs.map((j) => (j.id === jid ? { ...j, ...p } : j));
		saveJobs();
	}

	async function loadStatus() {
		const j = await fetch('/api/image/status')
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		status = j;
	}
	async function loadHistory() {
		const h: VideoMeta[] | null = await fetch('/api/video/history')
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		if (!h) return;
		history = h;
		loaded = true;
	}
	async function loadLoras() {
		lorasErr = '';
		try {
			const r = await fetch('/api/video/loras');
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			loras = j.loras ?? [];
			turboOk = !!j.turbo;
			if (!j.installed) lorasErr = `${hostName('gpu1')} 에 ComfyUI 가 없다 — hosts/image/comfy-video-setup.sh`;
			if (lora && !loras.includes(lora)) lora = '';
		} catch (e) {
			lorasErr = (e as Error).message;
		}
	}

	function currentParams(): VideoParams {
		return {
			prompt: prompt.trim(),
			aspect,
			quality,
			seconds: Number(seconds),
			steps: Number(steps),
			turbo,
			lora: lora || null,
			lora_strength: Number(loraStrength),
			seed: seed.trim() === '' ? null : Number(seed)
		};
	}

	// [WHY 2026-12-18] 사용자 «생성 버튼 누르거나 새로고침하면 프롬프트가 사라져야»(Image 탭과 같이) — 프롬프트는 남기지 않고,
	//   잡이 들어가면 입력칸을 비운다(넣기에 실패하면 그대로 두어 다시 누를 수 있게).
	async function generate() {
		if (sending || !prompt.trim()) return;
		err = '';
		save();
		sending = true;
		const params = currentParams();
		try {
			const r = await fetch('/api/video/generate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...params, first_frame: first })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			jobs = [{ id: j.id, params: { ...params, seed: j.seed ?? params.seed }, first: !!first, state: j.state, created: Date.now(), size: `${j.width}×${j.height}·${j.frames}f` }, ...jobs];
			saveJobs();
			prompt = '';
			strip?.scrollTo({ left: 0, behavior: 'smooth' });
		} catch (e) {
			err = `요청 실패: ${(e as Error).message}`;
		} finally {
			sending = false;
		}
	}

	let polling = false;
	async function poll() {
		if (polling) return;
		polling = true;
		try {
			for (const job of jobs.filter((j) => ACTIVE.includes(j.state))) {
				const r = await fetch(`/api/video/jobs/${job.id}`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ ...job.params, first_frame: job.first })
				}).catch(() => null);
				if (!r) continue; // 앱 서버가 잠깐 안 닿는다 — 다음 바퀴에
				const j = await r.json().catch(() => ({}));
				if (r.status === 404) {
					setJob(job.id, { state: 'error', error: j.error ?? '잡이 사라졌다' });
					continue;
				}
				if (!r.ok) continue; // gpu1 이 잠깐 안 닿는다(터널) — 다음 바퀴에
				if (j.state === 'saved') {
					jobs = jobs.filter((x) => x.id !== job.id);
					saveJobs();
					if (!history.some((m) => m.name === j.meta.name)) history = [j.meta, ...history];
					if (!id) goto(vidUrl(j.meta.name), { reset: false });
					loadStatus();
				} else {
					setJob(job.id, { state: j.state, error: j.error, run_at: j.run_at ? j.run_at * 1000 : undefined, size: j.width ? `${j.width}×${j.height}·${j.frames}f` : job.size });
				}
			}
		} finally {
			polling = false;
		}
	}

	async function drop(job: Job) {
		if (job.state === 'running' && !confirm('그리는 중인 영상을 멈출까?')) return;
		await fetch(`/api/video/jobs/${job.id}`, { method: 'DELETE' }).catch(() => {});
		jobs = jobs.filter((j) => j.id !== job.id);
		saveJobs();
	}

	async function remove(m: VideoMeta) {
		if (!confirm(`이 영상을 지울까? 되돌릴 수 없다.\n\n${m.prompt.slice(0, 120)}`)) return;
		const r = await fetch(`/api/video/file/${m.name}`, { method: 'DELETE' });
		if (!r.ok && r.status !== 404) {
			err = `삭제 실패: ${(await r.json().catch(() => ({}))).error ?? r.status}`;
			return;
		}
		const i = history.findIndex((x) => x.name === m.name);
		const wasCur = cur?.name === m.name;
		history = history.filter((x) => x.name !== m.name);
		if (wasCur) {
			const next = history[Math.min(i, history.length - 1)];
			goto(next ? vidUrl(next.name) : '/video', { replace: true, reset: false });
		}
	}

	function reuse(m: VideoMeta) {
		prompt = m.prompt;
		if (isAspect(m.aspect)) aspect = m.aspect;
		if (isQuality(m.quality)) quality = m.quality;
		seconds = m.seconds;
		steps = m.steps;
		turbo = m.turbo;
		lora = m.lora && loras.includes(m.lora) ? m.lora : '';
		loraStrength = m.lora_strength;
		seed = String(m.seed);
		save();
	}

	function setFirst(f: File | undefined) {
		if (!f || !f.type.startsWith('image/')) return;
		const rd = new FileReader();
		rd.onload = () => {
			const u = String(rd.result);
			if (u.length > FIRST_MAX) err = '첫 프레임 그림이 전송 상한(4.2MB)을 넘는다 — 줄여서';
			else first = u;
		};
		rd.readAsDataURL(f);
	}
	function onPaste(e: ClipboardEvent) {
		const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
		if (f) {
			e.preventDefault();
			setFirst(f);
		}
	}
	function onKey(e: KeyboardEvent) {
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			generate();
		}
	}

	const stateLabel = (j: Job) =>
		j.state === 'queued'
			? `대기 (${secs(j.created)}초)`
			: j.state === 'loading'
				? `모델 올리는 중 (${secs(j.created)}초)`
				: j.state === 'running'
					? `만드는 중 (${secs(j.run_at ?? j.created)}초)`
					: j.state === 'cancelled'
						? '멈춤'
						: '실패';

	// 한 줄 목록 — 세로 휠을 가로 스크롤로(그림 탭과 같다)
	let strip: HTMLDivElement | undefined = $state();
	$effect(() => {
		const el = strip;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
			e.preventDefault();
			el.scrollLeft += e.deltaY;
		};
		el.addEventListener('wheel', onWheel, { passive: false });
		return () => el.removeEventListener('wheel', onWheel);
	});

	onMount(() => {
		try {
			const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
			if (isAspect(s.aspect)) aspect = s.aspect;
			if (isQuality(s.quality)) quality = s.quality;
			if (Number(s.seconds)) seconds = Number(s.seconds);
			if (Number(s.steps)) steps = Number(s.steps);
			turbo = s.turbo === true;
			lora = typeof s.lora === 'string' ? s.lora : '';
			if (s.loraStrength != null) loraStrength = Number(s.loraStrength);
			seed = s.seed ?? '';
			jobs = JSON.parse(localStorage.getItem(JOBS) ?? '[]');
		} catch {
			/* 처음 */
		}
		loadStatus();
		loadHistory();
		loadLoras();
		poll();
		const t = setInterval(() => (now = Date.now()), 500);
		const pt = setInterval(poll, 3000);
		const st = setInterval(loadStatus, 15_000);
		return () => {
			clearInterval(t);
			clearInterval(pt);
			clearInterval(st);
		};
	});
</script>

<svelte:head><title>영상 생성 · vibe-ai</title></svelte:head>

<div class="vid">
	<aside class="form" onpaste={onPaste}>
		<div class="status">
			{#if !status}
				<span class="dot wait"></span> {hostName('gpu1')} 연결 중…
			{:else}
				<span class="dot ok"></span>
				{#if status.loading_model === 'video'}영상 모델 띄우는 중…{:else if status.busy && status.active === 'video'}<span class="hot">영상 만드는 중</span>{:else if status.busy}그림 그리는 중 — 끝나면 영상 차례{:else if videoLoaded}<span class="hot">영상 모델 떠 있음</span>{:else}대기 · 첫 편에 영상 모델을 띄운다(가중치 ~40GB 적재 포함 수 분){/if}
			{/if}
		</div>
		<p class="mnote">MiniMax-H3 FL2VA(ComfyUI) — 글로 소리 붙은 영상을 만든다. 첫 프레임 그림을 넣으면 그 그림에서 시작한다.</p>

		<label class="lbl" for="prompt">프롬프트</label>
		<p class="mnote">영어가 가장 잘 먹힌다 · 장면·카메라·소리를 시간 순으로 자세히</p>
		<textarea id="prompt" bind:value={prompt} onkeydown={onKey} rows="9" placeholder="Realistic live-action look: a rainy neon street at night, a woman in a red coat walks toward the camera… Audio: rain, distant traffic."></textarea>

		<div class="row">
			<label class="lbl" for="aspect">비율</label>
			<select id="aspect" bind:value={aspect} onchange={save}>
				{#each VIDEO_ASPECTS as a (a)}<option value={a}>{a}</option>{/each}
			</select>
		</div>
		<div class="row">
			<label class="lbl" for="quality">화질</label>
			<select id="quality" bind:value={quality} onchange={save}>
				{#each VIDEO_QUALITIES as q (q.id)}<option value={q.id}>{q.label}</option>{/each}
			</select>
		</div>
		<div class="row">
			<label class="lbl" for="secs">길이</label>
			<input id="secs" type="range" min={VIDEO_SECONDS.min} max={VIDEO_SECONDS.max} step="1" bind:value={seconds} oninput={save} />
			<span class="val">{seconds}초</span>
		</div>
		<div class="row">
			<label class="lbl" for="steps">단계</label>
			<input id="steps" type="number" min={VIDEO_STEPS.min} max={VIDEO_STEPS.max} bind:value={steps} oninput={save} disabled={turbo} />
			<label class="chk" title={turboOk ? '8 단계 증류 LoRA — 빠르지만 품질이 조금 떨어진다' : 'turbo LoRA 파일이 gpu1 에 없다'}>
				<input type="checkbox" bind:checked={turbo} onchange={save} disabled={!turboOk} /> turbo(8단계)
			</label>
		</div>
		<div class="row">
			<label class="lbl" for="lora">LoRA</label>
			<select id="lora" bind:value={lora} onchange={save}>
				<option value="">없음</option>
				{#each loras as l (l)}<option value={l}>{l.replace(/\.safetensors$/, '')}</option>{/each}
			</select>
		</div>
		{#if lora}
			<div class="row">
				<label class="lbl" for="ls">강도</label>
				<input id="ls" type="range" min="0" max="1.5" step="0.05" bind:value={loraStrength} oninput={save} />
				<span class="val">{Number(loraStrength).toFixed(2)}</span>
			</div>
		{/if}
		{#if lorasErr}<p class="err">{lorasErr}</p>{:else}<p class="mnote">LoRA = {hostName('gpu1')} <code>~/ComfyUI/models/loras/</code> 의 .safetensors</p>{/if}
		<div class="row">
			<label class="lbl" for="seed">시드</label>
			<input id="seed" bind:value={seed} oninput={save} placeholder="비우면 무작위" inputmode="numeric" />
			{#if seed}<button class="btn sm" onclick={() => ((seed = ''), save())}>무작위</button>{/if}
		</div>

		<div class="lbl">첫 프레임 <span class="sub">선택 · 붙여넣기·끌어놓기 — 넣으면 이 그림에서 시작</span></div>
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="drop"
			ondragover={(e) => e.preventDefault()}
			ondrop={(e) => {
				e.preventDefault();
				setFirst(e.dataTransfer?.files?.[0]);
			}}
		>
			{#if first}
				<div class="ref">
					<img src={first} alt="첫 프레임" />
					<button class="x" onclick={() => (first = null)} title="빼기">✕</button>
				</div>
			{:else}
				<button class="add" onclick={() => fileInput?.click()}>＋</button>
			{/if}
			<input type="file" accept="image/*" hidden bind:this={fileInput} onchange={(e) => setFirst(e.currentTarget.files?.[0])} />
		</div>

		<button class="go" onclick={generate} disabled={sending || !prompt.trim()} title="잡을 넣는다 — 만드는 동안에도 더 넣을 수 있다(차례로 만든다)">
			{sending ? '넣는 중…' : `🎬 영상 만들기 ⌘↵${jobs.some((j) => ACTIVE.includes(j.state)) ? ` · 진행 ${jobs.filter((j) => ACTIVE.includes(j.state)).length}` : ''}`}
		</button>
		{#if err}<div class="err box">{err}</div>{/if}
		<details class="models" open={/메모리 부족/.test(err) || jobs.some((j) => /메모리 부족/.test(j.error ?? ''))}>
			<summary>{hostName('gpu1')} AI 모델 — 올라간 것 보기·내리기</summary>
			<HostModels compact />
		</details>
		<p class="lic">MiniMax-H3 = MiniMax H3 Community License. 결과는 스튜디오 저장소(<code>videos/</code>)에 남는다.</p>
	</aside>

	<main class="view">
		{#if cur}
			<figure class="big">
				{#key cur.name}
					<!-- svelte-ignore a11y_media_has_caption -->
					<video src={fileUrl(cur.name)} controls autoplay loop playsinline></video>
				{/key}
				<figcaption>
					<div class="meta">
						<b>{fmtS(cur.gen_ms)}</b>{#if cur.load_ms > 1000} (+모델 {fmtS(cur.load_ms)}){/if} · {cur.width}×{cur.height} · {(cur.frames / 24).toFixed(1)}초({cur.frames}프레임) · {cur.turbo ? 'turbo 8단계' : `${cur.steps}단계`} · 시드 {cur.seed}{#if cur.lora} · LoRA {cur.lora.replace(/\.safetensors$/, '')} {cur.lora_strength}{/if}{#if cur.first_frame} · 첫 프레임 그림{/if}
					</div>
					<div class="acts">
						<button class="btn sm" onclick={() => cur && reuse(cur)}>설정·시드 가져오기</button>
						<a class="btn sm" href={fileUrl(cur.name)} download={cur.name}>내려받기</a>
						<button class="btn sm del" onclick={() => cur && remove(cur)}>삭제</button>
					</div>
					<p class="ptxt">{cur.prompt}</p>
				</figcaption>
			</figure>
		{:else if id && loaded}
			<div class="empty">그 영상이 없다(지웠거나 이름이 틀렸다) — <a href="/video">새 영상</a></div>
		{:else if !id}
			<div class="home">
				{#if jobs.some((j) => ACTIVE.includes(j.state))}
					<div class="spin">🎬 {stateLabel(jobs.find((j) => ACTIVE.includes(j.state))!)}</div>
					<p class="sub">끝나면 여기서 바로 연다 — 이 탭을 닫아도 다시 열면 이어서 가져온다.</p>
				{:else}
					<div class="hello">🎬 새 영상</div>
					<p>왼쪽에 프롬프트를 쓰고 «영상 만들기»(⌘↵).</p>
					<p class="sub">480p·2초 ≈ 100초, 5초·768p 는 몇 분 걸린다. 처음 한 편은 모델 적재가 더 붙는다.</p>
				{/if}
			</div>
		{/if}
		{#if history.length || jobs.length}
			<div class="grid" bind:this={strip}>
				{#each jobs as j (j.id)}
					<div class="tile">
						<div class="thumb ph" class:fail={j.state === 'error'} title={j.error ?? j.params.prompt}>
							<span class="phs">{stateLabel(j)}</span>
							{#if j.error}<span class="pht">{j.error}</span>{/if}
							<span class="php">{j.params.prompt}</span>
						</div>
						<span class="badge">{j.size ?? `${j.params.quality} · ${j.params.seconds}초`}</span>
						<button class="x" onclick={() => drop(j)} title={ACTIVE.includes(j.state) ? '멈추기·빼기' : '닫기'} aria-label="빼기">✕</button>
					</div>
				{/each}
				{#each history as m (m.name)}
					<div class="tile">
						<a class="thumb" class:on={cur?.name === m.name} href={vidUrl(m.name)} data-sveltekit-noscroll data-sveltekit-keepfocus title={m.prompt}>
							<video src={`${fileUrl(m.name)}#t=0.5`} muted preload="metadata" playsinline></video>
						</a>
						<span class="badge">{(m.frames / 24).toFixed(0)}초 · {m.height}p{#if m.lora} · LoRA{/if}</span>
						<button class="x" onclick={() => remove(m)} title="삭제" aria-label="삭제">✕</button>
					</div>
				{/each}
			</div>
		{/if}
	</main>
</div>

<style>
	.vid {
		display: flex;
		height: 100%;
		min-height: 0;
		--accent: #7c3aed;
	}
	.form {
		width: 360px;
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 14px;
		border-right: 1px solid var(--border-color);
		background: var(--bg-primary);
		overflow-y: auto;
	}
	.mnote {
		margin: -4px 0 2px;
		font-size: 12px;
		color: var(--text-secondary);
	}
	.status {
		font-size: 0.78rem;
		color: var(--text-secondary);
		display: flex;
		align-items: center;
		gap: 4px;
		flex-wrap: wrap;
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		display: inline-block;
	}
	.dot.ok {
		background: #22c55e;
	}
	.dot.wait {
		background: #f59e0b;
	}
	.hot {
		color: #16a34a;
		font-weight: 600;
	}
	.lbl {
		font-size: 0.8rem;
		font-weight: 600;
	}
	.sub {
		font-weight: 400;
		color: var(--text-secondary);
		font-size: 0.72rem;
	}
	textarea,
	select,
	input:not([type='checkbox']):not([type='range']) {
		font: inherit;
		font-size: 0.85rem;
		padding: 7px 9px;
		border-radius: 8px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
	}
	textarea {
		resize: vertical;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.row .lbl {
		width: 40px;
		flex-shrink: 0;
	}
	.row select,
	.row input {
		flex: 1;
		min-width: 0;
	}
	.row input[type='number'] {
		flex: 0 0 72px;
	}
	.val {
		font-size: 0.8rem;
		width: 40px;
		text-align: right;
	}
	.chk {
		font-size: 0.8rem;
		display: flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}
	.drop {
		display: flex;
		gap: 6px;
		padding: 6px;
		border: 1px dashed var(--border-color);
		border-radius: 8px;
		min-height: 64px;
	}
	.ref {
		position: relative;
		width: 56px;
		height: 56px;
	}
	.ref img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		border-radius: 6px;
	}
	.ref .x {
		top: -6px;
		right: -6px;
		width: 18px;
		height: 18px;
		opacity: 1;
		background: #111;
		font-size: 10px;
	}
	.add {
		width: 56px;
		height: 56px;
		border-radius: 6px;
		border: 1px solid var(--border-color);
		background: transparent;
		color: var(--text-secondary);
		font-size: 1.4rem;
		cursor: pointer;
	}
	.go {
		margin-top: 4px;
		padding: 10px;
		border-radius: 8px;
		border: none;
		background: var(--accent);
		color: #fff;
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
	.go:disabled {
		opacity: 0.55;
		cursor: default;
	}
	.btn {
		font: inherit;
		font-size: 0.78rem;
		padding: 4px 9px;
		border-radius: 6px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		cursor: pointer;
		text-decoration: none;
	}
	.err {
		color: #ef4444;
		font-size: 0.8rem;
		word-break: break-all;
		margin: 0;
	}
	.err.box {
		padding: 8px;
		border: 1px solid #ef4444;
		border-radius: 8px;
	}
	.lic {
		font-size: 0.7rem;
		color: var(--text-secondary);
		margin-top: auto;
	}
	.view {
		flex: 1;
		min-width: 0;
		overflow-y: auto;
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.big {
		margin: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.big video {
		max-width: 100%;
		max-height: max(320px, calc(100vh - 380px));
		align-self: center;
		border-radius: 8px;
		background: #000;
	}
	.meta {
		font-size: 0.78rem;
		color: var(--text-secondary);
	}
	.acts {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.ptxt {
		font-size: 0.8rem;
		margin: 0;
		white-space: pre-wrap;
		max-height: 6em;
		overflow-y: auto;
	}
	.empty {
		color: var(--text-secondary);
		margin: auto;
	}
	.home {
		margin: auto;
		text-align: center;
		color: var(--text-secondary);
		padding: 60px 20px;
	}
	.home .hello {
		font-size: 1.6rem;
		font-weight: 700;
		color: var(--text-primary, inherit);
		margin-bottom: 8px;
	}
	.home p {
		margin: 4px 0;
	}
	.spin {
		font-size: 1.1rem;
	}
	.grid {
		position: relative;
		display: flex;
		gap: 8px;
		overflow-x: auto;
		overflow-y: hidden;
		flex-shrink: 0;
		padding-bottom: 6px;
		scrollbar-width: thin;
	}
	.grid .tile {
		flex: 0 0 200px;
		width: 200px;
		position: relative;
	}
	.thumb {
		display: block;
		width: 100%;
		padding: 0;
		border: 2px solid transparent;
		border-radius: 6px;
		background: #000;
		cursor: pointer;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		box-sizing: border-box;
	}
	.thumb video {
		width: 100%;
		height: 100%;
		object-fit: cover;
		pointer-events: none;
	}
	.thumb.on {
		border-color: var(--accent);
	}
	.thumb.ph {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 2px;
		padding: 8px;
		border: 2px dashed var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-secondary);
		text-align: center;
		cursor: default;
	}
	.thumb.ph.fail {
		border-color: #ef4444;
	}
	.phs {
		font-size: 0.85rem;
		font-weight: 600;
		color: var(--text-primary);
	}
	.thumb.ph.fail .phs {
		color: #ef4444;
	}
	.pht,
	.php {
		font-size: 0.68rem;
		overflow: hidden;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		word-break: break-all;
	}
	.php {
		opacity: 0.75;
	}
	.badge {
		position: absolute;
		left: 4px;
		bottom: 4px;
		font-size: 0.65rem;
		padding: 1px 5px;
		border-radius: 4px;
		background: #000a;
		color: #fff;
		pointer-events: none;
	}
	.x {
		position: absolute;
		top: 4px;
		right: 4px;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		border: none;
		background: #000a;
		color: #fff;
		font-size: 0.7rem;
		cursor: pointer;
		opacity: 0;
	}
	.tile:hover .x,
	.x:focus-visible {
		opacity: 1;
	}
	.x:hover,
	.del:hover {
		background: #dc2626;
		color: #fff;
	}
</style>
