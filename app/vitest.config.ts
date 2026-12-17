import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// [WHY] SvelteKit vite 플러그인 없이 순수 노드 환경에서 서버 로직(바이너리 디코더 등)을
//       테스트한다. $lib alias에 의존하지 않도록 테스트는 상대경로 import를 사용한다.
export default defineConfig({
	test: {
		environment: 'node',
		include: ['src/**/*.{test,spec}.{js,ts}'],
		// [WHY 2026-12-12] 머신 설정 = 견본(local.example) 고정 — 사용자의 local/machine.json 값에 시험이 흔들리지 않게.
		env: { VIBE_AI_MACHINE: fileURLToPath(new URL('../local.example/machine.json', import.meta.url)) }
	}
});
