<script lang="ts">
	// [WHY 2026-12-09] 이미지 생성 · 이미지 번역 = 한 메뉴(«이미지») 아래 두 탭(사용자 «탭으로 만드는 게 나을 것»).
	import ModeTabs from './ModeTabs.svelte';
</script>

<ModeTabs
	tabs={[
		{ href: '/image', label: '🎨 생성', prefix: '/image' },
		{ href: '/image/translate', label: '🌐 번역', prefix: '/image/translate' }
	]}
/>
