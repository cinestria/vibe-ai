// [WHY 2026-12-11] SvelteKit 3 — 환경변수는 여기 선언한 것만 `$app/env/private` 에서 이름으로 꺼낸다($env/dynamic/private 는 폐기 예정).
//   값은 dev · 빌드 때 app/.env(.env.local)에서, 빌드본은 프로세스 환경에서 읽는다. 모두 서버 전용(public 아님).
//   전부 «없어도 된다» — 없으면 그 기능이 꺼지거나 기본값을 쓴다(각 사용처의 주석). schema 를 안 주면 «반드시 있어야 함»이 되므로 opt 를 준다.
import { defineEnvVars } from '@sveltejs/kit/env';

const opt = { schema: (v: string | undefined) => v };

export const variables = defineEnvVars({
	// 경로 넷 — hooks.server.ts 가 process.env 로 옮겨 lib/server/target.ts · bin/* 가 같은 값을 본다(README «경로 세 개»).
	VIBE_AI_HOME: { ...opt, description: '도구 자리(이 저장소) — 비우면 app/ 의 위' },
	VIBE_AI_TARGET: { ...opt, description: '대상 저장소의 main 체크아웃' },
	VIBE_AI_TARGET_CONFIG: { ...opt, description: '대상 설정 폴더 — 기본 $VIBE_AI_TARGET/.local_llm' },
	VIBE_AI_DATA: { ...opt, description: '실행 기록·채팅·그림 데이터 폴더 — 기본 ~/.local/share/vibe-ai' },
	VIBE_AI_CONFIG: { ...opt, description: '설정 자리(대상 설정 targets/ · 머신 설정 machine.json) — 기본 ~/.config/vibe-ai · 고정 판은 무시하고 얼린 사본(lib/server/target.ts configDirs)' },
	VIBE_AI_MACHINE: { ...opt, description: '머신 설정 파일 — 기본 <설정 자리>/machine.json, 없으면 local.example/machine.json(lib/server/machine.ts)' },
	VIBE_AI_PROFILE_DIR: { ...opt, description: '더한 대상 파일(.env.<이름>)을 찾을 폴더 — 기본 = app/.env 옆(시험용)' },
	SCHED_DATABASE_URL: { ...opt, description: '호스트 예산(sched-db) DB 주소 — 비우면 SCHED_ENV_FILE · 대상 .env 의 DATABASE_URL' },
	// [WHY 2026-12-11] 실행 데몬(lib/server/agentd.ts) — 웹 앱은 /api/agent/* 를 이 주소로 넘긴다. 비우면 웹 앱이 실행도 맡는다.
	VIBE_AI_AGENTD_URL: { ...opt, description: '실행 데몬 주소(예 http://127.0.0.1:5190) — 비우면 한 프로세스' },
	VIBE_AI_AGENTDS: { ...opt, description: '옛 방식(대상마다 데몬) — "이름=주소,이름=주소"(앞이 기본). 이제 데몬 하나가 모든 대상을 맡는다(VIBE_AI_AGENTD_URL)' },
	SCHED_ENV_FILE: { ...opt, description: '호스트 예산(sched-db) DB 주소를 담은 env 파일(절대 경로) — 대상 저장소의 .env 가 아닌 곳에 있을 때' },
	VIBE_AI_ROLE: { ...opt, description: "'agentd' = 이 프로세스가 실행 데몬(bin/vibe-ai-agentd 가 준다)" },
	// 접근 암호(빌드본만 — dev 는 늘 통과)
	ADMIN_PASSWORD: { ...opt, description: '빌드본 접근 암호 — 비우면 게이트 꺼짐' },
	ADMIN_SESSION_SECRET: { ...opt, description: '세션 쿠키 서명 키' },
	// 모델 서버 주소 — 주면 터널·원격 기동을 스스로 하지 않는다(lib/server/llm-backend.ts SERVICES)
	GPU1_LLM_URL: { ...opt, description: 'gpu1 Basalt(Qwen4) 주소' },
	GPU2_LLM_URL: { ...opt, description: 'gpu2 Basalt(Qwen4) 주소' },
	NANO_LLM_URL: { ...opt, description: 'gpu2 미스트랄 5 나노(Basalt) 주소' },
	NANO_GPU1_LLM_URL: { ...opt, description: 'gpu1 미스트랄 5 나노(Basalt) 주소' },
	IMAGE_URL: { ...opt, description: 'gpu1 그림 서버 주소' },
	SEARX_URL: { ...opt, description: 'SearXNG(웹 검색) 주소' },
	OLLAMA_URL: { ...opt, description: 'gpu1 ollama(검사 모델) 주소' },
	ACCESS_CLIENT_ID: { ...opt, description: 'Cloudflare Access 서비스 토큰 id' },
	ACCESS_CLIENT_SECRET: { ...opt, description: 'Cloudflare Access 서비스 토큰 secret' },
	LLM_LOG_DIR: { ...opt, description: '채팅 기록 폴더 — 기본 $VIBE_AI_DATA/llm-chats' },
	// R2 — 있으면 그림·첨부를 R2 에, 없으면 데이터 폴더 디스크에(lib/server/blob-store.ts)
	R2_ACCOUNT_ID: opt,
	R2_ACCESS_KEY_ID: opt,
	R2_SECRET_ACCESS_KEY: opt,
	R2_BUCKET: opt
});
