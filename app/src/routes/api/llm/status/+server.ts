// [WHY 2026-12-06] gpu1 LLM 상태 — 런타임 · 모델 · 지금 메모리에 올라갔는지 · 이미지 입력 가능 여부.
//   터널이 없으면 여기서 연다(첫 화면이 곧 연결 시도). 못 닿으면 503 + 이유(빈 목록으로 넘기지 않는다).
//   런타임 = Basalt(`#lib/server/llm-backend`): `/health` = 올라감·올리는 중·이미지, `/v1/models` = 모델 목록·컨텍스트.
// [WHY 2026-12-09] LLM 이 여러 호스트(gpu1 · gpu2 …)다 — `hosts` 에 호스트마다 올라감·부하를 싣고, 위쪽 칸(loaded·loading)은 «어느 한 곳이라도».
//   이 확인은 아무 호스트도 올리지 않는다(`/health` · `/v1/status` 만) — 모델 목록은 닿는 첫 호스트에서 읽는다(호스트들은 같은 팩).
// [WHY 2026-12-10] 맥 예비(hosts/mac-llm)도 실린다 — `macUp` = /health 2초 확인(띄우지 않는다). 호스트 셀렉트 «올라감»/«내려감» 라벨이 쓴다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable, NANO_CTX, NANO_MODEL, forgetReachable, llmBaseOf, llmStatuses, macUp, nanoEnabled, nanoHosts, nanoUp, svcFetch } from '#lib/server/llm-backend.ts';
// [WHY 2026-12-18] 사용자 «Qwen4 말고 미스트랄5 나노 선택» — 나노(gpu2 의 따로 띄우는 서비스)는 Qwen 호스트 목록에 없다 ⇒ 머신 설정에 있으면 목록 끝에 붙인다.
//   hosts = 그 모델이 도는 호스트(화면이 다른 호스트 선택지를 막는다) · nanoUp = 지금 떠 있나(띄우지 않는다 — 꺼져 있으면 첫 요청이 몇 분 걸린다).

type BasaltModel = { id: string; meta?: { n_ctx?: number }; architecture?: { input_modalities?: string[] }; status?: { value?: string } };

export const GET: RequestHandler = async () => {
	try {
		const hosts = await llmStatuses();
		const first = hosts.find((h) => h.reachable);
		if (!first) throw new LlmUnavailable(`LLM 호스트에 닿지 못했다 — ${hosts.map((h) => `${h.host}: ${h.error ?? '?'}`).join(' · ')}`);
		const base = await llmBaseOf(first.key);
		const [[health, models], mac, nano] = await Promise.all([
			Promise.all(
				['/health', '/v1/models'].map((p) =>
					svcFetch(base + p, { signal: AbortSignal.timeout(10_000) }).then((r) => {
						if (!r.ok) throw new Error(`${p} → ${r.status}`);
						return r.json();
					})
				)
			),
			macUp(),
			nanoEnabled() ? nanoUp() : Promise.resolve(null)
		]);
		return json({
			runtime: String(health.service ?? 'basalt'),
			loaded: hosts.some((h) => h.loaded),
			loading: hosts.some((h) => h.loading),
			hosts: hosts.map(({ host, reachable, loaded, loading, running, queued }) => ({ host, reachable, loaded, loading, running, queued })),
			macUp: mac,
			nanoUp: nano,
			images: health.images === true,
			models: [
				...((models.data ?? []) as BasaltModel[]).map((m) => ({
					name: m.id,
					ctx: m.meta?.n_ctx ?? null,
					vision: m.architecture?.input_modalities?.includes('image') ?? false
				})),
				...(nano === null ? [] : [{ name: NANO_MODEL, ctx: NANO_CTX, vision: true, hosts: nanoHosts() }])
			]
		});
	} catch (e) {
		forgetReachable();
		const status = e instanceof LlmUnavailable ? 503 : 502;
		return json({ error: String((e as Error).message ?? e) }, { status });
	}
};
