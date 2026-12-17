// [WHY 2026-12-09] 이미지 화면 «프롬프트 다듬기» — gpu1 Qwen4 가 그림 모델용 자세한 프롬프트로 다시 쓴다(`#lib/server/image-enhance`).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable } from '#lib/server/llm-backend.ts';
import { enhancePrompt } from '#lib/server/image-enhance.ts';
import { DEFAULT_IMAGE_MODEL, isImageModel } from '#lib/image-models.ts';

export const POST: RequestHandler = async ({ request, url }) => {
	// 🔒 같은 출처만(generate 와 같은 이유)
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
	const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
	if (!prompt) return json({ error: '프롬프트가 비었다' }, { status: 400 });
	const model = b.model ?? DEFAULT_IMAGE_MODEL;
	if (!isImageModel(model)) return json({ error: `모르는 모델: ${String(model)}` }, { status: 400 });
	const width = Number(b.width) || 1024;
	const height = Number(b.height) || 1024;
	const images = Array.isArray(b.images) ? b.images.filter((x): x is string => typeof x === 'string' && x.startsWith('data:image/')) : [];
	try {
		return json(await enhancePrompt({ prompt, model, width, height, images }, request.signal));
	} catch (e) {
		const msg = e instanceof LlmUnavailable ? `Qwen4 에 닿지 못했다: ${e.message}` : `다듬기 실패: ${(e as Error).message}`;
		return json({ error: msg }, { status: 503 });
	}
};
