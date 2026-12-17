// [WHY 2026-12-09] 이미지 번역 1단계 — Qwen4(비전)가 글 덩어리마다 상자 · 원문 · 번역을 준다(`#lib/server/image-translate`).
//   덮어쓰기는 화면(캔버스)이 한다 — 글자를 그림 모델이 그리면 긴 글·만화에서 위치가 어긋나고 글자가 뭉개진다(실측).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable } from '#lib/server/llm-backend.ts';
import { TARGETS, detectAndTranslate } from '#lib/server/image-translate.ts';

// 머리만 본다 — 수 MB 문자열 전체에 정규식을 걸면 V8 이 죽는다(save 에서 실측)
const IMG_RE = /^data:image\/(png|jpeg|webp);base64,/;

export const POST: RequestHandler = async ({ request, url }) => {
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
	const image = typeof b.image === 'string' ? b.image : '';
	if (!IMG_RE.test(image) || image.length > 12_000_000) return json({ error: '그림(data URL)이 잘못됐다' }, { status: 400 });
	const target = typeof b.target === 'string' && TARGETS.includes(b.target) ? b.target : 'ko';
	const hint = typeof b.hint === 'string' ? b.hint.slice(0, 500) : '';
	const think = b.think === 'low' ? 'low' : 'none';
	try {
		return json(await detectAndTranslate(image, target, hint, think, request.signal));
	} catch (e) {
		const m = String((e as Error).message ?? e);
		return json({ error: m }, { status: e instanceof LlmUnavailable ? 503 : 502 });
	}
};
