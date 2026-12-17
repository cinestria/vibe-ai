import { lookup } from 'dns/promises'
import { isIP } from 'net'
import { forgetReachable, markReachable, searxBase, svcFetch } from './llm-backend'

/**
 * gpu1 LLM 의 인터넷 도구 두 개 — 모델이 부르면 스튜디오 서버가 실행하고 결과 글을 돌려준다(`/api/llm/chat` 의 도구 루프).
 *   · web_search(query, time_range?, category?) → gpu1 SearXNG(JSON) 상위 결과(제목 · 주소 · 요약 · 날짜)
 *   · fetch_url(url) → 맥에서 그 페이지를 받아 본문 글만 추린다(HTML 태그 · 스크립트 제거, 길이 상한)
 *
 * [WHY 2026-12-06] 사용자: 「인터넷을 활용할수 있게」 → 「SearXNG 도 같이」. fetch 만으로는 모델이 주소를 «추측»해야 한다
 *   (실측: 모델은 오늘을 2025년 5월로 안다) ⇒ 찾기(검색)와 읽기(fetch)를 둘 다 준다.
 * 🔴 fetch_url 은 공인 주소만 — 사설망 · 루프백 · 링크로컬 · `.local` 은 거절한다. 모델이 부르는 주소는 웹 페이지 글(프롬프트
 *   주입)에서 올 수 있고, 맥의 루프백엔 이 스튜디오(`/api/*` = 로컬 DB 읽기)와 gpu1 터널(Basalt · SearXNG)이 열려 있다.
 *   리다이렉트도 한 단계씩 같은 검사를 거친다(최대 5회). ⚠ DNS 재바인딩(검사 뒤 다른 IP)은 막지 않는다 — 개인용 로컬 도구의 한계.
 */

export const TOOL_DEFS = [
	{
		type: 'function',
		function: {
			name: 'web_search',
			description:
				'웹 검색(SearXNG). 최신 정보·뉴스·사실 확인이 필요할 때 쓴다. 결과는 제목·주소·짧은 요약이라, 자세한 내용은 fetch_url 로 원문을 읽어라.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: '검색어. 한국 소식은 한국어로, 해외·기술 자료는 영어로 쓰면 결과가 낫다.' },
					category: { type: 'string', enum: ['general', 'news'], description: 'news = 뉴스 기사만(시사·시장 동향). 기본 general.' },
					time_range: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: '기간 제한(최신 소식이면 day 또는 week).' }
				},
				required: ['query']
			}
		}
	},
	{
		type: 'function',
		function: {
			name: 'fetch_url',
			description: '웹 페이지 하나를 받아 본문 글을 돌려준다(HTML·텍스트·JSON·RSS). 검색 결과의 주소나 사용자가 준 링크를 읽을 때 쓴다.',
			parameters: {
				type: 'object',
				properties: { url: { type: 'string', description: 'http(s) 주소' } },
				required: ['url']
			}
		}
	}
] as const

export type ToolResult = { ok: boolean; summary: string; content: string }

const SEARCH_RESULTS = 8
const PAGE_CHARS = 12_000 // 한글 기준 ~6k 토큰 — 한 답에 여러 페이지를 읽어도 128K 컨텍스트에 여유
const MAX_BYTES = 3_000_000
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

export async function runTool(name: string, rawArgs: string, signal: AbortSignal): Promise<ToolResult> {
	let args: Record<string, unknown>
	try {
		args = rawArgs.trim() ? JSON.parse(rawArgs) : {}
	} catch {
		return { ok: false, summary: '인자 JSON 오류', content: `도구 인자가 JSON 이 아니다: ${rawArgs.slice(0, 200)}` }
	}
	try {
		if (name === 'web_search') return await webSearch(args, signal)
		if (name === 'fetch_url') return await fetchUrl(args, signal)
		return { ok: false, summary: '없는 도구', content: `없는 도구다: ${name}. web_search 와 fetch_url 만 있다.` }
	} catch (e) {
		if (signal.aborted) throw e
		const m = String((e as Error).message ?? e)
		return { ok: false, summary: m.slice(0, 120), content: `도구 실행 실패: ${m}` }
	}
}

async function webSearch(args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
	const q = typeof args.query === 'string' ? args.query.trim() : ''
	if (!q) return { ok: false, summary: '검색어 없음', content: 'query 가 비어 있다.' }
	const p = new URLSearchParams({ q, format: 'json' })
	if (args.category === 'news') p.set('categories', 'news')
	if (typeof args.time_range === 'string' && ['day', 'week', 'month', 'year'].includes(args.time_range)) p.set('time_range', args.time_range)
	const base = await searxBase()
	let r: Response
	try {
		r = await svcFetch(`${base}/search?${p}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]) })
	} catch (e) {
		forgetReachable('searx')
		throw e
	}
	if (!r.ok) throw new Error(`SearXNG ${r.status}`)
	markReachable('searx')
	const j = (await r.json()) as {
		results?: { title?: string; url?: string; content?: string; publishedDate?: string | null; engine?: string }[]
		unresponsive_engines?: [string, string][]
	}
	const res = (j.results ?? []).filter((x) => x.url).slice(0, SEARCH_RESULTS)
	if (!res.length) {
		const down = (j.unresponsive_engines ?? []).map(([e, why]) => `${e}(${why})`).join(', ')
		return { ok: true, summary: '결과 0건', content: `"${q}" 검색 결과가 없다.${down ? ` 응답 못 한 엔진: ${down}` : ''} 검색어나 category·time_range 를 바꿔 다시 찾아라.` }
	}
	const lines = res.map(
		(x, i) =>
			`[${i + 1}] ${clean(x.title ?? '')}\n    ${x.url}${x.publishedDate ? `\n    날짜: ${x.publishedDate}` : ''}\n    ${clean(x.content ?? '').slice(0, 300)}`
	)
	return { ok: true, summary: `${res.length}건`, content: `검색어 "${q}" 결과:\n\n${lines.join('\n\n')}` }
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()

// ── fetch_url ─────────────────────────────────────────────────────────

function privateV4(ip: string): boolean {
	const [a, b] = ip.split('.').map(Number)
	return (
		a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
	)
}
function privateIp(ip: string): boolean {
	if (isIP(ip) === 4) return privateV4(ip)
	const v = ip.toLowerCase()
	// IPv4-mapped — URL 파서가 `[::ffff:127.0.0.1]` 을 16진 `::ffff:7f00:1` 로 바꿔 놓는다(실측: 점 표기만 보면 루프백이 통과했다)
	const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
	if (mapped) return privateV4(mapped[1])
	const hex = v.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
	if (hex) {
		const [h, l] = [parseInt(hex[1], 16), parseInt(hex[2], 16)]
		return privateV4(`${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`)
	}
	if (v.startsWith('::ffff:') || v.startsWith('64:ff9b:')) return true // 그 밖의 변환 주소는 해석하지 않고 막는다
	return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') ||
		v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff')
}

async function assertPublic(u: URL) {
	if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`http(s) 주소만 된다: ${u.protocol}`)
	const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
	if (host === 'localhost' || /\.(local|localhost|internal|lan|home|test)$/.test(host)) throw new Error(`내부 주소는 읽지 않는다: ${host}`)
	const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address)
	if (!addrs.length || addrs.some(privateIp)) throw new Error(`사설망·루프백 주소는 읽지 않는다: ${host}`)
}

async function fetchUrl(args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
	let u: URL
	try {
		u = new URL(String(args.url ?? ''))
	} catch {
		return { ok: false, summary: '주소 오류', content: `올바른 주소가 아니다: ${String(args.url ?? '')}` }
	}
	const sig = AbortSignal.any([signal, AbortSignal.timeout(20_000)])
	let r: Response | null = null
	for (let hop = 0; hop <= 5; hop++) {
		await assertPublic(u)
		r = await fetch(u, {
			redirect: 'manual',
			signal: sig,
			headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/json,text/plain,application/rss+xml,*/*;q=0.5', 'accept-language': 'ko,en;q=0.8' }
		})
		const loc = r.headers.get('location')
		if (r.status >= 300 && r.status < 400 && loc) {
			u = new URL(loc, u)
			continue
		}
		break
	}
	if (!r) throw new Error('응답 없음')
	if (r.status >= 300 && r.status < 400) throw new Error('리다이렉트가 너무 많다')
	if (!r.ok) return { ok: false, summary: `HTTP ${r.status}`, content: `${u.href} → HTTP ${r.status}. 다른 결과를 읽어라.` }
	const ct = (r.headers.get('content-type') ?? '').toLowerCase()
	if (!/(text\/|json|xml)/.test(ct) && ct) {
		await r.body?.cancel()
		return { ok: false, summary: `읽을 수 없는 형식(${ct.split(';')[0]})`, content: `${u.href} 는 ${ct} 라 글로 읽을 수 없다(PDF·이미지 등).` }
	}
	const raw = await readCapped(r, MAX_BYTES)
	const isHtml = ct.includes('html') || /^\s*<(!doctype|html)/i.test(raw.slice(0, 200))
	const { title, text } = isHtml ? htmlToText(raw) : { title: '', text: ct.includes('xml') ? xmlToText(raw) : raw }
	const body = text.length > PAGE_CHARS ? `${text.slice(0, PAGE_CHARS)}\n…(이하 ${text.length - PAGE_CHARS}자 생략)` : text
	return {
		ok: true,
		summary: `${title ? clean(title).slice(0, 60) + ' · ' : ''}${text.length.toLocaleString()}자`,
		content: `주소: ${u.href}${title ? `\n제목: ${clean(title)}` : ''}\n\n${body || '(본문 글이 없다 — 자바스크립트로 그리는 페이지일 수 있다)'}`
	}
}

async function readCapped(r: Response, max: number): Promise<string> {
	if (!r.body) return ''
	const reader = r.body.getReader()
	const chunks: Uint8Array[] = []
	let n = 0
	for (;;) {
		const { value, done } = await reader.read()
		if (done) break
		chunks.push(value)
		n += value.length
		if (n >= max) {
			await reader.cancel()
			break
		}
	}
	const buf = Buffer.concat(chunks)
	const cs = (r.headers.get('content-type') ?? '').match(/charset=([\w-]+)/i)?.[1] ?? 'utf-8'
	try {
		return new TextDecoder(cs).decode(buf)
	} catch {
		return new TextDecoder('utf-8').decode(buf)
	}
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' }
function decode(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
		if (e[0] === '#') {
			const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
			return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m
		}
		return ENT[e.toLowerCase()] ?? m
	})
}

// [WHY 2026-12-06] 의존성 없이 정규식으로 본문만 추린다 — 모델에게 줄 «읽을 글»이 목적이라 완벽한 DOM 이 필요 없다.
//   메뉴·머리말·꼬리말·스크립트를 먼저 들어내고, 블록 태그를 줄바꿈으로 바꾼 뒤 나머지 태그를 지운다.
function htmlToText(html: string): { title: string; text: string } {
	const title = decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
	let s = html
		.replace(/<!--[\s\S]*?-->/g, ' ')
		.replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer|aside|form|button|select)\b[\s\S]*?<\/\1>/gi, ' ')
	const main = s.match(/<(article|main)\b[\s\S]*<\/\1>/i)?.[0]
	if (main && main.length > 500) s = main
	s = s
		.replace(/<(br|hr)\b[^>]*>/gi, '\n')
		.replace(/<li\b[^>]*>/gi, '\n- ')
		.replace(/<\/(p|div|section|article|h[1-6]|li|tr|table|ul|ol|blockquote|pre|header|dd|dt)>/gi, '\n')
		.replace(/<(td|th)\b[^>]*>/gi, ' | ')
		.replace(/<[^>]+>/g, '')
	s = decode(s)
		.split('\n')
		.map((l) => l.replace(/[ \t ]+/g, ' ').trim())
		.filter(Boolean)
		.join('\n')
	return { title, text: s }
}

function xmlToText(xml: string): string {
	// RSS·Atom: 항목마다 제목 · 링크 · 날짜 · 요약을 한 묶음으로
	const items = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map((m) => m[0])
	const pick = (s: string, tag: string) =>
		decode((s.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))?.[1] ?? '').replace(/<!\[CDATA\[|\]\]>/g, '')).replace(/<[^>]+>/g, '').trim()
	if (!items.length) return decode(xml.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
	return items
		.map((it) => {
			const link = pick(it, 'link') || it.match(/<link\b[^>]*href="([^"]+)"/i)?.[1] || ''
			return `- ${pick(it, 'title')}\n  ${link}\n  ${pick(it, 'pubDate') || pick(it, 'updated')}\n  ${pick(it, 'description').slice(0, 300)}`
		})
		.join('\n')
}
