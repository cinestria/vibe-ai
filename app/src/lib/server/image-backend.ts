import { imageBase, svcFetch } from './llm-backend';
import { hostLabel } from './machine';
import { deleteBlob, getBlob, listBlobs, mapLimit, openBlob, putBlob } from './blob-store';
import { EXT, sniffImage, type ImageMime } from './image-format';
import { DEFAULT_IMAGE_MODEL, type ImageModel } from '#lib/image-models.ts';

/**
 * gpu1 Qwen-Image 결과 보관 — 만든 그림을 저장소(`blob-store`: R2, 없으면 맥 디스크 `$VIBE_AI_DATA/images/`)에 남긴다.
 * [WHY 2026-12-09] 생성 한 장에 수십 초가 든다 — 화면 상태로만 두면 새로고침 한 번에 사라진다.
 *   옆에 같은 이름의 .json(프롬프트 · 시드 · 크기 · 걸린 시간)을 둔다 — 같은 그림을 다시 뽑으려면 시드와 프롬프트가 필요하다.
 * [WHY 2026-12-09] 사용자 «웹에 올리고 싶다» → 저장을 R2 로(blob-store.ts). 디스크 경로를 직접 쥐던 함수는 전부 비동기 바이트 읽기로 바꿨다.
 * [WHY 2026-12-09] 사용자 «원본도 webp 가 낫잖아 · 무손실 지원» → 새 그림 = 무손실 WebP(`.webp`, 픽셀은 PNG 와 같고 더 작다).
 *   옛 `.png` 는 그대로 둔다(대화 기록이 그 이름을 가리킨다). 이름 = `<시각>-<시드>.<png|webp>` · 형식은 확장자가 아니라 바이트 머리로 정한다.
 */

// source = 어디서 만들었나: 'image' = 이미지 생성 화면 · 'chat' = gpu1 LLM 의 그림 도구 · 'translate' = 이미지 번역(없으면 옛 기록 = 이미지 화면).
export type ImageMeta = { name: string; prompt: string; seed: number; width: number; height: number; gen_ms: number; load_ms: number; refs: number; at: string; source?: 'image' | 'chat' | 'translate'; model?: ImageModel; promptUser?: string; lora?: string; lora_strength?: number };
// lora · lora_strength = h3c 로 그릴 때 얹은 LoRA(없으면 안 얹음).
// model = 그린 모델(`#lib/image-models`) — 없으면 옛 기록 = qwen.

export const IMAGE_NAME_RE = /^[\w-]+\.(png|webp)$/;
const NAME_RE = IMAGE_NAME_RE;
const metaName = (name: string) => name.replace(/\.(png|webp)$/, '.json');
/** 확장자 → content-type. */
export const imageMime = (name: string): ImageMime => (name.endsWith('.webp') ? 'image/webp' : 'image/png');

export async function saveImage(bytes: Buffer, meta: Omit<ImageMeta, 'name' | 'at'>): Promise<ImageMeta> {
	const mime = sniffImage(bytes);
	if (mime !== 'image/png' && mime !== 'image/webp') throw new ImageError(`저장할 그림이 PNG·WebP 가 아니다(${mime ?? '모름'})`, 400);
	const at = new Date().toISOString();
	const name = `${at.replace(/[-:]/g, '').replace(/\..*/, '')}-${meta.seed}.${EXT[mime]}`;
	const full: ImageMeta = { ...meta, name, at };
	// 그림 먼저 — 목록은 .json 으로 만든다(.json 만 있고 그림이 없는 항목이 목록에 뜨지 않게).
	await putBlob('images', name, bytes, mime);
	await putBlob('images', metaName(name), JSON.stringify(full), 'application/json');
	return full;
}

export async function listImages(limit = 300): Promise<ImageMeta[]> {
	const metas = (await listBlobs('images'))
		.map((e) => e.name)
		.filter((n) => n.endsWith('.json'))
		.sort()
		.reverse()
		.slice(0, limit);
	const got = await mapLimit(metas, 16, async (n) => {
		try {
			const b = await getBlob('images', n);
			return b ? [JSON.parse(b.toString('utf8')) as ImageMeta] : [];
		} catch {
			return [];
		}
	});
	return got.flat();
}

/** 그림 하나를 지운다(그림 + 옆 .json). 이름 검사를 거친다 — 없으면 false. */
export async function deleteImage(name: string): Promise<boolean> {
	if (!NAME_RE.test(name)) return false;
	const had = await deleteBlob('images', name);
	await deleteBlob('images', metaName(name));
	return had;
}

/** 이름 검사 뒤 그림 스트림(화면에 내줄 때) — 없으면 null. */
export async function openImage(name: string) {
	if (!NAME_RE.test(name)) return null;
	return openBlob('images', name);
}

/** 이름 검사 뒤 그림 바이트 — 경로 조작(`../`)을 막는다. 없으면 null. */
export async function readImage(name: string): Promise<Buffer | null> {
	if (!NAME_RE.test(name)) return null;
	return getBlob('images', name);
}

export type GenInput = { prompt: string; width: number; height: number; seed?: number | null; images?: string[]; source: 'image' | 'chat'; model?: ImageModel; promptUser?: string; lora?: string | null; lora_strength?: number };

/**
 * gpu1 그림 서버에 한 장을 시키고 저장한다 — `/api/image/generate`(이미지 화면)와 gpu1 LLM 의 `generate_image` 도구가 같이 쓴다.
 * model 을 바꾸면 서버가 지금 모델을 내리고 새 모델을 올린다(H3 = int8 로 줄이며 올려 3~6분) ⇒ 상한 20분.
 * 실패하면 서버가 실은 사유를 담아 던진다(메모리 부족 = 503).
 */
// image = base64 바이트 · mime = 그 형식(서버에 format 을 보내 고른다 — 저장본·지우기 판 모두 무손실 WebP).
export type RawImage = { image: string; mime: ImageMime; seed: number; width: number; height: number; gen_ms: number; load_ms: number };

/** 저장 없이 한 장 — 이미지 번역의 «글자 지우기»처럼 중간 재료로만 쓰는 그림. */
export async function runImageModel(inp: Omit<GenInput, 'source'>, signal?: AbortSignal): Promise<RawImage> {
	const base = await imageBase();
	const r = await svcFetch(base + '/generate', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			prompt: inp.prompt,
			model: inp.model ?? DEFAULT_IMAGE_MODEL,
			width: inp.width,
			height: inp.height,
			seed: inp.seed ?? null,
			images: inp.images ?? [],
			format: 'webp',
			...(inp.lora ? { lora: inp.lora, lora_strength: inp.lora_strength ?? 0.8 } : {})
		}),
		signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(1_200_000)]) : AbortSignal.timeout(1_200_000)
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new ImageError(String(j.detail ?? j.error ?? `생성 실패 ${r.status}`), r.status);
	if (typeof j.image !== 'string' || (j.mime !== 'image/webp' && j.mime !== 'image/png'))
		throw new ImageError(`그림 서버 응답에 image·mime 이 없다 — ${hostLabel('gpu1')} 서버가 옛 판이다(hosts/image-sync)`, 502);
	// [WHY 2026-12-09] 옛 서버는 모르는 model 을 조용히 무시하고 Qwen 으로 그렸다 — 그 사이 기록엔 고른 모델이 적혔다(실측 1장).
	//   서버가 돌려준 model 이 고른 것과 다르면 저장하지 않고 멈춘다.
	const want = inp.model ?? DEFAULT_IMAGE_MODEL;
	if (j.model !== want) throw new ImageError(`그림 서버가 ${want} 이 아니라 ${j.model ?? '(모델 표시 없음 = 옛 판)'} 로 그렸다 — hosts/image-sync`, 502);
	return j as RawImage;
}

export async function generateImage(inp: GenInput, signal?: AbortSignal): Promise<ImageMeta> {
	const images = inp.images ?? [];
	const j = await runImageModel(inp, signal);
	return await saveImage(Buffer.from(j.image, 'base64'), {
		prompt: inp.prompt,
		seed: j.seed,
		width: j.width,
		height: j.height,
		gen_ms: j.gen_ms,
		load_ms: j.load_ms,
		refs: images.length,
		source: inp.source,
		model: inp.model ?? DEFAULT_IMAGE_MODEL,
		// [WHY 2026-12-09] 프롬프트 다듬기를 썼으면 prompt = 그림 모델에 실제로 넣은 다듬은 글, promptUser = 사람이 쓴 원래 글.
		...(inp.promptUser ? { promptUser: inp.promptUser } : {}),
		...(inp.lora ? { lora: inp.lora, lora_strength: inp.lora_strength ?? 0.8 } : {})
	});
}

export class ImageError extends Error {
	constructor(msg: string, readonly status: number) {
		super(msg);
	}
}

/** 저장된 그림 하나를 base64 로(편집 참조용) — 이름 검사를 거친다. */
export async function imageBase64(name: string): Promise<string | null> {
	const b = await readImage(name);
	return b ? b.toString('base64') : null;
}

/** PNG·JPEG·WebP 머리에서 가로·세로를 읽는다(디코드 없이) — 편집 결과를 원본 비율로 맞추는 데 쓴다. */
export function imageDims(buf: Buffer): { w: number; h: number } | null {
	if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
	if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
		const kind = buf.toString('ascii', 12, 16);
		// VP8X(확장) = 24비트 (폭-1)·(높이-1) · VP8L(무손실) = 14비트씩 묶음 · VP8(손실) = 프레임 머리 뒤 14비트 폭·높이
		if (kind === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
		if (kind === 'VP8L' && buf[20] === 0x2f) {
			const b = buf.readUInt32LE(21);
			return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) };
		}
		if (kind === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
		return null;
	}
	if (buf[0] === 0xff && buf[1] === 0xd8) {
		let i = 2;
		while (i + 9 < buf.length) {
			if (buf[i] !== 0xff) return null;
			const m = buf[i + 1];
			const len = buf.readUInt16BE(i + 2);
			if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
			i += 2 + len;
		}
	}
	return null;
}

/** 비율을 지키며 넓이 1~1.6MP(긴 변 ≤1536), 16의 배수 — 원본이 그 안이면 크기를 그대로 둔다(1024×1536 편집이 832×1248 로 줄던 것). */
export function fitSize(w: number, h: number): { width: number; height: number } {
	const area = Math.min(Math.max(w * h, 1024 * 1024), 1_600_000);
	const k = Math.min(Math.sqrt(area / (w * h)), 1536 / Math.max(w, h));
	const r16 = (x: number) => Math.max(256, Math.round((x * k) / 16) * 16);
	return { width: r16(w), height: r16(h) };
}
