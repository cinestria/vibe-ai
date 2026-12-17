// [WHY 2026-12-09] gpu1 그림 서버 상태 — 어느 모델이 올라갔나(active)·올리는 중·생성 중. 터널이 없으면 여기서 연다(첫 화면 = 연결 시도).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable, imageBase, svcFetch } from '#lib/server/llm-backend.ts';
import { hostLabel } from '#lib/server/machine.ts';

export const GET: RequestHandler = async () => {
	try {
		const base = await imageBase();
		const r = await svcFetch(base + '/health', { signal: AbortSignal.timeout(10_000) });
		if (!r.ok) throw new Error(`/health → ${r.status}`);
		return json(await r.json());
	} catch (e) {
		const msg = e instanceof LlmUnavailable ? e.message : `${hostLabel('gpu1')} 그림 서버 상태를 못 읽었다: ${(e as Error).message}`;
		return json({ error: msg }, { status: 503 });
	}
};
