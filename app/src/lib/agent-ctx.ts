// [WHY 2026-12-10] 사용자 «각 작업마다 컨텍스트가 얼마나 찼는지 Claude 앱처럼 보여 줘» — usage event 의 ctx(입력+캐시 읽기+캐시 생성)
//   를 한도로 나눈 % 와 색 판정. 한도 출처 = 헤더 모델 셀렉트 라벨(«128K 컨텍스트»)이 읽는 Basalt 모델 목록(/api/llm/status 의 models[].ctx),
//   못 찾으면 131072. 계산·판정은 순수 함수(vitest agent-ctx.test.ts) — 헤더 게이지와 사이드바 목록이 같이 쓴다.
export const DEFAULT_CTX_LIMIT = 131072;
/** 맥 예비 문맥 한도 — hosts/mac-llm(oMLX) 쪽 압축 창 65536(짝 = bin/qwen-local 의 CTX_WIN). */
export const MAC_CTX_LIMIT = 65536;

/** 이 실행의 모델 한도 — 모델 목록에서 이름을 찾고, 없으면 저장된 모델, 그것도 못 찾으면 128K 기본값.
 *  [WHY 2026-12-10] `host` = 이 실행이 실제로 쓴 머신(서버 log «🖥 LLM 호스트») — 'mac' 이면 모델 이름과 무관하게 64K
 *  (맥 예비의 init 사건은 Basalt 와 같은 모델 이름을 쓰는데 한도가 다르다). */
export function resolveCtxLimit(
	models: readonly { name: string; ctx: number | null }[],
	names: (string | null | undefined)[],
	host?: string | null
): number {
	if (host === 'mac') return MAC_CTX_LIMIT;
	for (const name of names) {
		if (!name) continue;
		const m = models.find((x) => x.name === name);
		if (m?.ctx) return m.ctx;
	}
	return DEFAULT_CTX_LIMIT;
}

/** 쓴 % — 값이 없거나(usage 아직) 한도가 아니면 null(«—»). 한도를 넘으면 100 넘는 raw 값 그대로(게이지는 화면에서 자른다). */
export function ctxPct(ctx: number | null | undefined, limit: number): number | null {
	if (ctx == null || !Number.isFinite(ctx) || ctx < 0) return null;
	if (!Number.isFinite(limit) || limit <= 0) return null;
	return (ctx / limit) * 100;
}

/** 색 판정 — 80% 넘으면 주황(warn) · 95% 넘으면 빨강(bad) · 그 외 평상(ok). */
export function ctxTone(pct: number | null): 'ok' | 'warn' | 'bad' {
	if (pct == null) return 'ok';
	if (pct >= 95) return 'bad';
	if (pct >= 80) return 'warn';
	return 'ok';
}

/** 토큰 수를 «54k» 로 — 헤더의 «컨텍스트 42% · 54k/128k» 와 사이드바에서 쓴다. */
export function fmtK(n: number): string {
	return `${Math.round(n / 1024)}k`;
}
