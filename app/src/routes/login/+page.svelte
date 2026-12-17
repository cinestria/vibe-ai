<script lang="ts">
	// [WHY] 공유 비밀번호 게이트의 로그인 화면. 비번만 입력(ID 없음). 맞으면 서버가
	//   30일 서명 쿠키 발급 후 홈으로 리다이렉트. 틀리면 form.error 메시지 표시. (signal과 동일)
	import type { ActionData } from './$types';
	let { form }: { form: ActionData } = $props();
</script>

<div class="login-wrap">
	<form method="POST" class="login-card">
		<h1>vibe-ai</h1>
		<p>비밀번호를 입력하세요.</p>
		<input
			type="password"
			name="password"
			placeholder="비밀번호"
			autocomplete="current-password"
			required
		/>
		{#if form?.error}
			<p class="err">{form.error}</p>
		{/if}
		<button type="submit">로그인</button>
		<p class="hint">로그인 상태는 30일간 유지됩니다.</p>
	</form>
</div>

<style>
	.login-wrap {
		min-height: 70vh;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 2rem;
	}
	.login-card {
		width: 100%;
		max-width: 320px;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		padding: 2rem;
		border: 1px solid rgba(128, 128, 128, 0.25);
		border-radius: 12px;
	}
	h1 {
		margin: 0;
		font-size: 1.5rem;
	}
	p {
		margin: 0;
		font-size: 0.9rem;
		opacity: 0.75;
	}
	input {
		padding: 0.6rem 0.75rem;
		border: 1px solid rgba(128, 128, 128, 0.4);
		border-radius: 8px;
		font-size: 1rem;
		background: transparent;
		color: inherit;
	}
	button {
		padding: 0.6rem 0.75rem;
		border: none;
		border-radius: 8px;
		background: #2563eb;
		color: #fff;
		font-size: 1rem;
		cursor: pointer;
	}
	button:hover {
		background: #1d4ed8;
	}
	.err {
		color: #dc2626;
		font-size: 0.85rem;
	}
	.hint {
		font-size: 0.75rem;
		opacity: 0.55;
		text-align: center;
	}
</style>
