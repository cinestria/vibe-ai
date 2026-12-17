// [WHY 2026-12-09] 이미지 번역 결과(화면 캔버스가 만든 무손실 WebP · 못 만드는 브라우저는 PNG)를 그림 기록에 넣는다 — source='translate', /image/<이름> 으로 열린다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { imageDims, saveImage } from '#lib/server/image-backend.ts';
import { sniffImage } from '#lib/server/image-format.ts';

export const POST: RequestHandler = async ({ request, url }) => {
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	// [WHY 2026-12-09] 본문 = FormData(image 파일 · prompt · gen_ms) — base64 JSON 은 +33% 라 웹(Vercel 4.5MB 상한)에서 걸렸다.
	const fd = await request.formData().catch(() => null);
	const file = fd?.get('image');
	if (!(file instanceof File) || file.size > 40_000_000) return json({ error: '그림 파일이 없다' }, { status: 400 });
	const buf = Buffer.from(await file.arrayBuffer());
	const mime = sniffImage(buf);
	if (mime !== 'image/png' && mime !== 'image/webp') return json({ error: 'PNG·WebP 가 아니다' }, { status: 400 });
	const d = imageDims(buf);
	if (!d) return json({ error: 'PNG 머리를 못 읽었다' }, { status: 400 });
	const b = { prompt: fd!.get('prompt'), gen_ms: fd!.get('gen_ms') };
	const meta = await saveImage(buf, {
		prompt: typeof b.prompt === 'string' ? b.prompt.slice(0, 4000) : '이미지 번역',
		seed: Math.floor(Math.random() * 2 ** 31), // 이름(시각-시드)이 같은 초 두 번 저장에 겹치지 않게 — 번역 그림의 시드는 뜻이 없다
		width: d.w,
		height: d.h,
		gen_ms: Number(b.gen_ms) || 0,
		load_ms: 0,
		refs: 1,
		source: 'translate'
	});
	return json(meta);
};
