<script lang="ts">
	// [WHY 2026-12-12] 사용자 «입력창에 / 를 입력하면 클로드처럼 쓸 수 있는 스킬 목록이 나왔으면» — 글이 «/» 로 시작하는 동안
	//   입력창 위에 목록을 띄운다. ↑↓ 로 고르고 Enter·Tab 으로 넣는다(`/이름 ` — 뒤에 인자를 이어 쓴다) · Esc 로 닫는다.
	//   글쇠는 입력창이 받으므로 부모가 keydown 에서 handleKey 를 먼저 부른다(true = 여기서 썼다 → 보내기로 넘기지 않는다).
	import { filterSlash, slashQuery, type SlashItem } from '#lib/slash-menu.ts';

	// runId = 열린 실행 — 그 실행의 대상 스킬을 받는다(사이드바에서 다른 대상을 골라도 이어서 지시는 그 실행의 대상에서 돈다).
	let { text, onpick, runId = null }: { text: string; onpick: (name: string) => void; runId?: string | null } = $props();

	let items = $state<SlashItem[]>([]);
	let sel = $state(0);
	// 닫은 순간의 글 — 그 글 그대로인 동안만 닫혀 있다(글자를 더 치거나 지우면 다시 뜬다).
	let closedAt = $state<string | null>(null);
	let listEl = $state<HTMLElement>();

	const q = $derived(slashQuery(text));
	const shown = $derived(q === null || closedAt === text ? [] : filterSlash(items, q));

	// 열릴 때마다 새로 읽는다 — 그 사이 생긴 스킬이 보이게(파일 몇 개 읽는 값싼 호출).
	const open = $derived(q !== null);
	$effect(() => {
		if (!open) return;
		fetch(runId ? `/api/agent/skills?run=${encodeURIComponent(runId)}` : '/api/agent/skills')
			.then((r) => (r.ok ? r.json() : null))
			.then((j) => {
				if (Array.isArray(j?.items)) items = j.items;
			})
			.catch(() => {});
	});
	$effect(() => {
		void q;
		sel = 0;
	});
	$effect(() => {
		if (closedAt !== null && closedAt !== text) closedAt = null; // 글이 바뀌면 닫음을 잊는다 — 지웠다가 다시 «/» 를 쳐도 뜬다
	});
	$effect(() => {
		listEl?.children[sel]?.scrollIntoView({ block: 'nearest' });
	});

	// [WHY 2026-12-12] 사용자 «다른 곳을 클릭하면 닫혀야 되는데 안 닫히네» — 목록·입력창(같은 감싸개 안) 밖을 누르면 닫는다.
	//   입력창을 누르는 것은 글을 고치려는 것이라 그대로 둔다.
	$effect(() => {
		if (!shown.length) return;
		const onDown = (e: PointerEvent) => {
			const box = listEl?.parentElement;
			if (box && e.target instanceof Node && !box.contains(e.target)) closedAt = text;
		};
		window.addEventListener('pointerdown', onDown, true);
		return () => window.removeEventListener('pointerdown', onDown, true);
	});

	export function handleKey(e: KeyboardEvent): boolean {
		if (!shown.length || e.isComposing) return false;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			sel = (sel + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length;
		} else if ((e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
			onpick(shown[sel].name);
		} else if (e.key === 'Escape') {
			closedAt = text;
		} else return false;
		e.preventDefault();
		e.stopPropagation();
		return true;
	}
</script>

{#if shown.length}
	<div class="slash" role="listbox" aria-label="스킬 · 슬래시 명령" bind:this={listEl}>
		{#each shown as it, i (it.name)}
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<div
				class="it"
				class:on={i === sel}
				role="option"
				tabindex="-1"
				aria-selected={i === sel}
				title={it.desc}
				onmousedown={(e) => e.preventDefault()}
				onmousemove={() => (sel = i)}
				onclick={() => onpick(it.name)}
			>
				<span class="name">/{it.name}</span>
				<span class="desc">{it.desc}</span>
			</div>
		{/each}
	</div>
{/if}

<style>
	.slash {
		position: absolute;
		left: 0;
		bottom: calc(100% + 6px);
		z-index: 30;
		width: min(640px, 100%);
		max-height: 320px;
		overflow-y: auto;
		padding: 6px;
		border: 1px solid var(--border-color);
		border-radius: 12px;
		background: var(--bg-primary);
		box-shadow: 0 8px 28px rgb(0 0 0 / 0.14);
	}
	.it {
		display: flex;
		align-items: baseline;
		gap: 12px;
		padding: 6px 10px;
		border-radius: 8px;
		cursor: pointer;
		font-size: 13px;
	}
	.it.on {
		background: var(--accent, #2563eb);
		color: #fff;
	}
	.name {
		flex: none;
		font-family: var(--font-mono);
	}
	.desc {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--text-secondary);
		font-size: 12px;
	}
	.it.on .desc {
		color: rgb(255 255 255 / 0.85);
	}
</style>
