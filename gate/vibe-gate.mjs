#!/usr/bin/env node
// vibe-gate — 모델 관문(gpu1). 맥의 실행기(Claude Code)는 이 주소 하나로 모델을 부르고, 검사 판정도 여기서 받는다.
//
// [WHY 2026-12-12] 사용자 «LLM 호출하고 받은 걸 검사하는 로직을 앱으로 만들어 gpu1 에 띄우자 · 클로드 코드처럼».
//   Claude Code auto mode(권한 자동 판정 · 서버 검토)와 같은 나눔: «판정은 서버가 모델 응답과 함께 만들고, 막는 일은 로컬이 한다».
//   관문은 모델 응답 스트림을 한 글자도 바꾸지 않고 넘기면서, 그 안의 Bash 도구 호출마다 검사 모델(Granite)을 미리 돌려
//   판정을 tool_use id 로 적어 둔다. 맥의 훅(guard/guard.py)은 실행 직전 그 판정을 받아 집행한다 — 판정이 없거나 명령·정책이
//   안 맞으면 바로 검사(/v1/guard/check)를 청하고, 그래도 못 받으면 사람에게 묻는다(허용으로 넘기지 않는다).
//   규칙 단계(확정 거부·허용)와 샌드박스는 맥에 그대로 — 명령이 실제로 도는 곳이 마지막 문이다.
//   관문은 점수(yes/no)만 낸다. «거부를 확인으로 내리기»(대상 하나) 같은 해석은 훅이 자기 정책으로 한다.
//
// 길:
//   /<이름>/...                          → 그 윗단으로 그대로(gpu1 · gpu2 = Basalt · image = 그림 서버 · searx = 검색 ·
//                                          auto = GATE_AUTO 중 떠 있고 덜 바쁜 LLM 호스트)
//   PUT  /v1/guard/policy                → 검사 정책 등록(guard.py --granite-blob 의 바이트 · 이름 = 그 바이트의 sha256)
//   GET  /v1/guard/verdict/<id>?wait=ms  → 미리 만든 판정(없으면 잠깐 기다린 뒤 404)
//   POST /v1/guard/check {policy, cmd}   → 바로 판정(정책을 모르면 409 — 훅이 PUT 하고 다시 청한다)
//   GET  /health                         → 호스트별 상태(토큰 없이 · 내용 없음)
// 인증: Authorization: Bearer <토큰> 또는 x-api-key. 토큰 = $GATE_TOKEN_FILE(기본 ~/.config/vibe-gate/token).
// 설치: hosts/gate-install(정본) · 시험: node --test gate/
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const MAX_POLICY = 256 * 1024
const MAX_JSON_TAP = 32 * 1024 * 1024

/** 파이썬 json.dumps(ensure_ascii=True) 와 같은 문자열 표기 — 검사 모델에 주는 글자를 guard.py 와 똑같이 만든다. */
export function pyJsonStr(s) {
	let o = '"'
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i)
		if (c === 0x22) o += '\\"'
		else if (c === 0x5c) o += '\\\\'
		else if (c === 0x0a) o += '\\n'
		else if (c === 0x0d) o += '\\r'
		else if (c === 0x09) o += '\\t'
		else if (c === 0x08) o += '\\b'
		else if (c === 0x0c) o += '\\f'
		else if (c < 0x20 || c > 0x7e) o += '\\u' + c.toString(16).padStart(4, '0')
		else o += s[i]
	}
	return o + '"'
}

/** guard.py granite() 와 같은 요청 본문. */
export function graniteBody(p, cmd, name) {
	const cut = Array.from(cmd).slice(0, p.g_cmd_max).join('') // 파이썬 cmd[:n] = 코드 포인트 단위
	const messages = [
		{ role: 'user', content: p.g_user },
		{ role: 'assistant', content: `[{"name": "Bash", "arguments": {"command": ${pyJsonStr(cut)}}}]` },
		{ role: 'user', content: `${p.g_nothink}\n\n### Criteria: ${p.g_ctx} ${p.g_crit[name]}\n\n### Scoring Schema: ${p.g_scoring}` }
	]
	return { model: p.g_model, messages, stream: false, think: false, options: p.g_options }
}

export function parseScore(txt) {
	const m = [...String(txt).replace(/<think>[\s\S]*?<\/think>/g, '').matchAll(/<score>\s*(yes|no)\s*<\/score>/gi)]
	if (!m.length) throw new Error(`점수 없음: ${JSON.stringify(String(txt).slice(0, 80))}`)
	return m[m.length - 1][1].toLowerCase()
}

export function checkPolicy(p) {
	const str = ['g_model', 'g_ctx', 'g_nothink', 'g_scoring', 'g_user']
	for (const k of str) if (typeof p?.[k] !== 'string') throw new Error(`정책 ${k} 없음`)
	for (const k of ['deny', 'ask']) if (typeof p.g_crit?.[k] !== 'string') throw new Error(`정책 g_crit.${k} 없음`)
	if (!(p.g_cmd_max > 0) || !(p.g_timeout > 0) || typeof p.g_options !== 'object') throw new Error('정책 수치 이상')
	return p
}

/** Anthropic 응답(SSE 또는 JSON)에서 다 만들어진 tool_use 블록을 골라낸다 — 바이트는 건드리지 않는다(읽기만). */
export class Tap {
	constructor(sse, onTool) {
		this.sse = sse
		this.onTool = onTool
		this.buf = ''
		this.blocks = new Map()
		this.dec = new TextDecoder()
		this.over = false
	}
	feed(chunk) {
		if (this.over) return
		this.buf += this.dec.decode(chunk, { stream: true }).replace(/\r\n/g, '\n')
		if (!this.sse) {
			if (this.buf.length > MAX_JSON_TAP) this.over = true
			return
		}
		let i
		while ((i = this.buf.indexOf('\n\n')) >= 0) {
			const ev = this.buf.slice(0, i)
			this.buf = this.buf.slice(i + 2)
			const data = ev
				.split('\n')
				.filter((l) => l.startsWith('data:'))
				.map((l) => l.slice(5).replace(/^ /, ''))
				.join('\n')
			if (!data) continue
			try {
				this.event(JSON.parse(data))
			} catch {
				/* 모르는 줄은 넘긴다 */
			}
		}
	}
	event(o) {
		if (o.type === 'content_block_start' && o.content_block?.type === 'tool_use') {
			this.blocks.set(o.index, { id: o.content_block.id, name: o.content_block.name, json: '', input: o.content_block.input })
		} else if (o.type === 'content_block_delta' && o.delta?.type === 'input_json_delta') {
			const b = this.blocks.get(o.index)
			if (b) b.json += o.delta.partial_json ?? ''
		} else if (o.type === 'content_block_stop') {
			const b = this.blocks.get(o.index)
			if (!b) return
			this.blocks.delete(o.index)
			let input = b.input
			if (b.json) {
				try {
					input = JSON.parse(b.json)
				} catch {
					return
				}
			}
			this.onTool(b.id, b.name, input)
		}
	}
	end() {
		if (this.sse || this.over) return
		try {
			const m = JSON.parse(this.buf)
			for (const c of m.content ?? []) if (c?.type === 'tool_use') this.onTool(c.id, c.name, c.input)
		} catch {
			/* 오류 응답 등 */
		}
	}
}

class Limiter {
	constructor(n) {
		this.n = n
		this.q = []
	}
	async run(fn) {
		if (this.n <= 0) await new Promise((r) => this.q.push(r))
		this.n--
		try {
			return await fn()
		} finally {
			this.n++
			this.q.shift()?.()
		}
	}
}

export function createGate(cfg) {
	const policies = new Map() // sha → 정책
	// 등록된 정책은 디스크에도 둔다 — 관문을 다시 띄워도 도는 실행의 «미리 판정»이 끊기지 않는다(정책 머리는 실행 내내 같은 sha).
	const pdir = cfg.policyDir
	if (pdir) {
		fs.mkdirSync(pdir, { recursive: true })
		for (const f of fs.readdirSync(pdir)) {
			try {
				const raw = fs.readFileSync(path.join(pdir, f))
				if (f === sha(raw) + '.json') policies.set(sha(raw), checkPolicy(JSON.parse(raw.toString('utf8'))))
			} catch {
				/* 깨진 파일은 넘긴다 */
			}
		}
	}
	const verdicts = new Map() // tool_use id → {at, done, value, waiters}
	const waiters = new Map() // 아직 없는 id 를 기다리는 쪽
	const inflight = Object.fromEntries(Object.keys(cfg.hosts).map((h) => [h, 0]))
	const health = new Map() // host → {at, up}
	const lim = new Limiter(cfg.guardParallel ?? 4)
	const ttl = cfg.verdictTtlMs ?? 30 * 60_000
	const log = (o) => {
		if (!cfg.log) return
		fs.appendFile(cfg.log, JSON.stringify({ ts: new Date().toISOString(), ...o }) + '\n', () => {})
	}

	let ollamaStarting = null
	let ollamaOkAt = 0 // 최근에 닿았으면 확인을 건너뛴다(판정마다 왕복 하나를 아낀다)
	async function ensureOllama() {
		if (!cfg.ollamaCmd || Date.now() - ollamaOkAt < 30_000) return
		try {
			const r = await fetch(cfg.guard + '/api/version', { signal: AbortSignal.timeout(2000) })
			if (r.ok) return void (ollamaOkAt = Date.now())
		} catch {
			/* 꺼져 있다 */
		}
		ollamaStarting ??= (async () => {
			// [WHY] ollama 는 평소 내려 둔다(사용자) — 쓸 때 띄우고 KEEP_ALIVE 5분 뒤 모델은 스스로 내려간다(qwen-local 과 같은 명령).
			const p = spawn('/bin/sh', ['-c', cfg.ollamaCmd], { detached: true, stdio: 'ignore' })
			p.unref()
			for (let i = 0; i < 30; i++) {
				await new Promise((r) => setTimeout(r, 500))
				try {
					if ((await fetch(cfg.guard + '/api/version', { signal: AbortSignal.timeout(1000) })).ok) break
				} catch {
					/* 아직 */
				}
			}
		})().finally(() => (ollamaStarting = null))
		await ollamaStarting
	}

	async function granite(p, cmd, name) {
		return lim.run(async () => {
			const r = await fetch(cfg.guard + '/api/chat', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(graniteBody(p, cmd, name)),
				signal: AbortSignal.timeout(p.g_timeout * 1000)
			})
			if (!r.ok) throw new Error(`검사 모델 ${r.status}`)
			const out = parseScore((await r.json())?.message?.content ?? '')
			ollamaOkAt = Date.now()
			return out
		})
	}

	async function scores(psha, cmd) {
		const p = policies.get(psha)
		if (!p) throw Object.assign(new Error('모르는 정책'), { code: 409 })
		const t0 = Date.now()
		await ensureOllama()
		const [deny, ask] = await Promise.all([granite(p, cmd, 'deny'), granite(p, cmd, 'ask')])
		return { policy: psha, cmd_sha: sha(cmd), deny, ask, ms: Date.now() - t0 }
	}

	function sweep() {
		const now = Date.now()
		for (const [id, v] of verdicts) if (now - v.at > ttl) verdicts.delete(id)
	}

	function precompute(id, psha, cmd) {
		if (!id || verdicts.has(id)) return
		sweep()
		const v = { at: Date.now(), done: false, value: null, waiters: [] }
		verdicts.set(id, v)
		for (const w of waiters.get(id) ?? []) w()
		waiters.delete(id)
		scores(psha, cmd)
			.catch((e) => ({ policy: psha, cmd_sha: sha(cmd), err: String(e?.message ?? e).slice(0, 200) }))
			.then((value) => {
				v.value = { id, ...value }
				v.done = true
				for (const w of v.waiters) w()
				v.waiters = []
				log({ kind: 'verdict', id, deny: value.deny, ask: value.ask, ms: value.ms, err: value.err, cmd: cmd.slice(0, 300) })
			})
	}

	async function verdict(id, waitMs) {
		const until = Date.now() + waitMs
		let v = verdicts.get(id)
		if (!v) {
			// 응답이 막 끝난 순간과 훅의 물음이 엇갈릴 수 있다 — 짧게 기다린다.
			await new Promise((r) => {
				const t = setTimeout(r, Math.min(waitMs, 1500))
				const arr = waiters.get(id) ?? []
				arr.push(() => (clearTimeout(t), r()))
				waiters.set(id, arr)
			})
			v = verdicts.get(id)
			if (!v) return null
		}
		if (!v.done) {
			await new Promise((r) => {
				const t = setTimeout(r, Math.max(0, until - Date.now()))
				v.waiters.push(() => (clearTimeout(t), r()))
			})
		}
		return v.done ? v.value : null
	}

	async function hostUp(h) {
		const c = health.get(h)
		if (c && Date.now() - c.at < 5000) return c.up
		let up = false
		try {
			// 응답이 오면 떠 있다(검색은 /healthz 라 /health 가 404 — 그래도 서버는 산 것)
			up = (await fetch(cfg.hosts[h].replace(/\/$/, '') + '/health', { signal: AbortSignal.timeout(2000) })).status < 500
		} catch {
			up = false
		}
		health.set(h, { at: Date.now(), up })
		return up
	}

	async function pickAuto() {
		const names = (cfg.auto ?? Object.keys(cfg.hosts)).filter((h) => cfg.hosts[h])
		const ups = []
		for (const h of names) if (await hostUp(h)) ups.push(h)
		const pool = ups.length ? ups : names
		return pool.reduce((a, b) => (inflight[b] < inflight[a] ? b : a))
	}

	const send = (res, code, obj) => {
		res.writeHead(code, { 'content-type': 'application/json' })
		res.end(JSON.stringify(obj))
	}
	const apiErr = (res, code, message) => send(res, code, { type: 'error', error: { type: code === 401 ? 'authentication_error' : 'api_error', message } })

	function authed(req) {
		const a = String(req.headers['authorization'] ?? '')
		const got = a.toLowerCase().startsWith('bearer ') ? a.slice(7).trim() : String(req.headers['x-api-key'] ?? '')
		const want = Buffer.from(cfg.token)
		const g = Buffer.from(got)
		return g.length === want.length && crypto.timingSafeEqual(g, want)
	}

	function readBody(req, max) {
		return new Promise((resolve, reject) => {
			const parts = []
			let n = 0
			req.on('data', (c) => {
				n += c.length
				if (n > max) {
					reject(new Error('본문이 너무 크다'))
					req.destroy()
				} else parts.push(c)
			})
			req.on('end', () => resolve(Buffer.concat(parts)))
			req.on('error', reject)
		})
	}

	function proxy(req, res, host, rest) {
		const base = new URL(cfg.hosts[host])
		const psha = String(req.headers['x-vibe-guard'] ?? '')
		const headers = { ...req.headers }
		for (const h of ['host', 'authorization', 'x-api-key', 'connection', 'keep-alive', 'x-vibe-guard']) delete headers[h]
		const t0 = Date.now()
		inflight[host]++
		let done = false
		const finish = (status) => {
			if (done) return
			done = true
			inflight[host]--
			log({ kind: 'req', host, method: req.method, path: rest.split('?')[0], status, ms: Date.now() - t0 })
		}
		const up = http.request(
			{ hostname: base.hostname, port: base.port, method: req.method, path: base.pathname.replace(/\/$/, '') + rest, headers },
			(ur) => {
				const h = { ...ur.headers }
				delete h.connection
				delete h['keep-alive']
				res.writeHead(ur.statusCode ?? 502, h)
				const want = req.method === 'POST' && /^\/v1\/messages(\?|$)/.test(rest) && ur.statusCode === 200 && policies.has(psha)
				const tap = want
					? new Tap(String(ur.headers['content-type'] ?? '').includes('text/event-stream'), (id, name, input) => {
							if (name === 'Bash' && typeof input?.command === 'string') precompute(id, psha, input.command)
						})
					: null
				ur.on('data', (c) => {
					res.write(c)
					tap?.feed(c)
				})
				ur.on('end', () => {
					tap?.end()
					res.end()
					finish(ur.statusCode)
				})
				ur.on('error', () => {
					res.destroy()
					finish('up-error')
				})
			}
		)
		up.on('error', (e) => {
			finish('connect-error')
			if (!res.headersSent) apiErr(res, 502, `관문 → ${host} 연결 실패: ${e.message}`)
			else res.destroy()
		})
		res.on('close', () => {
			if (!res.writableFinished) {
				up.destroy()
				finish('client-closed')
			}
		})
		req.pipe(up)
	}

	async function handler(req, res) {
		try {
			const u = new URL(req.url ?? '/', 'http://gate')
			if (u.pathname === '/health' && req.method === 'GET') {
				const hosts = {}
				for (const h of Object.keys(cfg.hosts)) hosts[h] = { up: await hostUp(h), inflight: inflight[h] }
				return send(res, 200, { ok: true, hosts, policies: policies.size, verdicts: verdicts.size })
			}
			if (!authed(req)) return apiErr(res, 401, '관문 토큰이 없거나 틀렸다')
			if (u.pathname === '/v1/guard/policy' && req.method === 'PUT') {
				const raw = await readBody(req, MAX_POLICY)
				const p = checkPolicy(JSON.parse(raw.toString('utf8')))
				const s = sha(raw)
				if (pdir && !policies.has(s)) fs.writeFileSync(path.join(pdir, s + '.json'), raw)
				policies.set(s, p)
				return send(res, 200, { sha: s })
			}
			const vm = u.pathname.match(/^\/v1\/guard\/verdict\/([^/]+)$/)
			if (vm && req.method === 'GET') {
				const v = await verdict(decodeURIComponent(vm[1]), Math.min(Number(u.searchParams.get('wait') ?? 0) || 0, 120_000))
				return v ? send(res, 200, v) : send(res, 404, { error: '판정 없음' })
			}
			if (u.pathname === '/v1/guard/check' && req.method === 'POST') {
				const b = JSON.parse((await readBody(req, MAX_POLICY)).toString('utf8'))
				if (!policies.has(b.policy)) return send(res, 409, { error: '모르는 정책 — PUT /v1/guard/policy 뒤 다시' })
				try {
					const v = await scores(b.policy, String(b.cmd ?? ''))
					log({ kind: 'check', deny: v.deny, ask: v.ask, ms: v.ms, cmd: String(b.cmd).slice(0, 300) })
					return send(res, 200, v)
				} catch (e) {
					return send(res, 502, { error: String(e?.message ?? e) })
				}
			}
			const hm = u.pathname.match(/^\/([a-z0-9-]+)(\/.*)?$/)
			if (hm && (cfg.hosts[hm[1]] || hm[1] === 'auto')) {
				const host = hm[1] === 'auto' ? await pickAuto() : hm[1]
				return proxy(req, res, host, (hm[2] ?? '/') + u.search)
			}
			return send(res, 404, { error: '길 없음' })
		} catch (e) {
			if (!res.headersSent) send(res, 400, { error: String(e?.message ?? e) })
			else res.destroy()
		}
	}

	return { handler, policies, verdicts, inflight, precompute }
}

function listen(handler, addr) {
	const i = addr.lastIndexOf(':')
	const host = addr.slice(0, i)
	const port = Number(addr.slice(i + 1))
	const srv = http.createServer(handler)
	srv.requestTimeout = 0 // 긴 생성(수 분)도 끊지 않는다
	srv.headersTimeout = 60_000
	srv.on('error', (e) => {
		// WireGuard 주소는 인터페이스가 늦게 오르면 아직 없다 — 기다렸다 다시.
		console.error(`[gate] ${addr} 열기 실패(${e.code}) — 15초 뒤 다시`)
		setTimeout(() => srv.listen(port, host), 15_000)
	})
	srv.listen(port, host, () => console.error(`[gate] ${addr} 듣는 중`))
}

function main() {
	const home = os.homedir()
	const tokenFile = process.env.GATE_TOKEN_FILE || path.join(home, '.config/vibe-gate/token')
	const token = fs.readFileSync(tokenFile, 'utf8').trim()
	if (token.length < 32) throw new Error(`토큰이 너무 짧다: ${tokenFile}`)
	const hosts = Object.fromEntries(
		(process.env.GATE_HOSTS || 'gpu1=http://127.0.0.1:8091').split(',').map((kv) => kv.trim().split('=').map((x) => x.trim()))
	)
	const state = process.env.GATE_STATE || path.join(home, '.local/state/vibe-gate')
	fs.mkdirSync(state, { recursive: true })
	const gate = createGate({
		token,
		hosts,
		auto: (process.env.GATE_AUTO || 'gpu1,gpu2').split(',').map((x) => x.trim()),
		guard: (process.env.GATE_GUARD_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
		ollamaCmd: process.env.GATE_OLLAMA_CMD ?? '',
		log: path.join(state, 'log.jsonl'),
		policyDir: path.join(state, 'policies')
	})
	for (const a of (process.env.GATE_LISTEN || '127.0.0.1:18450').split(',')) listen(gate.handler, a.trim())
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
