// [WHY 2026-12-13] 이전 기록 — 화면은 끝의 창만 받고(stream?tail=) 위로 올리면 여기서 before 번째 앞의 limit 건을 이어 받는다.
//   봉인 조각(zstd)은 서버가 풀어서 준다(#lib/server/agent-log). 보관된 실행도 같다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { readOlder } from '#lib/server/local-agent.ts';

export const GET: RequestHandler = ({ params, url }) => {
	const before = Math.max(0, Number(url.searchParams.get('before') ?? 0) || 0);
	const limit = Math.max(1, Math.min(5000, Number(url.searchParams.get('limit') ?? 1500) || 1500));
	try {
		return json(readOlder(params.id, before, limit), { headers: { 'cache-control': 'no-store' } });
	} catch (e) {
		return json({ error: (e as Error).message }, { status: 404 });
	}
};
