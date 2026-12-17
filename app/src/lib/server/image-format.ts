/**
 * 그림 바이트의 머리(매직 넘버)로 형식을 판정한다 — content-type · 확장자를 믿지 않고 실제 바이트로 본다.
 * [WHY 2026-12-09] 저장 형식에 WebP(무손실 원본 · 손실 첨부)를 더했다(사용자 «원본도 webp 가 낫잖아 · 무손실 지원»).
 */
export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp'

export function sniffImage(buf: Buffer): ImageMime | null {
	if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return 'image/png'
	if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
	if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
	return null
}

export const EXT: Record<ImageMime, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
