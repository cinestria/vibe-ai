// [WHY 2026-12-18] 저장된 영상을 내준다 — 이름은 `<시각>-<시드>.mp4` 꼴만(경로 조작 차단). <video> 가 넘겨 보기(seek)를 하려면
//   Range 요청에 206 으로 답해야 한다(Safari 는 Range 없이는 재생도 안 한다) ⇒ 몇 MB 라 통째로 읽고 잘라 준다.
import type { RequestHandler } from './$types';
import { json } from '@sveltejs/kit';
import { deleteVideo, readVideo } from '#lib/server/video-backend.ts';

export const GET: RequestHandler = async ({ params, request }) => {
	const buf = await readVideo(params.name);
	if (!buf) return new Response('없다', { status: 404 });
	const base = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000, immutable' };
	const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
	if (m && (m[1] || m[2])) {
		const size = buf.length;
		let start = m[1] ? Number(m[1]) : size - Number(m[2]);
		let end = m[1] && m[2] ? Number(m[2]) : size - 1;
		start = Math.max(0, start);
		end = Math.min(end, size - 1);
		if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
		return new Response(new Uint8Array(buf.subarray(start, end + 1)), {
			status: 206,
			headers: { ...base, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) }
		});
	}
	return new Response(new Uint8Array(buf), { headers: { ...base, 'content-length': String(buf.length) } });
};

// 지우기 = mp4 + 옆 .json(되돌릴 수 없다 · 화면이 확인을 받는다)
export const DELETE: RequestHandler = async ({ params, request, url }) => {
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	return (await deleteVideo(params.name)) ? json({ ok: true }) : json({ error: '그 영상이 없다' }, { status: 404 });
};
