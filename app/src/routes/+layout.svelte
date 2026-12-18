<script lang="ts">
	// vibe-ai 앱 껍데기 — 머리 줄(메뉴 · 테마) + 화면 하나. 화면(/agent · /llm · /image · /video · /machines · /wiki)은 높이 100% 로 채운다.
	// [WHY 2026-12-12] 대상 저장소 고름을 머리줄에서 뺐다 — «너무 멀어서 인지가 힘들다»(사용자) ⇒ Code(/agent) 사이드바 맨 위(TargetPicker).
	import '../app.css';
	import { page } from '$app/state';
	import { onMount } from 'svelte';

	let { children }: { children: any } = $props();
	let dark = $state(false);
	const MENU = [
		{ href: '/agent', label: 'Code', prefix: ['/agent'] },
		{ href: '/llm', label: 'Chat', prefix: ['/llm'] },
		{ href: '/image', label: 'Image', prefix: ['/image'] },
		{ href: '/video', label: 'Video', prefix: ['/video'] },
		{ href: '/machines', label: 'Machines', prefix: ['/machines'] },
		{ href: '/wiki', label: 'Wiki', prefix: ['/wiki'] }
	];
	const on = (m: (typeof MENU)[number]) => m.prefix.some((p) => page.url.pathname.startsWith(p));

	function toggleDark() {
		dark = !dark;
		document.documentElement.classList.toggle('dark', dark);
		localStorage.setItem('theme', dark ? 'dark' : 'light');
	}
	onMount(() => (dark = document.documentElement.classList.contains('dark')));
</script>

<div class="layout">
	<header class="header">
		<a class="logo" href="/">vibe-ai</a>
		<nav class="menu">
			{#each MENU as m (m.href)}
				<a href={m.href} class:on={on(m)}>{m.label}</a>
			{/each}
		</nav>
		<div class="right">
			<button class="theme" onclick={toggleDark} aria-label="테마 바꾸기">{dark ? '☀' : '☾'}</button>
		</div>
	</header>
	<main class="content">
		{@render children()}
	</main>
</div>

<style>
	.layout {
		display: flex;
		flex-direction: column;
		height: 100vh;
		overflow: hidden;
	}
	.header {
		height: 48px;
		flex: none;
		display: flex;
		align-items: center;
		gap: 1rem;
		padding: 0 1rem;
		background: var(--bg-primary);
		border-bottom: 1px solid var(--border-color);
	}
	.logo {
		font-weight: 800;
		font-size: 1.1rem;
		text-decoration: none;
		background: linear-gradient(135deg, #3b82f6, #22c55e);
		-webkit-background-clip: text;
		background-clip: text;
		-webkit-text-fill-color: transparent;
	}
	.menu {
		display: flex;
		gap: 0.25rem;
	}
	.menu a {
		padding: 0.3rem 0.75rem;
		border-radius: 6px;
		color: var(--text-secondary);
		text-decoration: none;
		font-weight: 600;
	}
	.menu a.on {
		background: #2563eb;
		color: #fff;
	}
	.right {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}
	.theme {
		font-size: 1.1rem;
		padding: 0.25rem 0.5rem;
		color: var(--text-secondary);
	}
	.content {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		background: var(--bg-secondary);
	}
</style>
