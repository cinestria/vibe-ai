import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// [WHY 2026-12-09] R2 경로는 실제 버킷 없이도 검증한다 — 서명된 요청을 메모리 S3 로 받아 PUT/GET/HEAD/DELETE/LIST 를 흉내 낸다.
const envMock: Record<string, string | undefined> = {}
// [WHY 2026-12-11] SvelteKit 3 — env 는 $app/env/private 의 이름별 export. vitest 5 는 없는 export 를 읽으면 던지므로 이름은 늘 두고 값만 envMock 에서 읽는다.
const ENV_KEYS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'LLM_LOG_DIR']
vi.mock('$app/env/private', () => Object.defineProperties({}, Object.fromEntries(ENV_KEYS.map((k) => [k, { get: () => envMock[k], enumerable: true }]))))

const store = new Map<string, { body: Uint8Array; at: string }>()
function fakeS3(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const req = input instanceof Request ? input : new Request(String(input), init)
	const u = new URL(req.url)
	expect(req.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /)
	const key = decodeURIComponent(u.pathname.replace(/^\/bkt\/?/, ''))
	return (async () => {
		if (req.method === 'PUT') {
			store.set(key, { body: new Uint8Array(await req.arrayBuffer()), at: new Date().toISOString() })
			return new Response(null, { status: 200 })
		}
		if (!key && u.searchParams.get('list-type') === '2') {
			const pre = u.searchParams.get('prefix') ?? ''
			const rows = [...store].filter(([k]) => k.startsWith(pre)).map(([k, v]) => `<Contents><Key>${k}</Key><LastModified>${v.at}</LastModified></Contents>`)
			return new Response(`<ListBucketResult>${rows.join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`)
		}
		const hit = store.get(key)
		if (req.method === 'DELETE') {
			store.delete(key)
			return new Response(null, { status: 204 })
		}
		if (!hit) return new Response(null, { status: 404 })
		return new Response(req.method === 'HEAD' ? null : new Blob([new Uint8Array(hit.body)]))
	})()
}

describe('blob-store (R2)', () => {
	beforeEach(() => {
		store.clear()
		Object.assign(envMock, { R2_ACCOUNT_ID: 'acc', R2_ACCESS_KEY_ID: 'id', R2_SECRET_ACCESS_KEY: 'sec', R2_BUCKET: 'bkt' })
		vi.stubGlobal('fetch', vi.fn(fakeS3))
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		for (const k of Object.keys(envMock)) delete envMock[k]
	})

	it('put → get → list → delete 왕복', async () => {
		const bs = await import('./blob-store')
		expect(bs.storeKind()).toBe('r2')
		await bs.putBlob('images', 'a-1.png', Buffer.from([1, 2, 3]), 'image/png')
		await bs.putBlob('llm-chats', 'x.json', '{"a":1}', 'application/json')
		expect([...(await bs.getBlob('images', 'a-1.png'))!]).toEqual([1, 2, 3])
		expect(await bs.getBlob('images', 'none.png')).toBeNull()
		expect((await bs.listBlobs('images')).map((e) => e.name)).toEqual(['a-1.png'])
		expect(await bs.deleteBlob('images', 'a-1.png')).toBe(true)
		expect(await bs.deleteBlob('images', 'a-1.png')).toBe(false)
		expect(await bs.listBlobs('images')).toEqual([])
	})

	it('이름 조작을 막는다', async () => {
		const bs = await import('./blob-store')
		await expect(bs.getBlob('images', '../x.png')).rejects.toThrow()
		await expect(bs.putBlob('images', 'a/b.png', '', 'image/png')).rejects.toThrow()
	})

	it('env 일부만 주면 실패한다(디스크로 조용히 떨어지지 않는다)', async () => {
		delete envMock.R2_BUCKET
		const bs = await import('./blob-store')
		expect(() => bs.storeKind()).toThrow(/넷 다/)
	})
})
