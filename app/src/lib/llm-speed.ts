// [WHY 2026-12-10] 사용자 «헤더에 현재 속도가 나오게 해줘 — 지금 속도가 어떤지 알기 어렵다». Basalt /metrics 를 화면용 몇 칸으로 줄인다
//   (순수 함수 · vitest llm-speed.test.ts). live = 지금 이 순간(호스트 전체 · 다른 세션 몫 포함), recent = 끝난 최근 요청들의 생성 속도
//   (출력 토큰 가중 평균 — 짧은 요청이 평균을 흔들지 않게).
export type LlmSpeed = {
	state: 'generating' | 'prefill' | 'idle' | 'unknown';
	tokS: number | null; // 지금 생성 속도(t/s) — generating 일 때
	prefillTokS: number | null; // 지금 읽기(프롬프트 처리) 속도 — prefill 일 때
	phase: string | null; // Basalt 가 붙인 단계 설명(예: «writing a tool call: Edit»)
	recentTokS: number | null; // 최근 요청들의 생성 속도(출력 토큰 가중 평균)
	recentN: number; // 평균에 쓴 요청 수
	active: number; // 지금 도는 요청 수(슬롯)
};

type Req = { output_tokens?: number; decode_tok_s?: number };
type Metrics = {
	live?: { state?: string; tok_s?: number; phase?: string; prefill_tok_s_mean?: number; slots?: { active?: number } };
	requests?: Req[];
};

export function summarizeMetrics(m: Metrics, recentMax = 5): LlmSpeed {
	const live = m.live ?? {};
	const st = String(live.state ?? '');
	const state: LlmSpeed['state'] = st === 'generating' ? 'generating' : /prefill|prompt|read/.test(st) ? 'prefill' : st === 'idle' ? 'idle' : st ? 'unknown' : 'idle';
	const reqs = (m.requests ?? []).filter((r) => (r.output_tokens ?? 0) > 0 && (r.decode_tok_s ?? 0) > 0).slice(0, recentMax);
	const w = reqs.reduce((a, r) => a + (r.output_tokens ?? 0), 0);
	const recent = w > 0 ? reqs.reduce((a, r) => a + (r.decode_tok_s ?? 0) * (r.output_tokens ?? 0), 0) / w : null;
	const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
	return {
		state,
		tokS: state === 'generating' ? num(live.tok_s) : null,
		prefillTokS: state === 'prefill' ? num(live.prefill_tok_s_mean) : null,
		phase: typeof live.phase === 'string' && live.phase ? live.phase : null,
		recentTokS: recent,
		recentN: reqs.length,
		active: typeof live.slots?.active === 'number' ? live.slots.active : 0
	};
}

/** 헤더 한 줄 — «⚡ 128 t/s · 생성 중» / «📥 읽는 중 2.4k t/s» / «쉼 · 최근 118 t/s». */
export function speedText(s: LlmSpeed | null): string {
	if (!s) return '속도 —';
	const r = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`);
	if (s.state === 'generating' && s.tokS) return `⚡ ${r(s.tokS)} t/s`;
	if (s.state === 'prefill' && s.prefillTokS) return `📥 읽는 중 ${r(s.prefillTokS)} t/s`;
	if (s.recentTokS) return `최근 ${r(s.recentTokS)} t/s`;
	return '속도 —';
}
