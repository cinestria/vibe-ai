import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// [WHY 2026-12-12] 머신 고유 값은 저장소 밖 설정에 둔다 — 시험이 local/machine.json(실제 주소)에
//   기대지 않게 시험용 머신 설정을 따로 쓴다(VIBE_AI_MACHINE). gpu1 wg 주소 = 10.0.0.2.
const machineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-machine-'))
const machineFile = path.join(machineDir, 'machine.json')
const host = (n: string, wg: string) => ({ label: n, ssh: n, gate_route: n, sched: n, wg, units: `t-${n}` })
fs.writeFileSync(machineFile, JSON.stringify({ hosts: { gpu1: host('gpu1', '10.0.0.2'), gpu2: host('gpu2', '10.0.0.3') } }))

const load = async () => {
	process.env.VIBE_AI_MACHINE = machineFile
	vi.resetModules()
	return import('./gate')
}

describe('관문 길 고르기(gate.ts)', () => {
	afterAll(() => {
		delete process.env.VIBE_AI_MACHINE
		fs.rmSync(machineDir, { recursive: true, force: true })
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		delete process.env.VIBE_AI_GATE_TOKEN_FILE
	})

	it('토큰 파일이 없으면 관문을 쓰지 않는다(예전 길)', async () => {
		process.env.VIBE_AI_GATE_TOKEN_FILE = '/nonexistent/gate-token'
		const fetch = vi.fn()
		vi.stubGlobal('fetch', fetch)
		const g = await load()
		expect(await g.gateBase()).toBeNull()
		expect(fetch).not.toHaveBeenCalled()
		expect(g.gateHeaders()).toEqual({})
	})

	it('중계가 없으면 WireGuard 바로 · 30초 기억 · 잊으면 다시 고른다', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'))
		fs.writeFileSync(path.join(dir, 't'), 'x'.repeat(64) + '\n')
		process.env.VIBE_AI_GATE_TOKEN_FILE = path.join(dir, 't')
		const fetch = vi.fn(async (u: string) => {
			if (String(u).startsWith('http://10.0.0.2:18450/')) return new Response('{}', { status: 200 })
			throw new Error('ECONNREFUSED')
		})
		vi.stubGlobal('fetch', fetch)
		const g = await load()
		expect(await g.gateBase()).toBe('http://10.0.0.2:18450')
		expect(fetch.mock.calls.map((c) => c[0])).toEqual(['http://127.0.0.1:18444/health', 'http://10.0.0.2:18450/health'])
		expect(await g.gateBase()).toBe('http://10.0.0.2:18450')
		expect(fetch).toHaveBeenCalledTimes(2)
		g.forgetGate()
		await g.gateBase()
		expect(fetch).toHaveBeenCalledTimes(4)
		expect(g.gateHeaders()).toEqual({ authorization: `Bearer ${'x'.repeat(64)}` })
		fs.rmSync(dir, { recursive: true, force: true })
	})

	it('관문 주소만 토큰을 받는다', async () => {
		const g = await load()
		expect(g.isGateUrl('http://10.0.0.2:18450/gpu1/v1/chat/completions')).toBe(true)
		expect(g.isGateUrl('http://127.0.0.1:18444/image/health')).toBe(true)
		expect(g.isGateUrl('http://127.0.0.1:18091/v1/models')).toBe(false)
		expect(g.isGateUrl('https://example.com/')).toBe(false)
		expect(g.isGateUrl('not a url')).toBe(false)
	})
})
