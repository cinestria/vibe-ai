import { imageBase, svcFetch } from './llm-backend'
import { hostLabel } from './machine'
import { deleteBlob, getBlob, listBlobs, mapLimit, putBlob } from './blob-store'
import type { VideoMeta, VideoParams } from '#lib/video-options.ts'

/**
 * gpu1 영상 — 그림 서버의 /video/*(MiniMax-H3 FL2VA · ComfyUI 자식 프로세스)로 잡을 넣고, 끝나면 mp4 를 가져와 저장소(`blob-store` videos)에 남긴다.
 * [WHY 2026-12-18] 사용자 «Video 탭을 만들어서 영상 생성». 한 편에 수 분 ⇒ 요청 하나로 붙잡지 않는다(웹은 Vercel 300초 · 터널도 끊길 수 있다):
 *   넣기 = 잡 id 를 바로 받고, 화면이 몇 초마다 그 잡을 물어 온다. 끝난 잡을 처음 물은 요청이 mp4 를 가져와 저장하고 gpu1 쪽 잡을 지운다.
 *   잡의 프롬프트·설정은 화면이 들고 있다가 물을 때 같이 보낸다 — 이 앱(맥 · Vercel)이 다시 떠도 잡을 잃지 않는다.
 */

export class VideoError extends Error {
	constructor(msg: string, readonly status: number) {
		super(msg)
	}
}

const NAME_RE = /^[\w-]+\.mp4$/
const metaName = (name: string) => name.replace(/\.mp4$/, '.json')

async function call(path: string, init: RequestInit = {}, ms = 30_000): Promise<any> {
	const r = await svcFetch((await imageBase()) + path, { ...init, signal: AbortSignal.timeout(ms) })
	const j = await r.json().catch(() => ({}))
	if (r.status === 404 && path === '/video/loras')
		throw new VideoError(`${hostLabel('gpu1')} 그림 서버가 영상을 모르는 옛 판이다 — hosts/image-sync`, 502)
	if (!r.ok) throw new VideoError(String(j.detail ?? j.error ?? `${path} → ${r.status}`), r.status)
	return j
}

export type VideoJobState = 'queued' | 'loading' | 'running' | 'done' | 'error' | 'cancelled'
export type VideoJob = { state: VideoJobState; width?: number; height?: number; frames?: number; seed?: number; error?: string; load_ms?: number; gen_ms?: number; queued_at?: number; run_at?: number }

export const videoLoras = (): Promise<{ loras: string[]; turbo: boolean; installed: boolean }> => call('/video/loras', {}, 15_000)

export async function startVideo(p: VideoParams, firstFrame: string | null): Promise<VideoJob & { id: string }> {
	return call(
		'/video/generate',
		{ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...p, first_frame: firstFrame }) },
		60_000
	)
}

const saving = new Map<string, Promise<VideoMeta>>()

/**
 * 잡 하나의 상태 — 끝났으면 mp4 를 저장하고 `{ state: 'saved', meta }` 를 돌려준다(같은 잡을 동시에 물어도 한 번만 저장).
 * gpu1 에 그 잡이 없으면(서버 재시작 · 이미 가져감) 404.
 */
export async function pollVideo(id: string, p: VideoParams, firstFrame: boolean): Promise<VideoJob | { state: 'saved'; meta: VideoMeta }> {
	if (!/^[\w-]+$/.test(id)) throw new VideoError('잡 id 가 이상하다', 400)
	const busy = saving.get(id)
	if (busy) return { state: 'saved', meta: await busy }
	const j: VideoJob = await call(`/video/jobs/${id}`, {}, 15_000)
	if (j.state !== 'done') return j
	const run = (async () => {
		const r = await svcFetch(`${await imageBase()}/video/jobs/${id}/file`, { signal: AbortSignal.timeout(120_000) })
		if (!r.ok) throw new VideoError(`영상 파일을 못 받았다(${r.status})`, 502)
		const bytes = Buffer.from(await r.arrayBuffer())
		// mp4 = 4~8바이트째 'ftyp'
		if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') throw new VideoError('받은 파일이 mp4 가 아니다', 502)
		const at = new Date().toISOString()
		const name = `${at.replace(/[-:]/g, '').replace(/\..*/, '')}-${j.seed}.mp4`
		const meta: VideoMeta = {
			...p,
			name,
			seed: j.seed ?? 0,
			width: j.width ?? 0,
			height: j.height ?? 0,
			frames: j.frames ?? 0,
			first_frame: firstFrame,
			gen_ms: j.gen_ms ?? 0,
			load_ms: j.load_ms ?? 0,
			at
		}
		// 영상 먼저 — 목록은 .json 으로 만든다(.json 만 있고 영상이 없는 항목이 목록에 뜨지 않게)
		await putBlob('videos', name, bytes, 'video/mp4')
		await putBlob('videos', metaName(name), JSON.stringify(meta), 'application/json')
		await call(`/video/jobs/${id}`, { method: 'DELETE' }).catch(() => {}) // 못 지워도 gpu1 이 1시간 뒤 버린다
		return meta
	})()
	saving.set(id, run)
	try {
		return { state: 'saved', meta: await run }
	} finally {
		setTimeout(() => saving.delete(id), 60_000) // 늦게 온 같은 물음도 같은 답을 받게 잠깐 둔다
	}
}

/** 기다리는 잡 빼기 · 그리는 잡 멈추기 · 실패한 잡 치우기. */
export const dropVideoJob = (id: string) => (/^[\w-]+$/.test(id) ? call(`/video/jobs/${id}`, { method: 'DELETE' }) : Promise.resolve({ ok: true }))

export async function listVideos(limit = 300): Promise<VideoMeta[]> {
	const metas = (await listBlobs('videos'))
		.map((e) => e.name)
		.filter((n) => n.endsWith('.json'))
		.sort()
		.reverse()
		.slice(0, limit)
	const got = await mapLimit(metas, 16, async (n) => {
		try {
			const b = await getBlob('videos', n)
			return b ? [JSON.parse(b.toString('utf8')) as VideoMeta] : []
		} catch {
			return []
		}
	})
	return got.flat()
}

/** 이름 검사 뒤 mp4 바이트(경로 조작 차단) — 없으면 null. 영상은 몇 MB 라 통째로 읽고 Range 는 호출자가 자른다. */
export async function readVideo(name: string): Promise<Buffer | null> {
	return NAME_RE.test(name) ? getBlob('videos', name) : null
}

export async function deleteVideo(name: string): Promise<boolean> {
	if (!NAME_RE.test(name)) return false
	const had = await deleteBlob('videos', name)
	await deleteBlob('videos', metaName(name))
	return had
}
