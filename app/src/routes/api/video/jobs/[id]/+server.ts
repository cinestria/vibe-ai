// [WHY 2026-12-18] 영상 잡 묻기 — 화면이 넣을 때의 설정을 같이 보내고, 끝났으면 이 요청이 mp4 를 저장해 메타를 돌려준다(`#lib/server/video-backend` pollVideo).
//   DELETE = 기다리는 잡 빼기 · 그리는 잡 멈추기 · 실패한 잡 치우기.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable } from '#lib/server/llm-backend.ts';
import { VideoError, dropVideoJob, pollVideo } from '#lib/server/video-backend.ts';
import { parseVideoParams } from '#lib/video-options.ts';

const fail = (e: unknown) => {
	if (e instanceof VideoError) return json({ error: e.message }, { status: e.status });
	return json({ error: e instanceof LlmUnavailable ? e.message : (e as Error).message }, { status: 503 });
};

export const POST: RequestHandler = async ({ params, request, url }) => {
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
	const p = parseVideoParams(b);
	if (typeof p === 'string') return json({ error: p }, { status: 400 });
	try {
		return json(await pollVideo(params.id, p, b.first_frame === true));
	} catch (e) {
		return fail(e);
	}
};

export const DELETE: RequestHandler = async ({ params, request, url }) => {
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	try {
		return json(await dropVideoJob(params.id));
	} catch (e) {
		return fail(e);
	}
};
