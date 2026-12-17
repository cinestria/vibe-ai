import type { LayoutServerLoad } from './$types';
import { pickTarget, targetInfo, targetNames } from '#lib/server/target.ts';
import { agentdTargets, pickAgentd, TARGET_COOKIE } from '#lib/server/agentd.ts';
import { GPU_HOSTS, hostLabel } from '#lib/server/machine.ts';

// [WHY 2026-12-12] 대상 저장소 고름은 Code(/agent) 사이드바 맨 위(TargetPicker)로 옮겼다 — 예전 자리(머리줄)가 «너무 멀어서 인지가 힘들다»(사용자).
// 싣는 값은 그대로다 — 설정을 못 읽으면 이유를 보여 주고 화면은 그대로 뜬다(Chat·Image 는 대상 없이도 돈다).
// [WHY 2026-12-11] 대상별 실행 데몬이 여럿이면(VIBE_AI_AGENTDS · 옛 방식) 고를 목록과 지금 고른 것(쿠키)을 싣는다 — Code 탭이 그 대상의 데몬을 본다.
// [WHY 2026-12-12] 이제 데몬 하나가 여러 대상을 맡는다(lib/server/target.ts 대상 등록부) — VIBE_AI_AGENTDS 가 없으면 목록 = 등록된 대상들.
//   쿠키는 그대로 데몬에 넘어가고(hooks 가 머리를 그대로 넘긴다) 데몬이 그 대상의 실행만 보여 준다. 웹 앱과 데몬은 같은 app/.env* 를 읽어 목록이 같다.
export const load: LayoutServerLoad = async ({ cookies }) => {
	let base: { name: string; config: string } | null = null;
	let targetError: string | null = null;
	let targets: string[] = [];
	let current: string | null = null;
	try {
		const legacy = agentdTargets().length > 1; // 옛 방식 — 대상마다 데몬(이름 = VIBE_AI_AGENTDS 의 것)
		targets = legacy ? agentdTargets().map((t) => t.name) : targetNames();
		current = legacy ? (pickAgentd(cookies.get(TARGET_COOKIE))?.name ?? null) : pickTarget(cookies.get(TARGET_COOKIE));
	} catch (e) {
		targetError = (e as Error).message;
	}
	try {
		// 지금 고른 대상의 이름 · 설정 폴더(옛 방식에서 다른 데몬의 대상이면 이 프로세스는 모른다 ⇒ 기본 대상의 것)
		const t = targetInfo(current && targetNames().includes(current) ? current : null);
		base = { name: t.name, config: t.configDir };
	} catch (e) {
		targetError ??= (e as Error).message;
	}
	// [WHY 2026-12-12] 화면에 보일 호스트 이름(~/.config/vibe-ai/machine.json hosts.<역할>.label) — 화면은 #lib/host-names 로 읽는다. 설정을 못 읽으면 역할 이름.
	const hostNames: Record<string, string> = {};
	for (const h of GPU_HOSTS)
		try {
			hostNames[h] = hostLabel(h);
		} catch {
			hostNames[h] = h;
		}
	return { target: base, targetError, targets, current, hostNames };
};
