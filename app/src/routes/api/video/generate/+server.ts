// [WHY 2026-12-18] 사용자 «Video 탭에서 영상 생성» — gpu1 그림 서버의 /video/generate 로 잡을 넣고 id 를 바로 돌려준다(`#lib/server/video-backend`).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable } from '#lib/server/llm-backend.ts';
import { VideoError, startVideo } from '#lib/server/video-backend.ts';
import { parseVideoParams } from '#lib/video-options.ts';

const FIRST_MAX = 4_200_000; // 첫 프레임 그림(data URL) 상한 — 그림 탭 참조와 같은 전송 상한

export const POST: RequestHandler = async ({ request, url }) => {
	// 🔒 다른 사이트가 로컬 스튜디오를 통해 GPU 를 쓰지 못하게 같은 출처만 받는다
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
	const p = parseVideoParams(b);
	if (typeof p === 'string') return json({ error: p }, { status: 400 });
	const first = typeof b.first_frame === 'string' && b.first_frame ? b.first_frame : null;
	if (first && first.length > FIRST_MAX) return json({ error: '첫 프레임 그림이 전송 상한(4.2MB)을 넘는다 — 줄여서' }, { status: 413 });
	try {
		return json(await startVideo(p, first));
	} catch (e) {
		if (e instanceof VideoError) return json({ error: e.message }, { status: e.status });
		const msg = e instanceof LlmUnavailable ? e.message : `영상 요청 실패: ${(e as Error).message}`;
		return json({ error: msg }, { status: 503 });
	}
};
