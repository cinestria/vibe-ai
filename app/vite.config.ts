import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import { defineConfig } from 'vite';

// [WHY 2026-12-11] 다른 웹 앱(5173 · https)과 같은 맥에서 함께 뜰 수 있다 — 포트를 따로 쓴다.
//   평문 http: 승인 카드 주소(QWEN_LOCAL_APPROVAL_URL)는 샌드박스 밖 검사 훅이 이 서버로 부른다(127.0.0.1).
// [WHY 2026-12-11] SvelteKit 3 — svelte.config.js 는 더 읽지 않는다(config_file_unsupported) · 설정은 sveltekit({...}) 에 평평하게.
//   로컬 전용 도구 — 실행기·워크트리·샌드박스가 이 맥에 있어야 돈다. 빌드본은 adapter-node 로 같은 맥에서 띄울 때만 쓴다.
//   Vite 8(rolldown) — 예전 optimizeDeps.esbuildOptions.sourcemap=false(esbuild 상주 메모리 줄이기)는 rolldown 에 같은 칸이 없어 뺐다.
// [WHY 2026-12-11] 실행 데몬(VIBE_AI_ROLE=agentd · bin/vibe-ai-agentd)도 같은 앱이다 — 기본 포트 5190 · 127.0.0.1 에만 ·
//   의존성 캐시를 따로(같은 폴더에서 웹 앱과 함께 떠도 .vite 를 서로 지우지 않게).
const agentd = process.env.VIBE_AI_ROLE === 'agentd';
export default defineConfig({
	plugins: [sveltekit({ adapter: adapter() })],
	...(agentd ? { cacheDir: 'node_modules/.vite-agentd' } : {}),
	server: {
		port: Number(process.env.PORT ?? (agentd ? 5190 : 5180)),
		strictPort: true,
		...(agentd ? { host: '127.0.0.1' } : {})
	}
});
