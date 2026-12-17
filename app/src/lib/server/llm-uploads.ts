import { randomBytes } from 'crypto'
import { getBlob, putBlob } from './blob-store'

/**
 * gpu1 LLM 첨부 그림 — 한 번 올려 저장소(`uploads/`)에 두고, 대화에는 이름(`upload:<name>`)만 싣는다.
 *
 * [WHY 2026-12-09] 웹(Vercel Hobby) 요청 본문 상한 4.5MB. 첨부를 data URL 로 대화에 박으면 매 턴 요청(`/api/llm/chat`)과
 *   대화 기록 저장(`/api/llm/chats`)에 지금까지의 첨부가 «전부 다시» 실린다 — 몇 장이면 상한을 넘는다.
 *   이름만 실으면 요청이 작고, 그림은 서버가 gpu1 로 보내기 직전에 저장소에서 꺼내 data URL 로 바꾼다.
 *   옛 대화의 data URL 첨부는 그대로 받는다(옮기지 않는다).
 */
export const UPLOAD_REF_RE = /^upload:([\w-]+\.(?:jpg|png|webp))$/

export const UPLOAD_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }
/** 확장자 → content-type(모르면 null). */
export const uploadMime = (name: string) => MIME[name.split('.').pop() ?? ''] ?? null

export async function saveUpload(buf: Buffer, type: string): Promise<string> {
	const ext = UPLOAD_TYPES[type]
	if (!ext) throw new Error(`첨부는 WebP·JPEG·PNG 만 받는다(${type})`)
	const at = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')
	const name = `${at}-${randomBytes(6).toString('hex')}.${ext}`
	await putBlob('uploads', name, buf, type)
	return `upload:${name}`
}

/** `upload:<name>` → data URL. data URL 은 그대로. 없으면 null. */
export async function resolveImage(ref: string): Promise<string | null> {
	const m = UPLOAD_REF_RE.exec(ref)
	if (!m) return ref.startsWith('data:image/') ? ref : null
	const b = await getBlob('uploads', m[1])
	return b ? `data:${uploadMime(m[1])};base64,${b.toString('base64')}` : null
}
