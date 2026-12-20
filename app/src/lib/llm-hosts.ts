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
// [WHY 2026-12-18] 사용자 «Code 와 챗에서 Qwen4 말고 미스트랄5 나노 선택» — 모델 목록(`/api/llm/status` models)의 `hosts` = 그 모델이 도는
//   호스트(나노 = gpu2 의 따로 띄우는 Basalt). 없으면 Basalt 모델이라 어느 호스트든. 모델이 호스트를 정하면 다른 호스트 선택지를 막고(자동은 늘 된다),
//   모델을 바꿨는데 고른 호스트가 안 되면 자동으로 돌린다 — 서버(llm-backend nanoHostError)도 같은 규칙으로 거절한다.
export type LlmModelInfo = { name: string; ctx: number | null; vision: boolean; hosts?: string[] };

export function hostAllowed(v: string, model: string, models: LlmModelInfo[]): boolean {
	const hs = models.find((m) => m.name === model)?.hosts;
	return !hs || v === 'auto' || hs.includes(v);
}

export function hostForModel(host: string, model: string, models: LlmModelInfo[]): string {
	return hostAllowed(host, model, models) ? host : 'auto';
}

const ctxText = (n: number) => (n >= 1048576 && n % 1048576 === 0 ? `${n / 1048576}M` : `${Math.round(n / 1024)}K`);

/** 모델 선택지 글자 — Chat · Code 공용. name = 역할 이름 → 화면 이름. up = 호스트가 정해진 모델(나노)이 지금 떠 있나(모르면 null). */
export function modelOptionLabel(m: LlmModelInfo, name: (h: string) => string = (h) => h, up: boolean | null = null): string {
	const own = !!m.hosts?.length;
	const parts = [m.name, own ? 'MXFP4' : 'NVFP4'];
	if (m.ctx) parts.push(`${ctxText(m.ctx)} 컨텍스트`);
	if (m.vision) parts.push('이미지');
	if (own) parts.push(`${m.hosts!.map(name).join('·')} 전용`);
	if (own && up !== null) parts.push(up ? '올라감' : '내려감(첫 요청 십여 초)');
	return parts.join(' · ');
}

// [WHY 2026-12-19] 사용자 «나노 기본 생각을 low 로» — 실측 나노는 low 가 high 와 점수가 같거나 높고 2.5~3배 빠르다(docs/wiki/TRIED.md) ·
//   Qwen 은 high 가 기본(12-15 결정). 생각 수준은 Chat · Code 가 같이 쓰는 값 하나라, 모델을 바꿀 때 그 값이 앞 모델의 기본값 그대로면
//   새 모델의 기본값으로 따라 바꾸고, 사람이 고른 다른 값은 그대로 둔다.
export const NANO_MODEL = 'mistral-5-nano';
export const QWEN_MODEL = 'qwen4-35b-a3b';
export function defaultThink(model: string): string {
	return model === NANO_MODEL ? 'low' : 'high';
}
export function thinkForModel(think: string, prevModel: string, nextModel: string): string {
	return think === defaultThink(prevModel) ? defaultThink(nextModel) : think;
}
// [WHY 2026-12-19] 사용자 «나노를 디폴트 모델로 만들어줘» — 고른 모델이 없거나 목록에 없으면 나노(목록에 있을 때) · 없으면 첫 모델.
// [WHY 2026-12-20] 사용자 «코드에는 Qwen 처럼 코딩용으로 학습된 버전을 … 코드는 Qwen을 기본모델로» — 저장소 과제 10개에서 Qwen4 가
//   나노와 같거나 조금 낫고(91/104 대 87/104) 3~4배 빨리 끝냈다(TRIED). 기본은 화면마다: Chat = 나노 · Code = Qwen4(prefer).
export function defaultModel(models: readonly { name: string }[], prefer: string = NANO_MODEL): string {
	return models.some((m) => m.name === prefer) ? prefer : (models[0]?.name ?? '');
}
/** 목록을 받은 뒤 고른 모델이 쓸 수 있는지 보고, 아니면 기본 모델로 — 생각 수준도 앞 모델의 기본값 그대로면 따라 바꾸고,
 *  작업 호스트가 그 모델이 안 도는 곳이면 자동으로. */
export function settleModel(
	cur: { model: string; think: string; llmHost: string },
	models: LlmModelInfo[],
	prefer: string = NANO_MODEL
): { model: string; think: string; llmHost: string } {
	if (cur.model && models.some((m) => m.name === cur.model)) return { model: cur.model, think: cur.think, llmHost: cur.llmHost };
	const next = defaultModel(models, prefer);
	return { model: next, think: thinkForModel(cur.think, cur.model || prefer, next), llmHost: hostForModel(cur.llmHost, next, models) };
}
