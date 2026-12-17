<script lang="ts">
	// [WHY 2026-12-07] 로컬 에이전트 오른쪽 터미널 패널(사용자 「클로드처럼 오른쪽에 터미널 창」).
	//   탭 둘: 셸 = 그 실행 워크트리의 샌드박스 bash(서버 `#lib/server/local-agent-term` · 병합 전 검사와 같은 울타리) ·
	//   검사 출력 = 병합 전 검사가 줄 단위로 흐르는 곳(check_log 사건). 검사 명령은 서버가 바뀐 파일로 고른다(local-agent-checks).
	//   xterm 은 브라우저 전용이라 onMount 에서 동적 import 한다(SSR 에 싣지 않는다).
	import { onMount, tick } from 'svelte';
	import '@xterm/xterm/css/xterm.css';

	type CheckLine = { k: 'h' | 'l' | 'ok' | 'bad'; v: string };
	let {
		runId,
		checkLines,
		checkRunning
	}: { runId: string | null; checkLines: CheckLine[]; checkRunning: boolean } = $props();

	let tab = $state<'shell' | 'check'>('shell');
	let host: HTMLDivElement | undefined = $state();
	let checkBox: HTMLPreElement | undefined = $state();
	let alive = $state(false);
	let note = $state('');
	let term: any = null;
	let fit: any = null;
	let ctrl: AbortController | null = null;
	let connected: string | null = null;
	let pending = '';
	let sending = false;

	const api = (id: string) => `/api/agent/runs/${id}/term`;
	const post = (id: string, body: object) =>
		fetch(api(id), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => {
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			return j;
		});

	async function flush(id: string) {
		if (sending) return;
		sending = true;
		try {
			while (pending) {
				const x = pending;
				pending = '';
				await post(id, { op: 'input', data: x }).catch((e) => (note = e.message));
			}
		} finally {
			sending = false;
		}
	}

	async function connect(id: string) {
		ctrl?.abort();
		connected = id;
		note = '';
		term?.reset();
		if (!term) return;
		try {
			await post(id, { op: 'start', cols: term.cols, rows: term.rows });
		} catch (e) {
			note = (e as Error).message;
			alive = false;
			return;
		}
		alive = true;
		const c = (ctrl = new AbortController());
		try {
			const res = await fetch(api(id), { signal: c.signal });
			const rd = res.body!.getReader();
			const dec = new TextDecoder();
			let buf = '';
			for (;;) {
				const { value, done } = await rd.read();
				if (done) break;
				buf += dec.decode(value, { stream: true });
				let i: number;
				while ((i = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, i);
					buf = buf.slice(i + 1);
					if (!line) continue;
					const m = JSON.parse(line);
					if (m.t === 'out') term.write(Uint8Array.from(atob(m.b), (ch) => ch.charCodeAt(0)));
					else if (m.t === 'exit') alive = false;
					else if (m.t === 'error') note = m.v;
				}
			}
		} catch {
			/* abort = 다른 실행으로 옮김 */
		}
	}

	async function restart() {
		if (runId) await connect(runId);
		term?.focus();
	}

	async function kill() {
		if (runId) await post(runId, { op: 'kill' }).catch((e) => (note = e.message));
	}

	let resizeTimer: ReturnType<typeof setTimeout> | undefined;
	function refit() {
		if (!fit || !term || tab !== 'shell') return;
		try {
			fit.fit();
		} catch {
			return;
		}
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(() => {
			if (connected && alive) post(connected, { op: 'resize', cols: term.cols, rows: term.rows }).catch(() => {});
		}, 150);
	}

	onMount(() => {
		let ro: ResizeObserver | undefined;
		(async () => {
			const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
			term = new Terminal({
				fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
				fontSize: 12,
				cursorBlink: true,
				scrollback: 5000,
				theme: { background: '#0b1220', foreground: '#d6deeb' }
			});
			fit = new FitAddon();
			term.loadAddon(fit);
			term.open(host!);
			fit.fit();
			term.onData((d: string) => {
				if (!connected || !alive) return;
				pending += d;
				flush(connected);
			});
			ro = new ResizeObserver(() => refit());
			ro.observe(host!);
			if (runId) connect(runId);
		})();
		return () => {
			ro?.disconnect();
			ctrl?.abort();
			term?.dispose();
		};
	});

	// 실행을 바꾸면 그 실행의 셸로 다시 붙는다
	$effect(() => {
		const id = runId;
		if (term && id && id !== connected) connect(id);
	});
	// 병합 전 검사가 돌기 시작하면 그 탭을 보여 준다
	$effect(() => {
		if (checkRunning) tab = 'check';
	});
	$effect(() => {
		void checkLines.length;
		if (tab === 'check' && checkBox) tick().then(() => checkBox && (checkBox.scrollTop = checkBox.scrollHeight));
	});
	$effect(() => {
		if (tab === 'shell') tick().then(refit);
	});
</script>

<div class="term">
	<div class="tabs">
		<button class:on={tab === 'shell'} onclick={() => (tab = 'shell')}>셸 {#if alive}<span class="dot"></span>{/if}</button>
		<button class:on={tab === 'check'} onclick={() => (tab = 'check')}>검사 출력 {#if checkRunning}<span class="spin">●</span>{/if}</button>
		<span class="grow"></span>
		{#if tab === 'shell'}
			{#if alive}<button onclick={kill} title="셸을 끝낸다">끄기</button>{:else}<button onclick={restart} disabled={!runId}>셸 시작</button>{/if}
		{/if}
	</div>
	<div class="hint">
		{#if tab === 'shell'}
			샌드박스 셸 — 이 실행의 워크트리 · 병합 전 검사와 같은 울타리(네트워크 = localhost · 쓰기 = 워크트리·임시·빌드 캐시 · 비밀 경로 읽기 거부){#if runId}
				· 시험 DB 는 <code>$LOCAL_PG_URL</code>{/if}
		{:else}
			«main 에 병합·푸시…» 다이얼로그의 병합 전 검사 출력
		{/if}
	</div>
	{#if note}<div class="note">{note}</div>{/if}
	<div class="body">
		<div class="xterm-host" class:hidden={tab !== 'shell'} bind:this={host}></div>
		{#if tab === 'check'}
			<pre class="check" bind:this={checkBox}>{#each checkLines as l, i (i)}<span class={l.k}>{l.v}</span>{'\n'}{:else}<span class="h">아직 병합 전 검사가 돈 적이 없다</span>{/each}</pre>
		{/if}
	</div>
</div>

<style>
	.term {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: #0b1220;
		color: #d6deeb;
	}
	.tabs {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 6px 8px;
		border-bottom: 1px solid var(--border-color, #334);
	}
	.tabs button {
		font-size: 12px;
		padding: 3px 8px;
		border-radius: 6px;
		border: 1px solid transparent;
		background: transparent;
		color: inherit;
		cursor: pointer;
		opacity: 0.75;
	}
	.tabs button.on {
		opacity: 1;
		border-color: var(--border-color, #445);
		background: rgba(255, 255, 255, 0.06);
	}
	.tabs button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.grow {
		flex: 1;
	}
	.dot {
		display: inline-block;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: #22c55e;
		margin-left: 4px;
		vertical-align: middle;
	}
	.spin {
		color: #f59e0b;
		animation: blink 1s infinite;
	}
	@keyframes blink {
		50% {
			opacity: 0.3;
		}
	}
	.hint {
		font-size: 11px;
		opacity: 0.6;
		padding: 4px 10px;
	}
	.note {
		font-size: 11px;
		padding: 2px 10px;
		color: #f59e0b;
		word-break: break-all;
	}
	.body {
		flex: 1;
		min-height: 0;
		position: relative;
	}
	.xterm-host {
		position: absolute;
		inset: 4px 0 0 8px;
	}
	.xterm-host.hidden {
		visibility: hidden;
	}
	.check {
		position: absolute;
		inset: 0;
		margin: 0;
		padding: 8px 10px;
		overflow: auto;
		font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
		white-space: pre-wrap;
		word-break: break-all;
	}
	.check .h {
		color: #7dd3fc;
	}
	.check .ok {
		color: #22c55e;
		font-weight: 600;
	}
	.check .bad {
		color: #ef4444;
		font-weight: 600;
	}
</style>
