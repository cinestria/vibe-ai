// [WHY 2026-12-09] 이미지 생성·편집 — gpu1 Qwen-Image-2.1-Turbo 로 넘기고, 받은 PNG 를 맥에 저장한 뒤 메타를 돌려준다
//   (호출·저장 = `#lib/server/image-backend` 의 generateImage — gpu1 LLM 의 그림 도구와 같은 길).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable } from '#lib/server/llm-backend.ts';
import { ImageError, generateImage } from '#lib/server/image-backend.ts';
import { DEFAULT_IMAGE_MODEL, isImageModel } from '#lib/image-models.ts';

export const POST: RequestHandler = async ({ request, url }) => {
	// 🔒 다른 사이트가 로컬 스튜디오를 통해 GPU 를 쓰지 못하게 같은 출처만 받는다
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
	const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
	if (!prompt) return json({ error: '프롬프트가 비었다' }, { status: 400 });
	const width = Number(b.width) || 1024;
	const height = Number(b.height) || 1024;
	const seed = b.seed === null || b.seed === undefined || b.seed === '' ? null : Number(b.seed);
	const model = b.model ?? DEFAULT_IMAGE_MODEL;
	if (!isImageModel(model)) return json({ error: `모르는 모델: ${String(model)}` }, { status: 400 });
	const images = Array.isArray(b.images) ? b.images.filter((x): x is string => typeof x === 'string') : [];
	const promptUser = typeof b.promptUser === 'string' && b.promptUser.trim() ? b.promptUser.trim().slice(0, 4000) : undefined;
	try {
		return json(await generateImage({ prompt, width, height, seed, images, source: 'image', model, promptUser }));
	} catch (e) {
		if (e instanceof ImageError) return json({ error: e.message }, { status: e.status });
		const msg = e instanceof LlmUnavailable ? e.message : `생성 요청 실패: ${(e as Error).message}`;
		return json({ error: msg }, { status: 503 });
	}
};
