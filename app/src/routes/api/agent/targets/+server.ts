// [WHY 2026-12-12] 이 데몬이 맡는 대상 이름들 — 데몬 하나가 여러 대상을 맡는다(lib/server/target.ts 대상 등록부).
//   웹 앱이 옛 «대상마다 데몬» 구성(VIBE_AI_AGENTDS)으로 떠 있을 때, 기본 데몬이 이미 그 대상을 넘겨받았는지 물어보는 곳이다
//   (lib/server/agentd.ts resolveAgentd — 옛 데몬은 이 주소가 없어 404 ⇒ 예전대로 대상별 데몬으로 넘긴다).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { targetNames } from '#lib/server/target.ts';

export const GET: RequestHandler = () => {
	try {
		return json({ targets: targetNames() });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 503 });
	}
};
