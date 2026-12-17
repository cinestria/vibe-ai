// [WHY 2026-12-09] 사용자 «gpu2에서 작업할건지 gpu1에서 작업할건지도 · 자동선택도» — Code(/agent) · Chat(/llm) 작업 호스트. auto = 서버 배분기.
// [WHY 2026-12-10] 사용자 «예비호스트로 연결은 해놔» — 맥 예비(mac · hosts/mac-llm · 느린 예비)가 네 번째 선택지다.
//   순수 모듈(vitest llm-hosts.test.ts) — llm-prefs.svelte 가 다시 내보낸다(페이지 import 는 그대로).
export const LLM_HOSTS = [
	{ v: 'auto', label: '자동' },
	{ v: 'gpu1', label: 'gpu1' },
	{ v: 'gpu2', label: 'gpu2' },
	{ v: 'mac', label: '맥 · 예비(oMLX) · 64K' }
] as const;
export type LlmHostPref = (typeof LLM_HOSTS)[number]['v'];
export type LlmHostState = { host: string; reachable: boolean; loaded: boolean; loading: boolean; running: number; queued: number };

/** 작업 호스트 상자의 글자 — 호스트별 상태(`/api/llm/status` hosts)를 붙인다. Chat · Code 공용.
 *  [WHY 2026-12-10] 맥 예비의 말은 따로다 — llama-server 는 필요할 때 띄워졌다 스스로 내려간다(유휴 10분) ⇒ «올라감»/«내려감»(`macUp`).
 *  Basalt 말(«대기» · «닿지 않음» · «올리는 중»)은 예비에 붙지 않는다. */
export function hostOptionLabel(v: string, label: string, hosts: LlmHostState[], macUp?: boolean | null): string {
	// [WHY 2026-12-10] auto 라벨도 label 인자를 쓴다 — Code 헤더가 «자동(gpu1)» 처럼 이 실행이 쓴 호스트를 붙이려고(기본 '자동'이면 예전 그대로).
	if (v === 'auto') return `작업 호스트: ${label}`;
	if (v === 'mac') return `작업 호스트: ${label}${macUp == null ? '' : macUp ? ' · 올라감' : ' · 내려감'}`;
	const h = hosts.find((x) => x.host === v);
	const st = !h ? '' : !h.reachable ? ' · 닿지 않음' : h.loaded ? ` · 올라감${h.running + h.queued ? ` (${h.running + h.queued})` : ''}` : h.loading ? ' · 올리는 중' : ' · 대기';
	return `작업 호스트: ${label}${st}`;
}