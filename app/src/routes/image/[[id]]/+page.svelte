<script lang="ts">
	// [WHY 2026-12-09] 사용자 «Qwen-Image 2.1 을 gpu1 에 올려 스튜디오에서» — 글로 그리기 + 참조 이미지로 편집(최대 10장).
	//   서버 = gpu1 Qwen-Image-2.1-Turbo(8 단계) · ssh 터널(`#lib/server/llm-backend` image). 결과는 맥 $VIBE_AI_DATA/images 에 남는다.
	//   ⚖ 라이선스 = Qwen Research License(비상업) — 화면 아래에 적어 둔다.
	// [WHY 2026-12-09] 사용자 «gpu1 LLM 에서 만든 이미지도 여기에» · «삭제 기능» — 기록 = 같은 폴더 전부(대화 그림은 «대화» 표시).
	//   대화에서 그리는 동안 이 탭이 열려 있으면 처음 불러온 목록에 머물렀다 ⇒ 보일 때 15초마다 · 탭으로 돌아올 때 다시 읽는다.
	//   삭제 = 확인 뒤 PNG + .json 을 지운다(되돌릴 수 없다).
	// [WHY 2026-12-09] 사용자 «이미지마다 url · 기본 /image 면 처음 home 생성 화면» — 경로 = /image/<파일 이름(확장자 뺀)>.
	//   보는 그림 = URL 이 정한다(상태가 아니다) ⇒ 새로고침·뒤로 가기·링크 공유가 같은 그림을 연다. /image 는 새 그림 화면.
	//   썸네일은 <a> 링크(가운데 클릭 = 새 탭). gpu1 LLM 대화의 그림도 이 주소로 연다.
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import ImageTabs from '#lib/components/ImageTabs.svelte';
	import { hostName } from '#lib/host-names.svelte.ts';
	import HostModels from '#lib/components/HostModels.svelte';
	// [WHY 2026-12-09] 사용자 «미니맥스 h3 image 와 ming image 0.2 도 … 모델 선택해서 생성» — 모델 고르기(폼과 함께 기억).
	//   서버는 메모리가 되면 여러 모델을 같이 두고, 모자라면 오래 안 쓴 것부터 내린다 ⇒ 처음 고른 모델은 첫 장에 로딩이 붙는다.
	//   Ming 은 편집(참조)을 받지 않는다.
	import { IMAGE_MODELS, imageModelInfo, isImageModel, takesLora, type ImageModel } from '#lib/image-models.ts';
	// [WHY 2026-12-18] 사용자 «H3-Image + LoRA 를 Image 탭에» — h3c 를 고르면 LoRA(gpu1 ComfyUI models/loras · Video 탭과 같은 목록)와 강도를 고른다.

	type Meta = { name: string; prompt: string; seed: number; width: number; height: number; gen_ms: number; load_ms: number; refs: number; at: string; source?: 'image' | 'chat' | 'translate'; model?: ImageModel; promptUser?: string; lora?: string; lora_strength?: number };
	type Status = { loaded?: boolean; loading?: boolean; busy?: boolean; idle_unload?: number; error?: string; active?: string | null; loaded_models?: string[]; loading_model?: string | null };
	// [WHY 2026-12-09] 사용자 «생성할 때 이미지 리스트에 "생성중 (1초)" 빈 이미지를 올려서 작업 큐를 계속 쌓아줘» — 생성 = 큐에 넣기.
	//   폼은 바로 다시 쓸 수 있고, 큐는 이 화면이 하나씩 차례로 보낸다(그림 서버도 한 번에 한 장이라 동시에 보내면 뒤의 것이
	//   터널·서버 시간 상한 안에서 줄만 서다 끊긴다). 각 작업은 넣은 순간의 프롬프트·모델·크기·시드·참조를 그대로 들고 간다.
	//   이 화면을 떠나면 대기 중인 작업은 사라진다(그리는 중인 한 장은 서버에서 끝나 기록에 남는다).
	type Job = { key: number; prompt: string; model: ImageModel; width: number; height: number; seed: number | null; images: string[]; lora: string | null; loraStrength: number; state: 'wait' | 'run' | 'fail'; started: number; error?: string };

	const SIZES = [
		{ label: '1:1 · 1024', w: 1024, h: 1024 },
		{ label: '1:1 · 2048', w: 2048, h: 2048 },
		{ label: '16:9 · 1344×768', w: 1344, h: 768 },
		{ label: '9:16 · 768×1344', w: 768, h: 1344 },
		{ label: '3:2 · 1536×1024', w: 1536, h: 1024 },
		{ label: '2:3 · 1024×1536', w: 1024, h: 1536 },
		{ label: '포스터 · 1696×2528', w: 1696, h: 2528 },
		// [WHY 2026-12-09] 사용자 «qhd(2560×1440)·DQHD(5120×1440) 포맷도» — 모니터 배경용. DQHD = 32:9(3.56:1, 서버 상한 4:1 안) · 7.4MP.
		{ label: 'QHD 16:9 · 2560×1440', w: 2560, h: 1440 },
		{ label: 'DQHD 32:9 · 5120×1440', w: 5120, h: 1440 }
	];
	const KEY = 'image-gen:form';

	let prompt = $state('');
	let sizeIdx = $state(0);
	let seed = $state('');
	let model = $state<ImageModel>('qwen');
	const mi = $derived(imageModelInfo(model));
	let lora = $state('');
	let loraStrength = $state(0.8);
	let loras = $state<string[]>([]);
	let lorasErr = $state('');
	let refs = $state<string[]>([]); // data URL
	// [WHY 2026-12-09] 프롬프트 다듬기 — «생성할 때 다듬는» 체크박스는 사용자 요청으로 없애고, 입력칸 글을 지금 다듬어
	//   입력칸을 대체하는 «✨ 다듬기» 버튼(polishNow)으로 바꿨다. phase 는 그 버튼의 «다듬는 중» 표시에 쓴다.
	let phase = $state<'enhance' | 'draw'>('draw');
	let busy = $state(false);
	let err = $state('');
	let status = $state<Status | null>(null);
	let statusErr = $state('');
	let history = $state<Meta[]>([]);
	let loaded = $state(false);
	let jobs = $state<Job[]>([]);
	let jobSeq = 0;
	let followName = ''; // 큐가 마지막으로 열어 준 그림 — 사용자가 다른 그림으로 옮기지 않았으면 다음 결과도 따라 연다
	const waiting = $derived(jobs.filter((j) => j.state === 'wait').length);
	const running = $derived(jobs.find((j) => j.state === 'run'));
	const secs = (t: number) => Math.max(0, Math.floor((now - t) / 1000));
	const stem = (name: string) => name.replace(/\.(png|webp)$/, '');
	const imgUrl = (name: string) => `/image/${stem(name)}`;
	let id = $derived(page.params.id ?? '');
	let cur = $derived(id ? (history.find((m) => stem(m.name) === id) ?? null) : null);
	let started = $state(0);
	let now = $state(Date.now());
	let fileInput: HTMLInputElement | undefined = $state();

	// 참조 칸 = 모델 상한(전송 상한 4.2MB 는 보낼 때 따로 검사)
	const maxRefsUi = $derived(mi.maxRefs);
	const elapsed = $derived(busy ? Math.floor((now - started) / 1000) : 0);
	const fileUrl = (n: string) => `/api/image/file/${n}`;

	async function loadStatus() {
		statusErr = '';
		try {
			const r = await fetch('/api/image/status');
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			status = j;
		} catch (e) {
			status = null;
			statusErr = (e as Error).message;
		}
	}

	async function loadLoras() {
		lorasErr = '';
		try {
			const r = await fetch('/api/video/loras');
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			loras = j.loras ?? [];
			if (lora && !loras.includes(lora)) lora = '';
		} catch (e) {
			lorasErr = `LoRA 목록을 못 읽었다: ${(e as Error).message}`;
		}
	}

	async function loadHistory() {
		const h: Meta[] | null = await fetch('/api/image/history')
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		if (!h) return;
		history = h;
		loaded = true;
	}

	async function remove(m: Meta) {
		if (!confirm(`이 그림을 지울까? 되돌릴 수 없다.\n\n${m.prompt.slice(0, 120)}`)) return;
		const r = await fetch(`/api/image/file/${m.name}`, { method: 'DELETE' });
		if (!r.ok && r.status !== 404) {
			err = `삭제 실패: ${(await r.json().catch(() => ({}))).error ?? r.status}`;
			return;
		}
		const i = history.findIndex((x) => x.name === m.name);
		const wasCur = cur?.name === m.name;
		history = history.filter((x) => x.name !== m.name);
		// 보던 그림을 지웠으면 옆 그림으로(연달아 지우기 쉽게) · 남은 게 없으면 새 그림 화면
		if (wasCur) {
			const next = history[Math.min(i, history.length - 1)];
			goto(next ? imgUrl(next.name) : '/image', { replace: true, reset: false });
		}
	}

	// [WHY 2026-12-18] 사용자 «생성 버튼 누르거나 이미지 탭을 새로고침하면 프롬프트가 사라져야» — 프롬프트는 남기지 않는다(설정만 남긴다).
	//   생성하면 입력칸을 비운다(큐 카드 · 결과에 글이 남는다 · «프롬프트·시드 가져오기»로 되살린다).
	function save() {
		localStorage.setItem(KEY, JSON.stringify({ sizeIdx, seed, model, lora, loraStrength }));
	}

	// 참조 한도(장수·전송 상한) — 생성과 «다듬기» 버튼이 같이 쓴다
	function refsProblem(): string {
		if (refs.length > mi.maxRefs) {
			return mi.maxRefs ? `${mi.label} 은 참조 ${mi.maxRefs}장까지` : `${mi.label} 은 편집(참조 이미지)을 받지 않는다 — 참조를 빼거나 다른 모델`;
		}
		if (refs.reduce((n, u) => n + u.length, 0) > REFS_MAX) return '참조 그림 합계가 전송 상한(4.2MB)을 넘는다 — 몇 장 빼라';
		return '';
	}

	function generate() {
		if (busy || !prompt.trim()) return;
		const prob = refsProblem();
		if (prob) {
			err = prob;
			return;
		}
		err = '';
		save();
		const { w, h } = SIZES[sizeIdx];
		jobs = [
			...jobs,
			{ key: ++jobSeq, prompt: prompt.trim(), model, width: w, height: h, seed: seed.trim() === '' ? null : Number(seed), images: [...refs], lora: takesLora(mi) && lora ? lora : null, loraStrength: Number(loraStrength), state: 'wait', started: Date.now() }
		];
		prompt = '';
		strip?.scrollTo({ left: 0, behavior: 'smooth' }); // 새 자리표시 카드(줄 맨 앞)가 보이게
		pump();
	}

	// 큐를 하나씩 — 그리는 것이 없으면 맨 앞 대기 작업을 보낸다. 끝나면 다음 것.
	async function pump() {
		if (jobs.some((j) => j.state === 'run')) return;
		const job = jobs.find((j) => j.state === 'wait');
		if (!job) return;
		const key = job.key;
		const set = (p: Partial<Job>) => (jobs = jobs.map((j) => (j.key === key ? { ...j, ...p } : j)));
		set({ state: 'run', started: Date.now() });
		try {
			const r = await fetch('/api/image/generate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: job.prompt, model: job.model, width: job.width, height: job.height, seed: job.seed, images: job.images, ...(job.lora ? { lora: job.lora, lora_strength: job.loraStrength } : {}) })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			jobs = jobs.filter((x) => x.key !== key);
			if (!history.some((m) => m.name === j.name)) history = [j, ...history];
			// 새 그림 화면이거나 큐가 열어 준 그림을 보고 있으면 따라간다 — 사용자가 고른 그림은 빼앗지 않는다
			if (!id || id === followName) {
				followName = stem(j.name);
				goto(imgUrl(j.name), { reset: false });
			}
		} catch (e) {
			const msg = (e as Error).message;
			set({ state: 'fail', error: msg, images: [] });
			err = `생성 실패: ${msg}`;
		} finally {
			loadStatus();
			pump();
		}
	}

	function dropJob(key: number) {
		jobs = jobs.filter((j) => j.key !== key || j.state === 'run');
	}

	// [WHY 2026-12-18] 같은 서버가 영상 모델(video · Video 탭)도 올린다 — 그림 모델만 센다(모르는 이름은 imageModelInfo 가 Qwen 으로 보여 준다).
	const loadedNames = (st: Status) => (st.loaded_models ?? (st.active ? [st.active] : [])).filter(isImageModel);

	// [WHY 2026-12-09] 사용자 «이미지 리스트를 한 줄로 · 아이템을 더 크게» — 목록 = 가로로 흐르는 한 줄(168px 칸).
	//   세로 휠은 가로 스크롤로 바꾼다(트랙패드 가로 밀기는 그대로) · 보는 그림이 바뀌면 그 칸이 보이게 줄을 민다.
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
	$effect(() => {
		const name = cur?.name;
		const el = strip;
		if (!name || !el) return;
		tick().then(() => {
			const t = el.querySelector<HTMLElement>('.thumb.on')?.parentElement;
			if (!t) return;
			const l = t.offsetLeft; // .grid 가 position: relative ⇒ 줄 기준
			if (l < el.scrollLeft || l + t.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollTo({ left: l - (el.clientWidth - t.offsetWidth) / 2, behavior: 'smooth' });
		});
	});

	// [WHY 2026-12-09] 사용자 «다듬기를 버튼으로 — 누르면 바로 실행해서 프롬프트 안 내용을 바꿔» — 체크박스는 «생성할 때»만 다듬고
	//   결과를 enhbox 에 두지만, 이 버튼은 지금 입력칸 글을 Qwen4 로 다듬어 입력칸을 그대로 대체한다(다듬고 손봐서 생성 가능).
	async function polishNow() {
		if (busy || !prompt.trim()) return;
		const prob = refsProblem();
		if (prob) {
			err = prob;
			return;
		}
		busy = true;
		err = '';
		phase = 'enhance';
		started = Date.now();
		try {
			const { w, h } = SIZES[sizeIdx];
			const r = await fetch('/api/image/enhance', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: prompt.trim(), model, width: w, height: h, images: refs })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `다듬기 ${r.status}`);
			prompt = j.prompt;
			save();
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
			phase = 'draw';
		}
	}

	function reuse(m: Meta) {
		prompt = m.prompt;
		seed = String(m.seed);
		model = imageModelInfo(m.model).id;
		if (m.lora) {
			lora = loras.includes(m.lora) ? m.lora : '';
			loraStrength = m.lora_strength ?? 0.8;
		}
		const i = SIZES.findIndex((s) => s.w === m.width && s.h === m.height);
		if (i >= 0) sizeIdx = i;
		save();
	}

	// [WHY 2026-12-09] 참조 그림은 긴 변 1536 · WebP 0.92(없으면 JPEG)로 줄여 싣는다 — 그림 서버는 어차피 ≤1.6MP 로 맞추고(fitSize),
	//   원본(장당 최대 15MB × 10장)을 그대로 실으면 웹(Vercel Hobby) 요청 상한 4.5MB 를 바로 넘는다.
	const REF_SIDE = 1536;
	const REFS_MAX = 4_200_000; // 요청 본문(data URL 글자 합) 상한 — 4.5MB 에 여유
	async function shrinkRef(f: File): Promise<string> {
		const bmp = await createImageBitmap(f);
		const k = Math.min(1, REF_SIDE / Math.max(bmp.width, bmp.height));
		const c = document.createElement('canvas');
		c.width = Math.round(bmp.width * k);
		c.height = Math.round(bmp.height * k);
		const g = c.getContext('2d')!;
		g.fillStyle = '#fff'; // 투명 PNG 가 JPEG 에서 검게 되지 않게
		g.fillRect(0, 0, c.width, c.height);
		g.drawImage(bmp, 0, 0, c.width, c.height);
		bmp.close();
		const w = c.toDataURL('image/webp', 0.92); // 못 만드는 브라우저(일부 사파리)는 PNG 를 준다 ⇒ JPEG 로
		return w.startsWith('data:image/webp') ? w : c.toDataURL('image/jpeg', 0.92);
	}

	async function addFiles(files: FileList | File[]) {
		for (const f of Array.from(files)) {
			if (!f.type.startsWith('image/')) continue;
			if (refs.length >= maxRefsUi) {
				err = '참조 이미지는 10장까지';
				break;
			}
			if (f.size > 15 * 1024 * 1024) {
				err = `${f.name}: 15MB 넘는 그림은 받지 않는다`;
				continue;
			}
			refs = [...refs, await shrinkRef(f)];
		}
	}

	async function useAsRef(m: Meta) {
		const b = await fetch(fileUrl(m.name)).then((r) => r.blob());
		await addFiles([new File([b], m.name, { type: b.type || 'image/png' })]);
	}

	function onPaste(e: ClipboardEvent) {
		const fs = Array.from(e.clipboardData?.files ?? []);
		if (fs.length) {
			e.preventDefault();
			addFiles(fs);
		}
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			generate();
		}
	}

	const fmtS = (ms: number) => `${(ms / 1000).toFixed(1)}초`;

	// [WHY 2026-12-09] 사용자 «그림 아웃풋을 전체화면으로 볼 수 있는 기능» — 그림 클릭·«전체화면»·F 키로 연다.
	//   화면 전체(Fullscreen API)를 쓰고, 못 쓰는 브라우저에선 창 안 검은 덮개로 대신한다. 클릭 = 화면 맞춤 ↔ 원본 크기(DQHD 같은 큰 그림을
	//   픽셀 그대로 훑어보기) · ←/→ = 앞뒤 그림 · Esc = 닫기.
	let full = $state(false);
	let actual = $state(false);
	let fsEl: HTMLDivElement | undefined = $state();
	async function openFull() {
		if (!cur) return;
		full = true;
		actual = false;
		await tick();
		fsEl?.requestFullscreen?.().catch(() => {}); // 거절돼도 덮개는 남는다
	}
	function closeFull() {
		full = false;
		if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
	}
	function step(d: number) {
		if (!cur) return;
		const i = history.findIndex((m) => m.name === cur?.name);
		const next = history[i + d];
		if (next) {
			actual = false;
			goto(imgUrl(next.name), { replace: true, reset: false });
		}
	}
	function onWinKey(e: KeyboardEvent) {
		const t = e.target as HTMLElement | null;
		if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
		if (full) {
			if (e.key === 'Escape') closeFull();
			else if (e.key === 'ArrowLeft') step(-1);
			else if (e.key === 'ArrowRight') step(1);
			else return;
			e.preventDefault();
		} else if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey && cur) {
			e.preventDefault();
			openFull();
		}
	}

	onMount(() => {
		try {
			const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
			sizeIdx = Number(s.sizeIdx) || 0;
			seed = s.seed ?? '';
			if (isImageModel(s.model)) model = s.model;
			lora = typeof s.lora === 'string' ? s.lora : '';
			if (s.loraStrength != null) loraStrength = Number(s.loraStrength);
		} catch {
			/* 처음 */
		}
		loadStatus();
		loadHistory();
		loadLoras();
		const t = setInterval(() => (now = Date.now()), 500);
		const st = setInterval(() => !busy && loadStatus(), 30_000);
		const ht = setInterval(() => document.visibilityState === 'visible' && loadHistory(), 15_000);
		const onVis = () => document.visibilityState === 'visible' && loadHistory();
		document.addEventListener('visibilitychange', onVis);
		// 브라우저의 Esc 로 전체화면이 풀리면 덮개도 닫는다
		const onFs = () => !document.fullscreenElement && full && (full = false);
		document.addEventListener('fullscreenchange', onFs);
		return () => {
			document.removeEventListener('fullscreenchange', onFs);
			clearInterval(ht);
			document.removeEventListener('visibilitychange', onVis);
			clearInterval(t);
			clearInterval(st);
		};
	});
</script>

<svelte:head><title>이미지 생성 · vibe-ai</title></svelte:head>
<svelte:window onkeydown={onWinKey} />

<div class="img">
	<aside class="form" onpaste={onPaste}>
		<ImageTabs />
		<div class="status">
			{#if statusErr}
				<span class="dot bad"></span> <span class="err">{statusErr}</span>
				<button class="btn sm" onclick={loadStatus}>다시 연결</button>
			{:else if !status}
				<span class="dot wait"></span> {hostName('gpu1')} 연결 중… (ssh 터널 · 몇 초)
			{:else}
				<span class="dot ok"></span>
				{#if status.loading && status.loading_model === 'video'}영상 모델 띄우는 중(Video 탭)…{:else if status.loading}{imageModelInfo(status.loading_model ?? undefined).short} 올리는 중…{:else if status.busy && status.active === 'video'}<span class="hot">영상 만드는 중(Video 탭)</span> — 끝나면 그림 차례{:else if status.busy}<span class="hot">{imageModelInfo(status.active ?? undefined).short} 그리는 중</span>{:else if loadedNames(status).length}<span class="hot">{loadedNames(status).map((x) => imageModelInfo(x).short).join('·')} 메모리에 올라감</span>{#if !loadedNames(status).includes(model)} · {mi.short} 는 첫 장에 로딩 {mi.load}{/if}{:else}대기 · 첫 장에 {mi.short} 로딩 {mi.load}{/if}
			{/if}
		</div>

		<div class="row">
			<label class="lbl" for="model">모델</label>
			<select id="model" bind:value={model} onchange={save}>
				{#each IMAGE_MODELS as m (m.id)}<option value={m.id}>{m.label}</option>{/each}
			</select>
		</div>
		<p class="mnote">{mi.note}</p>
		{#if takesLora(mi)}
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
			{#if lorasErr}<p class="err">{lorasErr}</p>{/if}
		{/if}

		<div class="plbl">
			<label class="lbl" for="prompt">프롬프트</label>
			<button
				class="btn sm"
				onclick={polishNow}
				disabled={busy || !prompt.trim()}
				title="입력칸 글을 지금 Qwen4(로컬 LLM)가 그림 모델용 자세한 영어 프롬프트로 다시 써서 입력칸을 대체한다 — 그림 속 글자는 원문 그대로"
			>
				{#if busy && phase === 'enhance'}✨ 다듬는 중… {elapsed}초{:else}✨ 다듬기{/if}
			</button>
		</div>
		<p class="mnote">영어·중국어가 가장 잘 먹힌다 · 자세할수록 좋다</p>
		<textarea id="prompt" bind:value={prompt} onkeydown={onKey} rows="9" placeholder="A cozy reading nook by a rainy window, warm lamp light, photorealistic…"></textarea>

		<div class="row">
			<label class="lbl" for="size">크기</label>
			<select id="size" bind:value={sizeIdx} onchange={save}>
				{#each SIZES as s, i (s.label)}<option value={i}>{s.label}</option>{/each}
			</select>
		</div>
		<div class="row">
			<label class="lbl" for="seed">시드</label>
			<input id="seed" bind:value={seed} oninput={save} placeholder="비우면 무작위" inputmode="numeric" />
			{#if seed}<button class="btn sm" onclick={() => ((seed = ''), save())}>무작위</button>{/if}
		</div>

		<div class="lbl">참조 이미지 <span class="sub">{#if mi.maxRefs}넣으면 편집 · 최대 {maxRefsUi}장{#if model === 'h3' || model === 'h3c'} · 프롬프트에서 &lt;Picture 1&gt;… 로 가리킨다{/if} · 붙여넣기·끌어놓기{:else}{mi.short} 는 편집을 받지 않는다{/if}</span></div>
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="drop"
			ondragover={(e) => e.preventDefault()}
			ondrop={(e) => {
				e.preventDefault();
				if (e.dataTransfer?.files) addFiles(e.dataTransfer.files);
			}}
		>
			{#each refs as r, i (i)}
				<div class="ref">
					<img src={r} alt="참조 {i + 1}" />
					<button class="x" onclick={() => (refs = refs.filter((_, j) => j !== i))} title="빼기">✕</button>
				</div>
			{/each}
			{#if refs.length < maxRefsUi}<button class="add" onclick={() => fileInput?.click()}>＋</button>{/if}
			<input type="file" accept="image/*" multiple hidden bind:this={fileInput} onchange={(e) => e.currentTarget.files && addFiles(e.currentTarget.files)} />
		</div>

		<button class="go" onclick={generate} disabled={busy || !prompt.trim()} title="큐에 넣는다 — 그리는 동안에도 계속 넣을 수 있다">
			{#if busy && phase === 'enhance'}✨ 다듬는 중… {elapsed}초{:else}{mi.short} · {refs.length ? '편집' : '생성'} ⌘↵{running ? ` · 큐 ${waiting + 1}` : ''}{/if}
		</button>
		{#if err}<div class="err box">{err}</div>{/if}
		<!-- [WHY 2026-12-09] 메모리 부족이면 무엇이 쥐고 있는지 보고 바로 내린다(사용자 «H3 를 못 올리는데 다른 모델을 내릴 수도 없네») -->
		<details class="models" open={/메모리 부족/.test(err)}>
			<summary>{hostName('gpu1')} AI 모델 — 올라간 것 보기·내리기</summary>
			<HostModels compact />
		</details>
		<p class="lic">{mi.label} = {mi.license}. 결과는 맥 <code>$VIBE_AI_DATA/images/</code> 에 저장된다.</p>
	</aside>

	<main class="view">
		{#if cur}
			<figure class="big">
				<button class="zoomable" onclick={openFull} title="전체화면 (F)"><img src={fileUrl(cur.name)} alt={cur.prompt} /></button>
				<figcaption>
					<div class="meta">
						<b>{cur.source === 'translate' ? '번역' : imageModelInfo(cur.model).short} {fmtS(cur.gen_ms)}</b>{#if cur.load_ms > 1000} (+모델 로딩 {fmtS(cur.load_ms)}){/if} · {cur.width}×{cur.height}{#if cur.source !== 'translate'} · 시드 {cur.seed}{/if}{#if cur.refs} · 참조 {cur.refs}장{/if}{#if cur.lora} · LoRA {cur.lora.replace(/\.safetensors$/, '')} {cur.lora_strength}{/if}{#if cur.source === 'chat'} · {hostName('gpu1')} LLM 대화에서{:else if cur.source === 'translate'} · 이미지 번역{/if}
					</div>
					<div class="acts">
						<button class="btn sm" onclick={openFull} title="F · ←/→ 앞뒤 · 클릭 = 원본 크기 · Esc 닫기">전체화면</button>
						<button class="btn sm" onclick={() => cur && reuse(cur)}>프롬프트·시드 가져오기</button>
						<button class="btn sm" onclick={() => cur && useAsRef(cur)}>참조로 쓰기</button>
						<a class="btn sm" href={fileUrl(cur.name)} download={cur.name}>내려받기</a>
						<a class="btn sm" href="/image/translate?src={cur.name}" title="그림 속 글을 찾아 번역해 그 자리에 덮어쓴다">번역</a>
						<button class="btn sm del" onclick={() => cur && remove(cur)}>삭제</button>
					</div>
					{#if cur.promptUser}
						<p class="ptxt orig"><span class="sub">원래 요청</span> {cur.promptUser}</p>
						<p class="ptxt"><span class="sub">✨ 다듬은 프롬프트(그린 글)</span> {cur.prompt}</p>
					{:else}
						<p class="ptxt">{cur.prompt}</p>
					{/if}
				</figcaption>
			</figure>
		{:else if id && loaded}
			<div class="empty">그 그림이 없다(지웠거나 이름이 틀렸다) — <a href="/image">새 그림</a></div>
		{:else if !id}
			<div class="home">
				{#if busy}
					<div class="spin">✨ 프롬프트 다듬는 중… {elapsed}초</div>
				{:else if running}
					<div class="spin">🎨 {imageModelInfo(running.model).short} 그리는 중… {secs(running.started)}초{waiting ? ` · 대기 ${waiting}장` : ''}</div>
					<p class="sub">끝나면 여기서 바로 연다 — 그동안 프롬프트를 바꿔 더 넣어도 된다.</p>
				{:else}
					<div class="hello">🎨 새 그림</div>
					<p>왼쪽에 프롬프트를 쓰고 «생성»(⌘↵). 참조 이미지를 넣으면 편집이 된다.</p>
					<p class="sub">{hostName('gpu1')} LLM 대화(«그림» 체크)에서 한국어로 «○○ 그려줘»라고 해도 된다 — 그 그림도 아래에 모인다.</p>
				{/if}
			</div>
		{/if}
		{#if history.length || jobs.length}
			<div class="grid" bind:this={strip}>
				{#each [...jobs].reverse() as j (j.key)}
					<div class="tile">
						<div class="thumb ph" class:fail={j.state === 'fail'} title={j.error ?? j.prompt}>
							{#if j.state === 'run'}<span class="phs">생성 중…</span><span class="pht">({secs(j.started)}초)</span>
							{:else if j.state === 'wait'}<span class="phs">대기 {jobs.filter((x) => x.state !== 'fail').findIndex((x) => x.key === j.key)}번째</span><span class="pht">(넣은 지 {secs(j.started)}초)</span>
							{:else}<span class="phs">실패</span><span class="pht">{j.error}</span>{/if}
							<span class="php">{j.prompt}</span>
						</div>
						<span class="badge">{imageModelInfo(j.model).short} · {j.width}×{j.height}</span>
						{#if j.state !== 'run'}<button class="x" onclick={() => dropJob(j.key)} title={j.state === 'wait' ? '큐에서 빼기' : '닫기'} aria-label="빼기">✕</button>{/if}
					</div>
				{/each}
				{#each history as m (m.name)}
					<div class="tile">
						<a class="thumb" class:on={cur?.name === m.name} href={imgUrl(m.name)} data-sveltekit-noscroll data-sveltekit-keepfocus title={m.prompt}>
							<img src={fileUrl(m.name)} alt={m.prompt} loading="lazy" />
						</a>
						<span class="badge">{#if m.source === 'chat'}대화 · {:else if m.source === 'translate'}번역 · {/if}{#if m.model && m.model !== 'qwen'}{imageModelInfo(m.model).short} · {/if}{fmtS(m.gen_ms)}</span>
						<button class="x" onclick={() => remove(m)} title="삭제" aria-label="삭제">✕</button>
					</div>
				{/each}
			</div>
		{/if}
	</main>
</div>

{#if full && cur}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="fs" class:actual bind:this={fsEl} onclick={(e) => e.target === e.currentTarget && closeFull()}>
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<img src={fileUrl(cur.name)} alt={cur.prompt} onclick={() => (actual = !actual)} />
		<div class="fsbar">
			<span>{cur.width}×{cur.height} · {actual ? '원본 크기' : '화면 맞춤'} · 클릭 = 전환 · ←/→ · Esc</span>
			<button onclick={closeFull} aria-label="닫기">✕</button>
		</div>
	</div>
{/if}

<style>
	.img {
		display: flex;
		height: 100%;
		min-height: 0;
		--accent: #2563eb;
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
	.zoomable {
		display: block;
		padding: 0;
		border: 0;
		background: none;
		cursor: zoom-in;
		max-width: 100%;
		align-self: center;
	}
	.fs {
		position: fixed;
		inset: 0;
		z-index: 1000;
		background: #000;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}
	.fs img {
		max-width: 100vw;
		max-height: 100vh;
		object-fit: contain;
		cursor: zoom-in;
	}
	/* 원본 크기 = 스크롤로 훑는다 */
	.fs.actual {
		display: block;
		overflow: auto;
	}
	.fs.actual img {
		max-width: none;
		max-height: none;
		cursor: zoom-out;
	}
	.fsbar {
		position: fixed;
		top: 10px;
		right: 12px;
		display: flex;
		gap: 10px;
		align-items: center;
		font-size: 12px;
		color: #ccc;
		background: rgba(0, 0, 0, 0.55);
		padding: 4px 8px;
		border-radius: 6px;
	}
	.fsbar button {
		background: none;
		border: 0;
		color: #fff;
		font-size: 16px;
		cursor: pointer;
	}
	.mnote {
		margin: -4px 0 2px;
		font-size: 12px;
		color: var(--text-secondary);
	}
	.plbl {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.plbl .btn {
		margin-left: auto;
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
	.dot.bad {
		background: #ef4444;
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
	input {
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
	}
	.row select,
	.row input {
		flex: 1;
		min-width: 0;
	}
	.val {
		font-size: 0.8rem;
		width: 40px;
		text-align: right;
	}
	.drop {
		display: flex;
		flex-wrap: wrap;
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
	.x {
		position: absolute;
		top: -6px;
		right: -6px;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		border: none;
		background: #111;
		color: #fff;
		font-size: 10px;
		cursor: pointer;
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
	}
	.err.box {
		padding: 8px;
		border: 1px solid #ef4444;
		border-radius: 8px;
	}
	.ptxt.orig {
		margin-bottom: 4px;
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
	.big img {
		max-width: 100%;
		max-height: max(320px, calc(100vh - 380px)); /* 아래 한 줄 목록(168px)이 같이 보이게 */
		object-fit: contain;
		align-self: center;
		border-radius: 8px;
		background: repeating-conic-gradient(#8881 0 25%, transparent 0 50%) 0 0 / 16px 16px;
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
	/* 한 줄 — 가로로 흐른다(위 [WHY] «한 줄 · 더 크게») */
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
		flex: 0 0 168px;
		width: 168px;
	}
	/* 큐 자리표시 — 그리는 중·대기·실패 */
	.thumb.ph {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 2px;
		padding: 8px;
		box-sizing: border-box;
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
		font-size: 0.9rem;
		font-weight: 600;
		color: var(--text-primary);
	}
	.thumb.ph.fail .phs {
		color: #ef4444;
	}
	.pht {
		font-size: 0.75rem;
		overflow: hidden;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		word-break: break-all;
	}
	.php {
		margin-top: 4px;
		font-size: 0.68rem;
		opacity: 0.75;
		overflow: hidden;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
	}
	.thumb {
		padding: 0;
		border: 2px solid transparent;
		border-radius: 6px;
		background: none;
		cursor: pointer;
		aspect-ratio: 1;
		overflow: hidden;
	}
	.tile {
		position: relative;
	}
	.thumb {
		display: block;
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
	.home .sub {
		font-size: 0.8rem;
	}
	.spin {
		font-size: 1.1rem;
	}
	.tile .thumb {
		width: 100%;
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
	.thumb.on {
		border-color: var(--accent);
	}
	.thumb img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
</style>
