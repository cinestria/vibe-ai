// [WHY 2026-12-09] 저장된 그림을 내준다. 이름은 `<시각>-<시드>.<png|webp>` 꼴만 받는다(경로 조작 차단).
import type { RequestHandler } from './$types';
import { json } from '@sveltejs/kit';
import { deleteImage, imageMime, openImage } from '#lib/server/image-backend.ts';

// [WHY 2026-12-09] 스트림으로 내준다 — Vercel 응답 4.5MB 상한은 스트림 응답에 걸리지 않는다(큰 번역 결과 PNG).
export const GET: RequestHandler = async ({ params }) => {
	const f = await openImage(params.name);
	if (!f) return new Response('없다', { status: 404 });
	const headers: Record<string, string> = { 'content-type': imageMime(params.name), 'cache-control': 'private, max-age=31536000, immutable' };
	if (f.size) headers['content-length'] = String(f.size);
	return new Response(f.body, { headers });
};

// [WHY 2026-12-09] 사용자 «이미지 생성 탭에서 이미지 삭제» — PNG 와 옆 .json 을 지운다(되돌릴 수 없다 · 화면이 확인을 받는다).
//   gpu1 LLM 대화가 가리키던 그림이면 그 대화엔 «삭제된 그림»으로 보이고, 그 번호로 편집하라면 도구가 «파일 없음»을 돌려준다.
export const DELETE: RequestHandler = async ({ params, request, url }) => {
	// 🔒 다른 사이트가 로컬 스튜디오를 통해 파일을 지우지 못하게 같은 출처만 받는다
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	return (await deleteImage(params.name)) ? json({ ok: true }) : json({ error: '그 그림이 없다' }, { status: 404 });
};
