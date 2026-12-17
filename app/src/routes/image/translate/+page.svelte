<script lang="ts">
	// [WHY 2026-12-09] 이미지 번역(사용자 «한번 만들어봐 · 만화처럼 복잡하면 Qwen-Image 에 번역문을 넘기는 방식은 위치가 안 맞을 것»).
	//   ① Qwen4(비전)가 글 덩어리마다 상자(0~1000) · 원문 · 번역을 준다(`/api/image/translate`)
	//   ② 이 화면의 캔버스가 원본 해상도에서 상자를 배경으로 덮고 번역문을 실제 글꼴로 써 넣는다(`#lib/image-overlay`) — 위치 = 좌표 그대로
	//   ③ 배경이 복잡하면 «AI 지우기»: Qwen-Image 가 글자만 지운 판을 만들고(`/api/image/erase`), 그 판은 상자 안에서만 쓴다
	//   번역문은 고칠 수 있고 덩어리마다 끌 수 있다. «저장» = 그림 기록(/image/<이름>, «번역» 표시).
	//   입력: ?src=<그림 이름>(이미지 생성 화면의 «번역» 버튼) · 파일 · 붙여넣기 · 끌어놓기.
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { refine, render, toPx, type Block, type Fitted } from '#lib/image-overlay.ts';
	import ImageTabs from '#lib/components/ImageTabs.svelte';
	import { hostName } from '#lib/host-names.svelte.ts';

	const TARGETS = [
		{ v: 'ko', label: '한국어' },
		{ v: 'en', label: 'English' },
		{ v: 'ja', label: '日本語' },
		{ v: 'zh', label: '中文' }
	];
	const KEY = 'image-translate:opts';
	const SEND_SIDE = 1600; // 모델에 보내는 그림의 긴 변 — 좌표는 정규화라 원본 해상도와 무관

	let srcUrl = $state(''); // 원본(전체 해상도)
	let srcName = $state(''); // 기록에서 왔으면 그 이름
	let img: HTMLImageElement | null = $state(null);
	let W = $state(0);
	let H = $state(0);
	let pixels: ImageData | null = null;
	let blocks = $state<Block[]>([]);
	let fitted = $state<Fitted[]>([]);
	let clean: HTMLCanvasElement | null = $state(null);

	let target = $state('ko');
	let hint = $state('');
	let think = $state(false);
	let eraseMode = $state<'fill' | 'ai'>('fill');
	let font = $state<'sans' | 'serif'>('sans');
	let bold = $state(true);
	let align = $state<'auto' | 'left' | 'center'>('auto');
	let showBoxes = $state(true);
	let showOrig = $state(false);
	let sel = $state(-1);

	let phase = $state<'' | 'detect' | 'erase' | 'save'>('');
	let t0 = $state(0);
	let now = $state(Date.now());
	let detectMs = $state(0);
	let eraseMs = $state(0);
	let err = $state('');
	let canvas: HTMLCanvasElement | undefined = $state();
	let fileInput: HTMLInputElement | undefined = $state();

	let complexN = $derived(fitted.filter((f, i) => f?.complex && blocks[i]?.on).length);
	const secs = () => Math.floor((now - t0) / 1000);

	function saveOpts() {
		localStorage.setItem(KEY, JSON.stringify({ target, think, eraseMode, font, bold, align, showBoxes }));
	}

	async function loadImage(url: string, name = '') {
		err = '';
		blocks = [];
		fitted = [];
		clean = null;
		eraseMs = detectMs = 0;
		const im = new Image();
		im.src = url;
		try {
			await im.decode();
		} catch {
			err = '그림을 읽지 못했다';
			return;
		}
		srcUrl = url;
		srcName = name;
		W = im.naturalWidth;
		H = im.naturalHeight;
		const c = document.createElement('canvas');
		c.width = W;
		c.height = H;
		const cx = c.getContext('2d', { willReadFrequently: true })!;
		cx.drawImage(im, 0, 0);
		pixels = cx.getImageData(0, 0, W, H);
		img = im;
		await tick();
		draw();
	}

	async function addFile(f: File | null | undefined) {
		if (!f || !f.type.startsWith('image/')) return;
		if (f.size > 25_000_000) {
			err = '25MB 넘는 그림은 받지 않는다';
			return;
		}
		const url = await new Promise<string>((res) => {
			const fr = new FileReader();
			fr.onload = () => res(String(fr.result));
			fr.readAsDataURL(f);
		});
		if (page.url.searchParams.has('src')) goto('/image/translate', { replace: true, reset: false });
		loadImage(url);
	}

	function sendable(): string {
		const k = Math.min(1, SEND_SIDE / Math.max(W, H));
		const c = document.createElement('canvas');
		c.width = Math.round(W * k);
		c.height = Math.round(H * k);
		c.getContext('2d')!.drawImage(img!, 0, 0, c.width, c.height);
		// [WHY 2026-12-09] WebP 0.92(JPEG 보다 작다 · Basalt·그림 서버 모두 읽는다), 못 만드는 브라우저는 JPEG.
		const w = c.toDataURL('image/webp', 0.92);
		return w.startsWith('data:image/webp') ? w : c.toDataURL('image/jpeg', 0.92);
	}

	async function detect() {
		if (!img || phase) return;
		phase = 'detect';
		t0 = Date.now();
		err = '';
		try {
			const r = await fetch('/api/image/translate', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ image: sendable(), target, hint, think: think ? 'low' : 'none' })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
			blocks = (j.blocks as Omit<Block, 'on'>[]).map((b) => ({ ...b, on: true }));
			fitted = blocks.map((b) => refine(b.box, pixels!));
			detectMs = j.ms;
			if (!blocks.length) err = '번역할 글을 찾지 못했다';
		} catch (e) {
			err = `글 찾기·번역 실패: ${(e as Error).message}`;
		} finally {
			phase = '';
		}
	}

	async function aiErase() {
		if (!img || phase) return;
		phase = 'erase';
		t0 = Date.now();
		err = '';
		try {
			const r = await fetch('/api/image/erase', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ image: sendable() })
			});
			if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
			const im = new Image();
			const objUrl = URL.createObjectURL(await r.blob());
			im.src = objUrl;
			await im.decode().finally(() => URL.revokeObjectURL(objUrl));
			// 원본 크기로 늘린 판 — render 가 지울 칸만 여기서 떠 온다
			const c = document.createElement('canvas');
			c.width = W;
			c.height = H;
			c.getContext('2d')!.drawImage(im, 0, 0, W, H);
			clean = c;
			eraseMs = Number(r.headers.get('x-gen-ms')) + Number(r.headers.get('x-load-ms'));
		} catch (e) {
			err = `AI 지우기 실패: ${(e as Error).message}`;
			eraseMode = 'fill';
		} finally {
			phase = '';
		}
	}

	function draw() {
		if (!canvas || !img) return;
		canvas.width = W;
		canvas.height = H;
		const ctx = canvas.getContext('2d')!;
		if (showOrig || !blocks.length) {
			ctx.drawImage(img, 0, 0);
			return;
		}
		render(ctx, img, W, H, blocks, fitted, { font, bold, align, clean: eraseMode === 'ai' ? clean : null });
	}

	// 번역문·옵션이 바뀌면 다시 그린다
	$effect(() => {
		void [blocks.map((b) => b.tr + b.on), fitted, font, bold, align, eraseMode, clean, showOrig, W, H];
		draw();
	});

	async function saveResult() {
		if (!canvas || !blocks.length || phase) return;
		phase = 'save';
		err = '';
		try {
			showOrig = false;
			draw();
			const desc =
				`이미지 번역(${TARGETS.find((t) => t.v === target)?.label}) · ${srcName ? `원본 ${srcName}` : '올린 그림'} · ` +
				blocks
					.filter((b) => b.on)
					.map((b) => b.tr)
					.join(' / ')
					.slice(0, 1500);
			const fd = new FormData();
			const img = await encodeForSave(canvas, SAVE_MAX);
			fd.set('image', img, img.type === 'image/webp' ? 'translate.webp' : 'translate.png');
			fd.set('prompt', desc);
			fd.set('gen_ms', String(detectMs + (eraseMode === 'ai' ? eraseMs : 0)));
			const r = await fetch('/api/image/save', { method: 'POST', body: fd });
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
			goto(`/image/${String(j.name).replace(/\.(png|webp)$/, '')}`);
		} catch (e) {
			err = `저장 실패: ${(e as Error).message}`;
		} finally {
			phase = '';
		}
	}

	// [WHY 2026-12-09] 저장 형식 = 무손실 WebP(사용자 «원본도 webp · 무손실 지원» — 픽셀은 PNG 와 같고 더 작다). 브라우저가 WebP 를
	//   못 만들면(일부 사파리) PNG. 웹(Vercel Hobby) 요청 본문 상한 4.5MB 를 넘으면 ① 손실 WebP 0.95 → ② 넓이를 줄여 다시.
	//   본문은 바이트 그대로(FormData) — base64 JSON 이면 +33% 다(실측 4.4MB PNG → 5.9MB 본문).
	const SAVE_MAX = 4_200_000;
	async function encodeForSave(src: HTMLCanvasElement, max: number): Promise<Blob> {
		const enc = (c: HTMLCanvasElement, type: string, q?: number) =>
			new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('그림 만들기 실패'))), type, q));
		// 크롬 계열은 WebP 품질 1.0 = 무손실. 모르는 형식이면 toBlob 이 조용히 PNG 를 준다 ⇒ 형식을 보고 고른다.
		const lossless = await enc(src, 'image/webp', 1);
		const best = lossless.type === 'image/webp' ? lossless : await enc(src, 'image/png');
		if (best.size <= max) return best;
		const webpOk = lossless.type === 'image/webp';
		let c = src;
		let b = webpOk ? await enc(c, 'image/webp', 0.95) : best;
		for (let i = 0; i < 6 && b.size > max; i++) {
			const k = Math.sqrt(max / b.size) * 0.9;
			const n = document.createElement('canvas');
			n.width = Math.max(1, Math.round(c.width * k));
			n.height = Math.max(1, Math.round(c.height * k));
			n.getContext('2d')!.drawImage(c, 0, 0, n.width, n.height);
			c = n;
			b = webpOk ? await enc(c, 'image/webp', 0.95) : await enc(c, 'image/png');
		}
		if (b.size > max) throw new Error('그림이 너무 커서 저장 상한(4.2MB) 안으로 못 줄였다');
		return b;
	}

	function pick(i: number) {
		sel = i;
		document.getElementById(`tb-${i}`)?.focus();
	}

	onMount(() => {
		try {
			const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
			if (TARGETS.some((t) => t.v === s.target)) target = s.target;
			think = !!s.think;
			if (s.eraseMode === 'ai' || s.eraseMode === 'fill') eraseMode = s.eraseMode;
			if (s.font === 'serif') font = 'serif';
			if (typeof s.bold === 'boolean') bold = s.bold;
			if (['auto', 'left', 'center'].includes(s.align)) align = s.align;
			if (typeof s.showBoxes === 'boolean') showBoxes = s.showBoxes;
		} catch {
			/* 처음 */
		}
		const src = page.url.searchParams.get('src');
		// ?src=<이름.확장자> · 옛 링크(확장자 없음) = .png
		const from = src && /^[\w-]+$/.test(src) ? `${src}.png` : src;
		if (from && /^[\w-]+\.(png|webp)$/.test(from)) loadImage(`/api/image/file/${from}`, from);
		const onPaste = (e: ClipboardEvent) => {
			const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
			if (f) addFile(f);
		};
		window.addEventListener('paste', onPaste);
		const t = setInterval(() => phase && (now = Date.now()), 500);
		return () => {
			window.removeEventListener('paste', onPaste);
			clearInterval(t);
		};
	});
</script>

<svelte:head><title>이미지 번역 · vibe-ai</title></svelte:head>

<div class="tr">
	<aside class="side">
		<ImageTabs />
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="drop"
			ondragover={(e) => e.preventDefault()}
			ondrop={(e) => {
				e.preventDefault();
				addFile(e.dataTransfer?.files?.[0]);
			}}
		>
			{#if img}
				<span>{W}×{H}{srcName ? ` · ${srcName}` : ''}</span>
			{:else}
				<span>그림을 끌어놓거나 붙여넣기(⌘V)</span>
			{/if}
			<button class="btn sm" onclick={() => fileInput?.click()}>파일 고르기</button>
			<input type="file" accept="image/*" hidden bind:this={fileInput} onchange={(e) => addFile(e.currentTarget.files?.[0])} />
		</div>

		<div class="row">
			<label for="tgt">번역할 말</label>
			<select id="tgt" bind:value={target} onchange={saveOpts}>
				{#each TARGETS as t (t.v)}<option value={t.v}>{t.label}</option>{/each}
			</select>
			<label class="chk" title="번역 품질이 조금 낫고 느리다"><input type="checkbox" bind:checked={think} onchange={saveOpts} /> 생각 low</label>
		</div>
		<input class="hint" placeholder="참고(선택) — 예: 일본 소년 만화 · 반말 · 등장인물 이름은 그대로" bind:value={hint} />
		<button class="go" onclick={detect} disabled={!img || !!phase}>
			{#if phase === 'detect'}글 찾고 번역하는 중… {secs()}초{:else}글 찾기 · 번역{/if}
		</button>

		{#if blocks.length}
			<div class="opts">
				<div class="row">
					<span class="lbl">지우기</span>
					<label class="chk"><input type="radio" bind:group={eraseMode} value="fill" onchange={saveOpts} /> 배경색 채우기</label>
					<label class="chk" title="{hostName('gpu1')} Qwen-Image 가 글자만 지운 판 — 사진·그라데이션 위 글에"><input type="radio" bind:group={eraseMode} value="ai" onchange={saveOpts} /> AI 지우기</label>
				</div>
				{#if eraseMode === 'ai' && !clean}
					<button class="btn sm" onclick={aiErase} disabled={!!phase}>
						{#if phase === 'erase'}글자 지우는 중… {secs()}초{:else}AI 로 글자 지운 판 만들기(~20초 · 모델이 내려가 있으면 +3분){/if}
					</button>
				{:else if complexN && eraseMode === 'fill'}
					<p class="warn">배경이 고르지 않은 덩어리 {complexN}개 — 색 채우기가 티 나면 «AI 지우기»</p>
				{/if}
				<div class="row">
					<span class="lbl">글꼴</span>
					<select bind:value={font} onchange={saveOpts}><option value="sans">고딕</option><option value="serif">명조</option></select>
					<label class="chk"><input type="checkbox" bind:checked={bold} onchange={saveOpts} /> 굵게</label>
					<select bind:value={align} onchange={saveOpts} title="정렬">
						<option value="auto">정렬 자동</option><option value="left">왼쪽</option><option value="center">가운데</option>
					</select>
				</div>
			</div>
			<div class="list">
				<div class="lhead">
					덩어리 {blocks.length}개{detectMs ? ` · ${(detectMs / 1000).toFixed(1)}초` : ''}
					<label class="chk"><input type="checkbox" bind:checked={showBoxes} onchange={saveOpts} /> 상자</label>
				</div>
				{#each blocks as b, i (i)}
					<div class="blk" class:sel={sel === i} class:off={!b.on}>
						<div class="src">
							<input type="checkbox" bind:checked={b.on} title="이 덩어리 번역 켜기/끄기" />
							<span class="no">{i + 1}</span>
							<span class="st" title={b.text}>{b.text}</span>
							{#if fitted[i]?.complex}<span class="cx" title="배경이 고르지 않다">◐</span>{/if}
						</div>
						<textarea id="tb-{i}" rows="2" bind:value={b.tr} onfocus={() => (sel = i)}></textarea>
					</div>
				{/each}
			</div>
			<button class="go save" onclick={saveResult} disabled={!!phase}>{phase === 'save' ? '저장 중…' : '저장(그림 기록에)'}</button>
		{/if}
		{#if err}<div class="err">{err}</div>{/if}
	</aside>

	<main class="view">
		{#if img}
			<div class="bar">
				<button class="btn sm" onmousedown={() => (showOrig = true)} onmouseup={() => (showOrig = false)} onmouseleave={() => (showOrig = false)} disabled={!blocks.length}>
					누르고 있으면 원본
				</button>
				{#if clean && eraseMode === 'ai'}<span class="tag">AI 지운 판 사용 · {(eraseMs / 1000).toFixed(1)}초</span>{/if}
			</div>
			<div class="stage">
				<canvas bind:this={canvas}></canvas>
				{#if showBoxes && !showOrig}
					{#each blocks as b, i (i)}
						{@const r = toPx(b.box, 1000, 1000)}
						<button
							class="box"
							class:sel={sel === i}
							class:off={!b.on}
							style="left:{r.x / 10}%;top:{r.y / 10}%;width:{r.w / 10}%;height:{r.h / 10}%"
							onclick={() => pick(i)}
							title={b.tr}
						><span>{i + 1}</span></button>
					{/each}
				{/if}
			</div>
		{:else}
			<div class="empty">
				<p>🌐 그림 속 글을 찾아 번역하고, 그 자리에 번역문을 덮어쓴다.</p>
				<p class="sub">스크린샷 · 만화 · 포스터 · 메뉴판 — 붙여넣기(⌘V) · 끌어놓기 · 파일 고르기. 이미지 생성 화면의 «번역» 버튼으로도 연다.</p>
			</div>
		{/if}
	</main>
</div>

<style>
	.tr {
		display: flex;
		height: 100%;
		min-height: 0;
		--accent: #2563eb;
	}
	.side {
		width: 380px;
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 14px;
		border-right: 1px solid var(--border-color);
		overflow-y: auto;
	}
	.drop {
		border: 1px dashed var(--border-color);
		border-radius: 8px;
		padding: 10px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 0.8rem;
		color: var(--text-secondary);
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		font-size: 0.82rem;
	}
	.lbl {
		color: var(--text-secondary);
		min-width: 40px;
	}
	.chk {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 0.8rem;
	}
	select,
	.hint,
	textarea {
		background: var(--bg-secondary, transparent);
		color: inherit;
		border: 1px solid var(--border-color);
		border-radius: 6px;
		padding: 5px 7px;
		font: inherit;
		font-size: 0.82rem;
	}
	.go {
		background: var(--accent);
		color: #fff;
		border: none;
		border-radius: 8px;
		padding: 10px;
		font-weight: 600;
		cursor: pointer;
	}
	.go:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.go.save {
		background: #059669;
	}
	.opts {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 0;
		border-top: 1px solid var(--border-color);
	}
	.warn {
		font-size: 0.75rem;
		color: #d97706;
		margin: 0;
	}
	.list {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.lhead {
		display: flex;
		justify-content: space-between;
		font-size: 0.78rem;
		color: var(--text-secondary);
	}
	.blk {
		border: 1px solid var(--border-color);
		border-radius: 6px;
		padding: 6px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.blk.sel {
		border-color: var(--accent);
	}
	.blk.off {
		opacity: 0.5;
	}
	.src {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 0.72rem;
		color: var(--text-secondary);
		min-width: 0;
	}
	.no {
		font-weight: 700;
	}
	.st {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		flex: 1;
	}
	.cx {
		color: #d97706;
	}
	textarea {
		resize: vertical;
		width: 100%;
		box-sizing: border-box;
	}
	.err {
		color: #dc2626;
		font-size: 0.8rem;
		white-space: pre-wrap;
	}
	.view {
		flex: 1;
		min-width: 0;
		overflow: auto;
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.bar {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	.tag {
		font-size: 0.75rem;
		color: var(--text-secondary);
	}
	.stage {
		position: relative;
		align-self: center;
		max-width: 100%;
		line-height: 0;
	}
	.stage canvas {
		max-width: 100%;
		max-height: calc(100vh - 140px);
		border-radius: 6px;
		box-shadow: 0 0 0 1px var(--border-color);
	}
	.box {
		position: absolute;
		border: 1.5px solid #2563ebaa;
		background: #2563eb12;
		padding: 0;
		cursor: pointer;
		border-radius: 3px;
	}
	.box span {
		position: absolute;
		top: -9px;
		left: -9px;
		background: #2563eb;
		color: #fff;
		font-size: 10px;
		line-height: 16px;
		min-width: 16px;
		border-radius: 8px;
		text-align: center;
	}
	.box.sel {
		border-color: #f59e0b;
		background: #f59e0b22;
	}
	.box.off {
		border-style: dashed;
		opacity: 0.5;
	}
	.empty {
		margin: auto;
		text-align: center;
		color: var(--text-secondary);
	}
	.empty .sub {
		font-size: 0.8rem;
	}
</style>
