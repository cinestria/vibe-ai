// [WHY 2026-12-12] 사용자 «open-webui 를 가져와서 ChatV2 탭을 만들어 붙여 봐» — Open WebUI 를 맥에 따로 띄우고(bin/run-open-webui.command ·
//   127.0.0.1:5200 · 모델 = 관문 /auto/v1) 이 탭이 iframe 으로 보여 준다. 화면 소스를 옮겨 오지 않은 까닭: 그쪽 대화 컴포넌트는 Svelte 4
//   문법 · Tailwind · 자기 전역 저장소와 FastAPI 백엔드에 묶여 있어(Chat.svelte 약 5,800줄) 떼어 오면 백엔드까지 흉내 내야 한다.
//   여기서는 떠 있는지만 본다(서버 쪽 127.0.0.1 — 브라우저는 같은 맥의 :5200 을 연다).
import type { PageServerLoad } from './$types';

const PORT = Number(process.env.VIBE_AI_OPEN_WEBUI_PORT || 5200);

export const load: PageServerLoad = async ({ depends }) => {
	depends('app:chatv2');
	let up = false;
	try {
		const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2000) });
		up = r.ok;
	} catch {
		up = false;
	}
	return { up, port: PORT };
};
