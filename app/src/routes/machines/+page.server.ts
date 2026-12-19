// [WHY 2026-12-11] 머신 상태 화면의 서버 로드 — 대상 설정 host_budget 어댑터(lib/server/host-budget.ts)가 읽는다.
//   조회 실패는 빈 화면이 아니라 오류 띠로(«머신이 없다»와 구별). 클라이언트가 10초마다 `app:machines` 로 다시 부른다.
// [WHY 2026-12-17] 사용자 «머신에 로컬 에이전트 예약 스위치» — 쓰기는 `reserve` 동작 하나(장부 agent_reserve_gb 한 칸).
//   켜기 = Basalt 올리기 문턱(LOAD_NEED_GB)만큼 · 끄기 = 비움. 폼 동작이라 SvelteKit 이 같은 출처만 받는다.
// [WHY 2026-12-19] 사용자 «로컬 에이전트 예약을 10GB 단위로 조절할수 있게» → «스크롤바 같은걸로» — 폼 칸 둘: toggle(on = LOAD_NEED_GB ·
//   off = 비움) · gb(슬라이더 · RESERVE_STEP_GB 눈금). 단위 · 예산 확인은 setAgentReserve.
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { RESERVE_HOSTS, RESERVE_STEP_GB, loadMachines, setAgentReserve } from '#lib/server/host-budget.ts';
import { LOAD_NEED_GB, NANO_NEED_GB } from '#lib/server/llm-backend.ts';

export const load: PageServerLoad = async ({ depends }) => {
	depends('app:machines');
	try {
		return {
			ok: true as const,
			machines: await loadMachines(),
			reserveHosts: [...RESERVE_HOSTS] as string[],
			reserveGb: LOAD_NEED_GB,
			reserveStepGb: RESERVE_STEP_GB,
			nanoNeedGb: NANO_NEED_GB,
			serverNow: new Date().toISOString()
		};
	} catch (e) {
		return { ok: false as const, error: String((e as Error)?.message ?? e) };
	}
};

export const actions: Actions = {
	reserve: async ({ request }) => {
		const f = await request.formData();
		const host = String(f.get('host') ?? '');
		// 스위치 = toggle(on · off) · 슬라이더 = gb. 스위치를 끄는 제출에도 슬라이더 칸이 실려 오므로 toggle 을 먼저 본다.
		const toggle = String(f.get('toggle') ?? '');
		const gb = toggle === 'off' ? null : toggle === 'on' ? LOAD_NEED_GB : Number(String(f.get('gb') ?? '').trim() || NaN);
		try {
			await setAgentReserve(host, gb);
			return { host, gb };
		} catch (e) {
			return fail(400, { host, error: String((e as Error)?.message ?? e) });
		}
	}
};
