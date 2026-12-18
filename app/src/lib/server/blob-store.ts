import fs from 'fs/promises'
import { createReadStream } from 'fs'
import { Readable } from 'stream'
import path from 'path'
import { dataDir } from './target'
import { AwsClient } from 'aws4fetch'
import * as env from '$app/env/private' // [WHY 2026-12-11] SvelteKit 3 — 선언 = src/env.ts

/**
 * 스튜디오가 만드는 파일(그림 · gpu1 LLM 대화 기록)의 저장소 — Cloudflare R2, 없으면 맥 디스크.
 *
 * [WHY 2026-12-09] 사용자 «웹(Vercel)에 올리고 싶다» → 저장소 R2(사용자 선택: 꺼내 보는 트래픽 무료 · 기본 비공개 · S3 표준).
 *   Vercel 함수에는 남는 디스크가 없어 맥 디스크(데이터 폴더)에 쓰던 그림·대화가 웹에서는 사라진다.
 *   R2 env 넷(`R2_ACCOUNT_ID` · `R2_ACCESS_KEY_ID` · `R2_SECRET_ACCESS_KEY` · `R2_BUCKET`)을 주면 맥·웹이 같은 버킷을 본다
 *   (갤러리·대화가 같아진다). 키 = `<area>/<name>` — area 는 `images` · `llm-chats` · `uploads`(gpu1 LLM 첨부 그림) · `videos`(Video 탭 mp4) 넷뿐.
 * 🔴 env 를 «일부만» 주면 설정 실수다 → 디스크로 조용히 떨어지지 않고 실패한다(쓴 그림이 엉뚱한 곳에 쌓이는 걸 막는다).
 * 🔴 Vercel 에서 R2 env 가 없으면 디스크로 가지 않고 실패한다 — 거기 디스크는 요청이 끝나면 사라진다.
 * 버킷은 비공개 — 그림은 스튜디오(`/api/image/file/<name>`, 로그인 뒤)를 거쳐서만 나간다.
 * 맥 디스크 ↔ R2 옮기기 = `bun scripts/src/studio-r2-sync.ts push|pull`.
 */

export type Area = 'images' | 'llm-chats' | 'uploads' | 'videos'
export type BlobEntry = { name: string; modified: string }

// [WHY] 이름은 호출자가 검사하지만, 저장소 층에서도 경로 조작(`../`)·키 구분자를 한 번 더 막는다.
const NAME_RE = /^[\w.-]+$/

function checkName(name: string) {
	if (!NAME_RE.test(name) || name.startsWith('.')) throw new Error(`저장소 이름이 이상하다: ${name}`)
}

type R2 = { client: AwsClient; base: string }
let r2Cache: { key: string; r2: R2 | null } | null = null

function r2(): R2 | null {
	const vals = [env.R2_ACCOUNT_ID, env.R2_ACCESS_KEY_ID, env.R2_SECRET_ACCESS_KEY, env.R2_BUCKET]
	const key = vals.join('\0')
	if (r2Cache?.key === key) return r2Cache.r2
	let out: R2 | null = null
	const given = vals.filter(Boolean).length
	if (given === 4) {
		const [account, id, secret, bucket] = vals as string[]
		out = {
			client: new AwsClient({ accessKeyId: id, secretAccessKey: secret, service: 's3', region: 'auto' }),
			base: `https://${account}.r2.cloudflarestorage.com/${bucket}`
		}
	} else if (given > 0) {
		throw new Error('R2_ACCOUNT_ID · R2_ACCESS_KEY_ID · R2_SECRET_ACCESS_KEY · R2_BUCKET 은 넷 다 줘야 한다')
	} else if (process.env.VERCEL) {
		throw new Error('R2 설정(R2_*)이 없다 — Vercel 에는 그림·대화를 남길 디스크가 없다')
	}
	r2Cache = { key, r2: out }
	return out
}

/** 지금 쓰는 저장소 — 화면·로그에 «어디에 저장되나»를 밝힐 때. */
export function storeKind(): 'r2' | 'disk' {
	return r2() ? 'r2' : 'disk'
}

function diskDir(area: Area): string {
	const root = dataDir() // [WHY 2026-12-11] vibe-ai 데이터 폴더(기본 ~/.local/share/vibe-ai · 옛 데이터 폴더를 보려면 VIBE_AI_DATA)
	// 대화 기록은 옛 변수로 자리를 바꿀 수 있었다(bin/llm-chats 와 같은 기본값·같은 변수).
	if (area === 'llm-chats') return env.LLM_LOG_DIR || path.join(root, 'llm-chats')
	return path.join(root, area)
}

async function r2Fetch(s: R2, key: string, init: RequestInit = {}): Promise<Response> {
	return s.client.fetch(`${s.base}/${key}`, init)
}

export async function putBlob(area: Area, name: string, body: Buffer | string, contentType: string): Promise<void> {
	checkName(name)
	const s = r2()
	if (s) {
		const r = await r2Fetch(s, `${area}/${name}`, { method: 'PUT', body: typeof body === 'string' ? body : new Uint8Array(body), headers: { 'content-type': contentType } })
		if (!r.ok) throw new Error(`R2 PUT ${area}/${name} → ${r.status} ${(await r.text()).slice(0, 200)}`)
		return
	}
	// 디스크 = tmp + rename(같은 디렉터리) — 쓰는 도중 죽어도 이전 판이 남는다.
	const dir = diskDir(area)
	await fs.mkdir(dir, { recursive: true })
	const p = path.join(dir, name)
	const tmp = `${p}.tmp-${process.pid}-${Date.now()}`
	await fs.writeFile(tmp, body)
	await fs.rename(tmp, p)
}

/** 없으면 null. */
export async function getBlob(area: Area, name: string): Promise<Buffer | null> {
	checkName(name)
	const s = r2()
	if (s) {
		const r = await r2Fetch(s, `${area}/${name}`)
		if (r.status === 404) return null
		if (!r.ok) throw new Error(`R2 GET ${area}/${name} → ${r.status}`)
		return Buffer.from(await r.arrayBuffer())
	}
	try {
		return await fs.readFile(path.join(diskDir(area), name))
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
		throw e
	}
}

/** 바이트를 메모리에 모으지 않고 흘려보낸다 — 없으면 null.
 *  [WHY 2026-12-09] Vercel 함수 응답은 4.5MB 상한이고 «스트림 응답만» 예외다 — 번역 결과 PNG(실측 4.4MB)를 통째로 돌려주면 걸린다. */
export async function openBlob(area: Area, name: string): Promise<{ body: ReadableStream<Uint8Array>; size: number | null } | null> {
	checkName(name)
	const s = r2()
	if (s) {
		const r = await r2Fetch(s, `${area}/${name}`)
		if (r.status === 404) return null
		if (!r.ok || !r.body) throw new Error(`R2 GET ${area}/${name} → ${r.status}`)
		return { body: r.body, size: Number(r.headers.get('content-length')) || null }
	}
	const p = path.join(diskDir(area), name)
	const st = await fs.stat(p).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
	if (!st?.isFile()) return null
	return { body: Readable.toWeb(createReadStream(p)) as unknown as ReadableStream<Uint8Array>, size: st.size }
}

/** 지웠으면 true, 원래 없었으면 false. */
export async function deleteBlob(area: Area, name: string): Promise<boolean> {
	checkName(name)
	const s = r2()
	if (s) {
		// [WHY] S3 DELETE 는 없는 키에도 204 를 준다 — «그 그림이 없다»(404)를 알리려면 먼저 HEAD 로 본다.
		const h = await r2Fetch(s, `${area}/${name}`, { method: 'HEAD' })
		if (h.status === 404) return false
		if (!h.ok) throw new Error(`R2 HEAD ${area}/${name} → ${h.status}`)
		const r = await r2Fetch(s, `${area}/${name}`, { method: 'DELETE' })
		if (!r.ok) throw new Error(`R2 DELETE ${area}/${name} → ${r.status}`)
		return true
	}
	try {
		await fs.unlink(path.join(diskDir(area), name))
		return true
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
		throw e
	}
}

const xmlDecode = (v: string) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** area 안의 이름 전부(순서 없음). 쓰는 도중의 tmp 파일은 뺀다. */
export async function listBlobs(area: Area): Promise<BlobEntry[]> {
	const s = r2()
	if (s) {
		const out: BlobEntry[] = []
		let token = ''
		do {
			const q = new URLSearchParams({ 'list-type': '2', prefix: `${area}/`, 'max-keys': '1000' })
			if (token) q.set('continuation-token', token)
			const r = await s.client.fetch(`${s.base}?${q}`)
			const xml = await r.text()
			if (!r.ok) throw new Error(`R2 LIST ${area} → ${r.status} ${xml.slice(0, 200)}`)
			for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
				const k = xmlDecode(/<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1] ?? '')
				const mod = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(m[1])?.[1] ?? ''
				const name = k.slice(area.length + 1)
				if (name && NAME_RE.test(name)) out.push({ name, modified: mod })
			}
			token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlDecode(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '') : ''
		} while (token)
		return out
	}
	const dir = diskDir(area)
	let names: string[]
	try {
		names = await fs.readdir(dir)
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
		throw e
	}
	const out: BlobEntry[] = []
	for (const name of names) {
		if (!NAME_RE.test(name) || name.includes('.tmp-')) continue
		const st = await fs.stat(path.join(dir, name)).catch(() => null)
		if (st?.isFile()) out.push({ name, modified: st.mtime.toISOString() })
	}
	return out
}

/** 여럿을 동시에 읽는다(동시 n개) — R2 목록 화면이 파일마다 한 왕복씩 줄 서지 않게. */
export async function mapLimit<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(items.length)
	let i = 0
	await Promise.all(
		Array.from({ length: Math.min(n, items.length) }, async () => {
			while (i < items.length) {
				const k = i++
				out[k] = await f(items[k])
			}
		})
	)
	return out
}
