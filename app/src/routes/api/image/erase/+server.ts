// [WHY 2026-12-09] 이미지 번역의 «AI 지우기» — Qwen-Image 로 글자만 지운 판(저장 안 함). 배경이 복잡해 색 채우기가 티 날 때 쓴다.
//   응답 = 그림 바이트(무손실 WebP · 스트림) + 머리글 x-gen-ms · x-load-ms. 화면은 이 판을 원본 크기로 늘려 «글 상자 안에서만» 쓴다 — 그림 모델이 상자 밖을 조금 바꿔도 결과엔 안 들어간다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable } from '#lib/server/llm-backend.ts';
import { ImageError } from '#lib/server/image-backend.ts';
import { eraseText } from '#lib/server/image-translate.ts';

export const POST: RequestHandler = async ({ request, url }) => {
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
	const image = typeof b.image === 'string' ? b.image : '';
	if (!/^data:image\/(png|jpeg|webp);base64,/.test(image) || image.length > 12_000_000) return json({ error: '그림(data URL)이 잘못됐다' }, { status: 400 });
	try {
		const r = await eraseText(image, request.signal);
		// [WHY 2026-12-09] Vercel Hobby 응답 상한 4.5MB — 1.6MP 그림을 base64 JSON 으로 싸면(+33%) 걸릴 수 있다 ⇒ 원 바이트를 스트림으로
		//   (스트림 응답은 크기 상한 예외). 걸린 시간·크기는 머리글로.
		const bytes = Buffer.from(r.image, 'base64');
		return new Response(new Blob([new Uint8Array(bytes)]).stream(), {
			headers: { 'content-type': r.mime, 'x-gen-ms': String(r.gen_ms), 'x-load-ms': String(r.load_ms ?? 0), 'x-width': String(r.width), 'x-height': String(r.height) }
		});
	} catch (e) {
		if (e instanceof ImageError) return json({ error: e.message }, { status: e.status });
		return json({ error: String((e as Error).message ?? e) }, { status: e instanceof LlmUnavailable ? 503 : 502 });
	}
};
