// [WHY 2026-12-09] 첨부 그림 내주기(대화 화면 썸네일) — 스트림(웹 응답 4.5MB 상한 예외). 이름 검사 = blob-store.
import type { RequestHandler } from './$types';
import { openBlob } from '#lib/server/blob-store.ts';
import { uploadMime } from '#lib/server/llm-uploads.ts';

export const GET: RequestHandler = async ({ params }) => {
	const mime = /^[\w-]+\.\w+$/.test(params.name) ? uploadMime(params.name) : null;
	if (!mime) return new Response('없다', { status: 404 });
	const f = await openBlob('uploads', params.name);
	if (!f) return new Response('없다', { status: 404 });
	const headers: Record<string, string> = {
		'content-type': mime,
		'cache-control': 'private, max-age=31536000, immutable'
	};
	if (f.size) headers['content-length'] = String(f.size);
	return new Response(f.body, { headers });
};
