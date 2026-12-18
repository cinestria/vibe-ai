// [WHY 2026-12-18] gpu1 ComfyUI 의 LoRA 목록(~/ComfyUI/models/loras/*.safetensors · turbo 는 따로) — Video 탭의 고르기 칸.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable } from '#lib/server/llm-backend.ts';
import { VideoError, videoLoras } from '#lib/server/video-backend.ts';

export const GET: RequestHandler = async () => {
	try {
		return json(await videoLoras());
	} catch (e) {
		const status = e instanceof VideoError ? e.status : 503;
		return json({ error: e instanceof LlmUnavailable || e instanceof VideoError ? e.message : `LoRA 목록을 못 읽었다: ${(e as Error).message}` }, { status });
	}
};
