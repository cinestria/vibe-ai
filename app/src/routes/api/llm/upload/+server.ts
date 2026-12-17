// [WHY 2026-12-09] gpu1 LLM 첨부 그림 올리기 — 본문 = 그림 바이트(WebP·JPEG·PNG), 응답 = { ref: 'upload:<name>' }.
//   대화에는 이 ref 만 싣는다(`#lib/server/llm-uploads` — 웹 요청 상한 4.5MB 때문).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { saveUpload } from '#lib/server/llm-uploads.ts';
import { sniffImage } from '#lib/server/image-format.ts';

export const POST: RequestHandler = async ({ request, url }) => {
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	const type = (request.headers.get('content-type') ?? '').split(';')[0].trim();
	const buf = Buffer.from(await request.arrayBuffer());
	if (!buf.length || buf.length > 4_000_000) return json({ error: '첨부 크기가 0 이거나 4MB 를 넘는다' }, { status: 400 });
	if (sniffImage(buf) !== type) return json({ error: '그림 머리가 content-type 과 다르다' }, { status: 400 });
	try {
		return json({ ref: await saveUpload(buf, type) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 503 });
	}
};
