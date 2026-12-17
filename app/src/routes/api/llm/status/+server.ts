// [WHY 2026-12-06] gpu1 LLM 상태 — 런타임 · 모델 · 지금 메모리에 올라갔는지 · 이미지 입력 가능 여부.
//   터널이 없으면 여기서 연다(첫 화면이 곧 연결 시도). 못 닿으면 503 + 이유(빈 목록으로 넘기지 않는다).
//   런타임 = Basalt(`#lib/server/llm-backend`): `/health` = 올라감·올리는 중·이미지, `/v1/models` = 모델 목록·컨텍스트.
// [WHY 2026-12-09] LLM 이 여러 호스트(gpu1 · gpu2 …)다 — `hosts` 에 호스트마다 올라감·부하를 싣고, 위쪽 칸(loaded·loading)은 «어느 한 곳이라도».
//   이 확인은 아무 호스트도 올리지 않는다(`/health` · `/v1/status` 만) — 모델 목록은 닿는 첫 호스트에서 읽는다(호스트들은 같은 팩).
// [WHY 2026-12-10] 맥 예비(hosts/mac-llm)도 실린다 — `macUp` = /health 2초 확인(띄우지 않는다). 호스트 셀렉트 «올라감»/«내려감» 라벨이 쓴다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable, forgetReachable, llmBaseOf, llmStatuses, macUp, svcFetch } from '#lib/server/llm-backend.ts';

type BasaltModel = { id: string; meta?: { n_ctx?: number }; architecture?: { input_modalities?: string[] }; status?: { value?: string } };

export const GET: RequestHandler = async () => {
	try {
		const hosts = await llmStatuses();
		const first = hosts.find((h) => h.reachable);
		if (!first) throw new LlmUnavailable(`LLM 호스트에 닿지 못했다 — ${hosts.map((h) => `${h.host}: ${h.error ?? '?'}`).join(' · ')}`);
		const base = await llmBaseOf(first.key);
		const [[health, models], mac] = await Promise.all([
			Promise.all(
				['/health', '/v1/models'].map((p) =>
					svcFetch(base + p, { signal: AbortSignal.timeout(10_000) }).then((r) => {
						if (!r.ok) throw new Error(`${p} → ${r.status}`);
						return r.json();
					})
				)
			),
			macUp()
		]);
		return json({
			runtime: String(health.service ?? 'basalt'),
			loaded: hosts.some((h) => h.loaded),
			loading: hosts.some((h) => h.loading),
			hosts: hosts.map(({ host, reachable, loaded, loading, running, queued }) => ({ host, reachable, loaded, loading, running, queued })),
			macUp: mac,
			images: health.images === true,
			models: ((models.data ?? []) as BasaltModel[]).map((m) => ({
				name: m.id,
				ctx: m.meta?.n_ctx ?? null,
				vision: m.architecture?.input_modalities?.includes('image') ?? false
			}))
		});
	} catch (e) {
		forgetReachable();
		const status = e instanceof LlmUnavailable ? 503 : 502;
		return json({ error: String((e as Error).message ?? e) }, { status });
	}
};
