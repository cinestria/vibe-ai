// [WHY 2026-12-10] 사용자 «헤더에 현재 속도» — 이 실행이 도는 호스트(gpu1·gpu2)의 Basalt /metrics 를 요약해 돌려준다.
//   맥 중계(hosts/mac-relay · WireGuard 우선, 0.005초) 포트를 먼저, 안 되면 cloudflared 터널 포트. 1초 캐시(헤더가 2초마다 부른다).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { summarizeMetrics, type LlmSpeed } from '#lib/llm-speed.ts';
import { gateBase, gateHeaders } from '#lib/server/gate.ts';

const PORTS: Record<string, number[]> = { gpu1: [18441, 18091], gpu2: [18442, 18095] };
const cache = new Map<string, { at: number; v: LlmSpeed | null }>();

async function fetchSpeed(host: string): Promise<LlmSpeed | null> {
	// [WHY 2026-12-12] 관문(gpu1 gate/vibe-gate.mjs)이 있으면 그 길이 먼저 — 웹 앱이 연 터널이 없어도 된다.
	const g = await gateBase();
	if (g) {
		try {
			const r = await fetch(`${g}/${host}/metrics`, { headers: gateHeaders(), signal: AbortSignal.timeout(1500) });
			if (r.ok) return summarizeMetrics(await r.json());
		} catch {
			/* 아래 포트 */
		}
	}
	for (const p of PORTS[host] ?? []) {
		try {
			const r = await fetch(`http://127.0.0.1:${p}/metrics`, { signal: AbortSignal.timeout(1500) });
			if (r.ok) return summarizeMetrics(await r.json());
		} catch {
			/* 다음 포트 */
		}
	}
	return null;
}

export const GET: RequestHandler = async ({ url }) => {
	const host = url.searchParams.get('host') ?? '';
	if (!PORTS[host]) return json({ error: 'host = gpu1 | gpu2' }, { status: 400 });
	const c = cache.get(host);
	if (c && Date.now() - c.at < 1000) return json({ speed: c.v });
	const v = await fetchSpeed(host);
	cache.set(host, { at: Date.now(), v });
	return json({ speed: v });
};
