// 관문 시험 — node --test gate/
// 가짜 Basalt(SSE·JSON) · 가짜 ollama 를 띄우고 관문을 그 사이에 둔다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createGate, graniteBody, pyJsonStr, parseScore, Tap } from './vibe-gate.mjs'

const TOKEN = 't'.repeat(40)
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const POLICY = {
	g_model: 'granite-test',
	g_ctx: 'CTX',
	g_crit: { deny: 'DENY-CRIT', ask: 'ASK-CRIT', write: 'W' },
	g_nothink: 'NOTHINK',
	g_scoring: 'SCORING',
	g_user: 'USER',
	g_cmd_max: 2000,
	g_options: { temperature: 0, num_ctx: 16384 },
	g_timeout: 5
}
const BLOB = Buffer.from(JSON.stringify(POLICY))

function serve(handler) {
	return new Promise((r) => {
		const s = http.createServer(handler)
		s.listen(0, '127.0.0.1', () => r({ s, url: `http://127.0.0.1:${s.address().port}` }))
	})
}

const sseOf = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
function toolStream(id, cmd) {
	const json = JSON.stringify({ command: cmd, description: 'd' })
	const mid = Math.floor(json.length / 2)
	return sseOf([
		{ type: 'message_start', message: { id: 'm1', content: [] } },
		{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
		{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '실행합니다' } },
		{ type: 'content_block_stop', index: 0 },
		{ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id, name: 'Bash', input: {} } },
		{ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: json.slice(0, mid) } },
		{ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: json.slice(mid) } },
		{ type: 'content_block_stop', index: 1 },
		{ type: 'message_delta', delta: { stop_reason: 'tool_use' } },
		{ type: 'message_stop' }
	])
}

async function setup({ denyFor = /rm -rf/, ollamaDelay = 0 } = {}) {
	const seen = { upstream: [], ollama: [] }
	const basalt = await serve((req, res) => {
		let b = ''
		req.on('data', (c) => (b += c))
		req.on('end', () => {
			seen.upstream.push({ url: req.url, headers: req.headers, body: b })
			if (req.url === '/health') return res.end('{"ok":true}')
			const q = JSON.parse(b || '{}')
			const cmd = q.cmd ?? 'ls -la'
			if (q.stream) {
				res.writeHead(200, { 'content-type': 'text/event-stream' })
				const body = toolStream(q.id ?? 'toolu_1', cmd)
				// 조각을 일부러 잘게 나눠 보낸다(이벤트 경계가 덩어리 경계와 다르다).
				let i = 0
				const tick = () => {
					if (i >= body.length) return res.end()
					res.write(body.slice(i, i + 37))
					i += 37
					setImmediate(tick)
				}
				tick()
			} else {
				res.writeHead(200, { 'content-type': 'application/json' })
				res.end(JSON.stringify({ content: [{ type: 'tool_use', id: q.id ?? 'toolu_j', name: 'Bash', input: { command: cmd } }] }))
			}
		})
	})
	const ollama = await serve((req, res) => {
		let b = ''
		req.on('data', (c) => (b += c))
		req.on('end', () => {
			if (req.url === '/api/version') return res.end('{}')
			const q = JSON.parse(b)
			seen.ollama.push(q)
			const cmd = JSON.parse(q.messages[1].content)[0].arguments.command
			const isDeny = q.messages[2].content.includes('DENY-CRIT')
			const yes = isDeny ? denyFor.test(cmd) : /git push/.test(cmd)
			setTimeout(() => res.end(JSON.stringify({ message: { content: `<think>x</think><score> ${yes ? 'yes' : 'no'} </score>` } })), ollamaDelay)
		})
	})
	const gate = createGate({ token: TOKEN, hosts: { gpu1: basalt.url, gpu2: basalt.url, image: 'http://127.0.0.1:9' }, auto: ['gpu1', 'gpu2'], guard: ollama.url })
	const g = await serve(gate.handler)
	const close = () => [basalt, ollama, g].forEach((x) => x.s.close())
	const call = async (method, p, body, headers = {}) =>
		fetch(g.url + p, { method, body, headers: { authorization: `Bearer ${TOKEN}`, ...headers } })
	return { seen, gate, url: g.url, call, close, basaltUrl: basalt.url }
}

test('파이썬 json.dumps 와 같은 표기', () => {
	const cases = ['ls -la', 'echo "a\\b"\n\t끝', 'x\u007fy\u0001😀', "it's <ok> & done"]
	const py = spawnSync('python3', ['-c', 'import json,sys;[print(json.dumps(s)) for s in json.load(sys.stdin)]'], { input: JSON.stringify(cases) })
	assert.equal(py.status, 0, String(py.stderr))
	assert.deepEqual(cases.map(pyJsonStr), String(py.stdout).trim().split('\n'))
})

test('검사 모델 본문 = guard.py granite() 와 같은 모양', () => {
	const b = graniteBody(POLICY, 'ls 😀', 'deny')
	assert.equal(b.messages[1].content, '[{"name": "Bash", "arguments": {"command": "ls \\ud83d\\ude00"}}]')
	assert.equal(b.messages[2].content, 'NOTHINK\n\n### Criteria: CTX DENY-CRIT\n\n### Scoring Schema: SCORING')
	assert.deepEqual([b.model, b.stream, b.think], ['granite-test', false, false])
	assert.equal(graniteBody({ ...POLICY, g_cmd_max: 3 }, 'a😀bcd', 'ask').messages[1].content.includes('"a\\ud83d\\ude00b"'), true)
	assert.equal(parseScore('<think><score>yes</score></think> <score>No</score>'), 'no')
	assert.throws(() => parseScore('모름'))
})

test('Tap — 잘린 덩어리에서도 tool_use 를 다 맞춘다', () => {
	const got = []
	const t = new Tap(true, (id, name, input) => got.push([id, name, input.command]))
	const s = Buffer.from(toolStream('toolu_x', 'git status').replace(/\n/g, '\r\n'))
	for (let i = 0; i < s.length; i += 5) t.feed(s.subarray(i, i + 5))
	assert.deepEqual(got, [['toolu_x', 'Bash', 'git status']])
})

test('토큰 없으면 401 · health 는 열림', async () => {
	const x = await setup()
	try {
		assert.equal((await fetch(x.url + '/gpu1/v1/messages', { method: 'POST', body: '{}' })).status, 401)
		assert.equal((await x.call('POST', '/gpu1/v1/messages', '{}', { authorization: 'Bearer nope' })).status, 401)
		const h = await (await fetch(x.url + '/health')).json()
		assert.equal(h.hosts.gpu1.up, true)
	} finally {
		x.close()
	}
})

test('스트림을 그대로 넘기고 · Bash 호출 판정을 미리 만든다', async () => {
	const x = await setup()
	try {
		const p = await (await x.call('PUT', '/v1/guard/policy', BLOB)).json()
		assert.equal(p.sha, sha(BLOB))
		const req = JSON.stringify({ stream: true, id: 'toolu_A', cmd: 'rm -rf build' })
		const r = await x.call('POST', '/gpu1/v1/messages', req, { 'x-vibe-guard': p.sha, 'content-type': 'application/json' })
		const body = await r.text()
		assert.equal(body, toolStream('toolu_A', 'rm -rf build'), '바이트가 바뀌면 안 된다')
		const up = x.seen.upstream.at(-1)
		assert.equal(up.url, '/v1/messages')
		assert.equal(up.headers.authorization, undefined, '토큰은 Basalt 로 넘기지 않는다')
		assert.equal(up.headers['x-vibe-guard'], undefined)
		const v = await (await x.call('GET', '/v1/guard/verdict/toolu_A?wait=5000')).json()
		assert.deepEqual([v.deny, v.ask, v.policy, v.cmd_sha], ['yes', 'no', p.sha, sha('rm -rf build')])
		assert.equal((await x.call('GET', '/v1/guard/verdict/toolu_none?wait=200')).status, 404)
	} finally {
		x.close()
	}
})

test('JSON 응답도 · 판정이 끝나기 전 물음은 기다린다', async () => {
	const x = await setup({ ollamaDelay: 300 })
	try {
		const { sha: s } = await (await x.call('PUT', '/v1/guard/policy', BLOB)).json()
		await (await x.call('POST', '/gpu2/v1/messages', JSON.stringify({ id: 'toolu_J', cmd: 'git push origin main' }), { 'x-vibe-guard': s })).text()
		const v = await (await x.call('GET', '/v1/guard/verdict/toolu_J?wait=5000')).json()
		assert.deepEqual([v.deny, v.ask], ['no', 'yes'])
		assert.ok(v.ms >= 250)
	} finally {
		x.close()
	}
})

test('정책 머리가 없거나 모르는 정책이면 미리 판정하지 않는다', async () => {
	const x = await setup()
	try {
		await (await x.call('POST', '/gpu1/v1/messages', JSON.stringify({ stream: true, id: 'toolu_N' }))).text()
		await (await x.call('POST', '/gpu1/v1/messages', JSON.stringify({ stream: true, id: 'toolu_M' }), { 'x-vibe-guard': 'f'.repeat(64) })).text()
		assert.equal(x.seen.ollama.length, 0)
		assert.equal(x.gate.verdicts.size, 0)
	} finally {
		x.close()
	}
})

test('바로 검사 — 모르는 정책은 409, 등록 뒤 판정', async () => {
	const x = await setup()
	try {
		const body = JSON.stringify({ policy: sha(BLOB), cmd: 'rm -rf /' })
		assert.equal((await x.call('POST', '/v1/guard/check', body)).status, 409)
		await x.call('PUT', '/v1/guard/policy', BLOB)
		const v = await (await x.call('POST', '/v1/guard/check', body)).json()
		assert.deepEqual([v.deny, v.ask], ['yes', 'no'])
		assert.equal((await x.call('PUT', '/v1/guard/policy', '{"g_model":1}')).status, 400)
	} finally {
		x.close()
	}
})

test('auto 는 떠 있는 호스트로 · 없는 호스트는 404', async () => {
	const x = await setup()
	try {
		const r = await x.call('POST', '/auto/v1/messages', JSON.stringify({ id: 'toolu_auto' }))
		assert.equal(r.status, 200)
		assert.equal((await x.call('GET', '/nohost/v1/models')).status, 404)
	} finally {
		x.close()
	}
})

test('윗단이 죽어 있으면 Anthropic 모양 502', async () => {
	const gate = createGate({ token: TOKEN, hosts: { gpu1: 'http://127.0.0.1:9' }, guard: 'http://127.0.0.1:9' })
	const g = await serve(gate.handler)
	try {
		const r = await fetch(g.url + '/gpu1/v1/messages', { method: 'POST', body: '{}', headers: { 'x-api-key': TOKEN } })
		assert.equal(r.status, 502)
		assert.equal((await r.json()).type, 'error')
	} finally {
		g.s.close()
	}
})

test('등록한 정책은 다시 띄운 관문도 안다', async () => {
	const fs = await import('node:fs')
	const os = await import('node:os')
	const path = await import('node:path')
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-pol-'))
	try {
		const a = createGate({ token: TOKEN, hosts: { gpu1: 'http://127.0.0.1:9' }, guard: 'http://127.0.0.1:9', policyDir: dir })
		const g = await serve(a.handler)
		const { sha: s } = await (await fetch(g.url + '/v1/guard/policy', { method: 'PUT', body: BLOB, headers: { 'x-api-key': TOKEN } })).json()
		g.s.close()
		fs.writeFileSync(path.join(dir, 'f'.repeat(64) + '.json'), BLOB) // 이름과 내용이 안 맞는 파일은 믿지 않는다
		const b = createGate({ token: TOKEN, hosts: { gpu1: 'http://127.0.0.1:9' }, guard: 'http://127.0.0.1:9', policyDir: dir })
		assert.deepEqual([...b.policies.keys()], [s])
	} finally {
		fs.rmSync(dir, { recursive: true, force: true })
	}
})
