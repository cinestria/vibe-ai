import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { hostCfg } from './machine'

/**
 * 모델 관문(gpu1 `gate/vibe-gate.mjs`)에 닿는 길 — 웹 앱의 LLM · 그림 · 검색 요청이 ssh 터널 대신 이 주소 하나로 간다.
 *
 * [WHY 2026-12-12] 사용자 «LLM 호출·검사를 앱으로 만들어 gpu1 에 · ssh 터널을 걷자». 서비스마다 웹 앱이 연 ssh 터널은 웹 앱을
 *   다시 띄우면 같이 죽어 몇 초씩 «fetch failed»가 났다. 관문은 gpu1 에 늘 떠 있고, 맥에서 닿는 길은 셋을 차례로 본다:
 *   ① 맥 중계 18444(연결마다 WireGuard → 끊기면 ssh 터널) ② WireGuard 바로 <gpu1 wg>:18450 ③ ssh 터널 127.0.0.1:18451(없으면 연다 ·
 *   웹 앱과 떼어 띄워 웹 앱이 다시 떠도 산다). 토큰 파일(~/.config/vibe-ai/gate-token)이 없으면 관문을 쓰지 않는다(예전 길).
 */
const TUNNEL = 'http://127.0.0.1:18451'
/** 관문 후보 — 맥 중계 · WireGuard 바로(gpu1 주소 = ~/.config/vibe-ai/machine.json) · ssh 터널. */
export const gateCandidates = (): string[] => ['http://127.0.0.1:18444', `http://${hostCfg('gpu1').wg}:18450`, TUNNEL]
const FRESH_MS = 30_000

export function gateTokenFile(): string {
	return process.env.VIBE_AI_GATE_TOKEN_FILE || path.join(os.homedir(), '.config/vibe-ai/gate-token')
}

let tok: { at: number; v: string } | null = null
export function gateToken(): string {
	if (tok && Date.now() - tok.at < 60_000) return tok.v
	let v = ''
	try {
		v = fs.readFileSync(gateTokenFile(), 'utf8').trim()
	} catch {
		v = ''
	}
	tok = { at: Date.now(), v }
	return v
}

const origins = () => new Set(gateCandidates().map((u) => new URL(u).origin))
/** 관문 주소면 토큰 머리를 붙여야 한다(svcFetch). */
export function isGateUrl(u: string): boolean {
	try {
		return origins().has(new URL(u).origin)
	} catch {
		return false
	}
}

async function healthy(base: string, ms = 1500): Promise<boolean> {
	try {
		return (await fetch(base + '/health', { signal: AbortSignal.timeout(ms) })).ok
	} catch {
		return false
	}
}

function openTunnel() {
	// 웹 앱과 떼어 띄운다(detached · unref) — 웹 앱을 다시 띄워도 터널은 산다. 포트를 이미 누가 쥐었으면 ExitOnForwardFailure 로 곧 죽는다.
	const p = spawn(
		'ssh',
		['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
			'-L', '18451:127.0.0.1:18450', hostCfg('gpu1').ssh],
		{ detached: true, stdio: 'ignore' }
	)
	p.unref()
}

let cache: { at: number; base: string | null } | null = null
let finding: Promise<string | null> | null = null

/** 닿는 관문 주소(끝 / 없음). 토큰이 없거나 셋 다 안 닿으면 null — 호출자는 예전 길로 간다. */
export async function gateBase(): Promise<string | null> {
	if (!gateToken()) return null
	if (cache && Date.now() - cache.at < FRESH_MS) return cache.base
	finding ??= (async () => {
		for (const c of gateCandidates()) {
			if (c === TUNNEL && !(await healthy(c, 800))) {
				openTunnel()
				for (let i = 0; i < 20; i++) {
					await new Promise((r) => setTimeout(r, 500))
					if (await healthy(c, 800)) return c
				}
				continue
			}
			if (await healthy(c)) return c
		}
		return null
	})().finally(() => (finding = null))
	const base = await finding
	cache = { at: Date.now(), base }
	return base
}

/** 요청이 실패하면 다음 번에 길을 다시 고른다. */
export function forgetGate() {
	cache = null
}

export function gateHeaders(): Record<string, string> {
	const t = gateToken()
	return t ? { authorization: `Bearer ${t}` } : {}
}

// [WHY 2026-12-18] 관문 경로가 정해져 있지 않은 서비스(나노 — machine.json 에 hosts.gpu2.nano 가 생긴 뒤 hosts/gate-install 을 다시 돌려야
//   경로 /nano 가 생긴다) — 관문 /health 의 hosts 목록(토큰 없이 읽힌다)에 그 경로가 있는지 본다. 없으면 호출자는 예전 길(ssh 터널)로.
//   이걸 안 보면 관문은 /nano 에 404 를 주고, 앱은 «뜨는 중»으로 알고 10분을 기다렸다.
const routeCache = new Map<string, { at: number; has: boolean }>()
export async function gateHasRoute(base: string, route: string): Promise<boolean> {
	const key = `${base} ${route}`
	const c = routeCache.get(key)
	if (c && Date.now() - c.at < FRESH_MS) return c.has
	let has = false
	try {
		const j = (await (await fetch(base + '/health', { signal: AbortSignal.timeout(3_000) })).json()) as { hosts?: Record<string, unknown> }
		has = !!j.hosts && Object.hasOwn(j.hosts, route)
	} catch {
		has = false
	}
	routeCache.set(key, { at: Date.now(), has })
	return has
}
