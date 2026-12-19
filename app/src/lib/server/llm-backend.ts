import { execFile, spawn, type ChildProcess } from 'child_process'
import path from 'path'
import { dev } from '$app/env'
import * as env from '$app/env/private' // [WHY 2026-12-11] SvelteKit 3 — 선언 = src/env.ts
import { forgetGate, gateBase, gateHasRoute, gateHeaders, isGateUrl } from './gate'
import { loadHostBudget } from './host-budget'
import { toolHome } from './target'
import { GPU_HOSTS, hostCfg, hostId, hostLabel, machine, type GpuHost } from './machine'

/**
 * gpu1 의 로컬 서비스 두 개에 닿는 길 — 스튜디오 서버가 서비스마다 ssh 터널을 직접 연다.
 *   · LLM = Basalt(Qwen4-35B-A3B NVFP4) 127.0.0.1:8091 → 맥 18091
 *   · 웹 검색 = SearXNG 127.0.0.1:8888 → 맥 18888 (gpu1 LLM 의 `web_search` 도구 · `#lib/server/llm-tools`)
 *
 * [WHY 2026-12-06] 사용자: 「스튜디오에 gpu1와 대화하는 페이지」. 서비스는 gpu1 의 127.0.0.1 에만 열려 있고
 *   (밖으로 열면 아무나 쓴다), gpu1 은 cloudflared 터널 뒤라 맥에서 닿는 길은 ssh 뿐이다.
 * [WHY 2026-12-06] 런타임 ollama → Basalt(사용자: 「basalt 로 변경 · ollama 는 내려줘 · 이미지 입력」).
 *   같은 Qwen4 에서 디코드 ~2.3배 · 프롬프트 처리 ~2.7배 빠르고, 저장소 실전 7과제는 Q8 과 같은 7/7 을 절반 시간에 풀었다.
 *   API = OpenAI 호환 `/v1/chat/completions`(SSE).
 * [WHY 2026-12-06] SearXNG(사용자: 「인터넷을 활용」 → 「SearXNG 도 같이」) — Basalt 는 도구를 «부를» 줄만 알고 실행은 클라이언트 몫이다
 *   (OpenAI 호스티드 `web_search` 는 Basalt 가 버린다). 검색 키·비용 없이 쓰려고 gpu1 에 자체 설치(홈 venv — docker 는 sudo 필요).
 * 🔴 Vercel 배포본에는 ssh 도 cloudflared 도 없다 ⇒ 주소를 env 로 받는다: `GPU1_LLM_URL` · `IMAGE_URL` · `SEARX_URL`
 *   (Cloudflare Tunnel 공개 주소, 앞에 Cloudflare Access) + 서비스 토큰 `ACCESS_CLIENT_ID` · `ACCESS_CLIENT_SECRET`.
 *   주소가 없으면 dev 에서는 ssh 터널, 배포본에서는 이유를 담아 503 으로 실패한다(빈 응답으로 넘기지 않는다).
 * [WHY 2026-12-09] 사용자 «웹에 올리고 싶다 → gpu1 기능부터 되게». 서비스는 여전히 gpu1 127.0.0.1 에만 열고, 밖에서 닿는 길은
 *   cloudflared 가 Access(서비스 토큰 정책) 뒤로만 낸다 ⇒ 토큰 없는 요청은 Cloudflare 에서 403 으로 끝나 gpu1 에 닿지 않는다.
 *   gpu1 에 보내는 요청은 전부 `svcFetch` 를 거친다 — 헤더를 빠뜨린 호출 하나가 «배포본에서만 403» 이 된다.
 *   배포본은 ssh 로 서비스를 띄우지 못한다 ⇒ gpu1 에서는 셋 다 systemd 사용자 서비스(`hosts/gpu1-services-install`)로 상시 실행한다.
 * 🔑 서비스 실행·인자(Basalt `--resident-budget-gib 4` · `--lazy --idle-unload 300` 등)의 정본 = `hosts/gpu1-services-install`
 *   (systemd 사용자 서비스 `<hosts.gpu1.units>-{basalt,image,searxng}` — ~/.config/vibe-ai/machine.json). dev 터널이 닿지 않으면 그 유닛을 `start` 한 번 부른다.
 *   살아 있는지는 프로세스 이름이 아니라 HTTP 로 본다(`pgrep -f <패턴>` 은 그 패턴을 담은 ssh 명령줄 자신에 걸린다).
 *   설치 위치: Basalt `~/basalt/basalt-v0.7.2-linux-arm64` + 팩 `~/basalt-models/` · SearXNG `~/searxng`(git) + `~/searxng-venv`
 *   + 설정 `~/searxng-settings.yml`(json 형식 켬 · limiter 끔 · 127.0.0.1:8888).
 * [WHY 2026-12-09] 사용자 «gpu2에도 Qwen4 를 설치해서 … · 실측 반영». LLM 은 여러 호스트(gpu1 · gpu2 …)에 같은 Basalt 가 있다
 *   (인자 정본 `hosts/lib/basalt-args.sh` · gpu2 설치 `hosts/gpu2-llm-install` · 맥 터널 18095). 요청마다 `llmBase()` 가 고른다 — `pickLlm` 주석.
 *   배포본은 주소 env(`GPU1_LLM_URL` · `GPU2_LLM_URL`)가 있는 호스트만 후보다.
 * [WHY 2026-12-10] 사용자 «예비호스트로 연결은 해놔» — 맥 예비(`hosts/mac-llm` · oMLX Qwen4 MLX 3bit(12-11 · 전엔 llama-server IQ3_XXS) · 127.0.0.1:18096 · 문맥 64K)가
 *   세 번째 호스트다. 올라가 있는 동안 맥 전체 메모리 34.7/36GB(실측) ⇒ 자동 배분(`pickLlm`)은 절대 고르지 않는다 — 사람이 고를 때만.
 *   'mac' 분기는 SERVICES·ssh 터널·잡 대기열 예산을 타지 않는다: `hosts/mac-llm start`(멱등) 후 127.0.0.1:18096 에 직접 붙는다.
 * [WHY 2026-12-12] 모델 관문(gpu1 `gate/vibe-gate.mjs` · `./gate`) — 주소 env 가 없고 관문 토큰이 있으면 서비스마다 ssh 터널을 열지 않고
 *   관문/<이름>(gpu1 · gpu2 · image · searx)으로 간다. 관문은 gpu1 에 늘 떠 있어 웹 앱을 다시 띄워도 길이 끊기지 않는다.
 *   관문이 안 닿으면 예전 길(ssh 터널). 관문 주소에는 `svcFetch` 가 토큰 머리를 붙인다.
 */
export const MODEL_ALIAS = 'qwen4-35b-a3b'
/** 나노를 새로 띄울 때 그 호스트에 있어야 할 모델 자리(GB) — 무게 52GiB + KV · 활성화 여유. */
// [WHY 2026-12-19] 사용자 «미스트랄5 나노가 80기가나 필요해?» → «70으로 낮추고». 80 은 vLLM 때(KV 를 미리 다 잡아 늘 75GiB)의 값이었다.
//   Basalt 실측 = 떠서 도는 동안 약 62~64GB(GPU 57.7GiB + 램 약 6GB) · 91만 토큰을 읽는 최악에 +14GB. 70 = 상주 + 수십만 토큰 읽기 여유.
export const NANO_NEED_GB = 70

export class LlmUnavailable extends Error {}

/** Cloudflare Access 서비스 토큰 헤더 — 둘 중 하나만 있으면 설정 실수다(조용히 헤더 없이 보내 403 을 맞지 않게 사유를 띄운다). */
function accessHeaders(): Record<string, string> {
	const id = env.ACCESS_CLIENT_ID
	const secret = env.ACCESS_CLIENT_SECRET
	if (!id && !secret) return {}
	if (!id || !secret) throw new LlmUnavailable('ACCESS_CLIENT_ID · ACCESS_CLIENT_SECRET 은 둘 다 줘야 한다')
	return { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret }
}

/** gpu1 서비스로 가는 fetch — Access 헤더를 붙인다(ssh 터널 주소에도 붙지만 127.0.0.1 서비스는 무시한다). */
export function svcFetch(url: string, init: RequestInit = {}): Promise<Response> {
	const h = new Headers(init.headers)
	for (const [k, v] of Object.entries(accessHeaders())) h.set(k, v)
	if (isGateUrl(url)) for (const [k, v] of Object.entries(gateHeaders())) h.set(k, v)
	// [WHY] redirect: 'manual' — 토큰이 틀리면 Access 는 로그인 페이지로 302 를 준다. 따라가면 HTML 200 을 «응답»으로 읽는다.
	return fetch(url, { ...init, headers: h, redirect: 'manual' }).then((r) => {
		if (r.status >= 300 && r.status < 400) throw new LlmUnavailable(`${hostLabel('gpu1')} 주소가 Cloudflare Access 로그인으로 넘어갔다(${r.status}) — 서비스 토큰을 확인하라`)
		if (r.status === 403 && r.headers.get('cf-ray') && !r.headers.get('content-type')?.includes('json'))
			throw new LlmUnavailable('Cloudflare Access 가 거부했다(403) — 서비스 토큰·정책을 확인하라')
		return r
	})
}

type Service = {
	label: string
	/** 서비스가 사는 호스트(역할 이름) — ssh 별칭·유닛·관문 경로는 ~/.config/vibe-ai/machine.json 에서(`./machine`) */
	host: GpuHost
	localPort: number
	remotePort: number
	health: string
	envUrl: 'GPU1_LLM_URL' | 'GPU2_LLM_URL' | 'NANO_LLM_URL' | 'NANO_GPU1_LLM_URL' | 'IMAGE_URL' | 'SEARX_URL' // src/env.ts 에 선언된 이름
	/** 꺼져 있을 때 띄우는 systemd 사용자 유닛의 꼬리 — 유닛 = <machine.json hosts.<host>.units>-<unit> (`hosts/gpu1-services-install` · `hosts/gpu2-llm-install` 이 설치). */
	unit: 'basalt' | 'image' | 'searxng' | 'nano'
	/** 관문 경로 — 'host' = 그 호스트의 gate_route(machine.json) · 나머지는 고정 이름(hosts/gate-install 의 GATE_HOSTS) */
	gate: 'host' | 'image' | 'searx' | 'nano' | 'nano-gpu1'
	/** 유닛이 없을 때 알려 줄 설치기(hosts/<이것>) — 없으면 호스트의 기본 설치기 */
	installer?: string
	/** 유닛을 띄운 뒤 응답을 기다리는 상한 — 없으면 30초(Basalt 는 --lazy 라 API 가 몇 초면 선다) */
	startWaitMs?: number
	/** 띄우기 전에 그 호스트에 있어야 하는 모델 자리(GB · 호스트 예산 agentRoomGb) — 없으면 보지 않는다 */
	needGb?: number
}

const SERVICES = {
	llm: {
		label: 'Basalt',
		host: 'gpu1',
		localPort: 18091,
		remotePort: 8091,
		health: '/health',
		envUrl: 'GPU1_LLM_URL',
		unit: 'basalt',
		gate: 'host'
	},
	// [WHY 2026-12-09] gpu2 의 같은 Basalt(`hosts/gpu2-llm-install`) — 두 번째 LLM 호스트.
	llmGpu2: {
		label: 'Basalt', // 화면 이름은 where() 가 hostLabel 로 앞에 붙인다
		host: 'gpu2',
		localPort: 18095,
		remotePort: 8091,
		health: '/health',
		envUrl: 'GPU2_LLM_URL',
		unit: 'basalt',
		gate: 'host'
	},
	// [WHY 2026-12-09] 사용자 «Qwen-Image 2.1 을 gpu1 에 올려 스튜디오에서» — 이미지 생성·편집 서버(hosts/image/qwen-image-server.py,
	//   gpu1 에는 hosts/image-sync 가 ~/qwen-image/server.py 로 복사). 가중치 32.5GB 는 첫 요청에 올리고 유휴 5분 뒤 내린다.
	image: {
		label: 'Qwen-Image',
		host: 'gpu1',
		localPort: 18093,
		remotePort: 8093,
		health: '/health',
		envUrl: 'IMAGE_URL',
		unit: 'image',
		gate: 'image'
	},
	// [WHY 2026-12-18] 사용자 «Code 와 챗에서 Qwen4 말고 미스트랄5 나노 선택해서 추론» — gpu2 의 나노 서비스(`hosts/nano-install`).
	//   무게가 커서(52GiB) 유닛을 필요할 때 띄우고 유휴 타이머(<units>-nano-idle)가 내린다. 띄우기 전에 그 호스트의 모델 자리(needGb)를
	//   본다 — 모른 채 올리면 잡이 OOM 으로 죽는다.
	// [WHY 2026-12-19] 사용자 «Basalt 0.9 … 옮겨 줘» — vLLM 포크에서 Basalt 0.9.0 으로. 뜨는 데 약 14초(vLLM 약 2분) ⇒ 기다림 2분.
	nano: {
		label: '미스트랄 5 나노',
		host: 'gpu2',
		localPort: 18097,
		remotePort: 8095,
		health: '/health',
		envUrl: 'NANO_LLM_URL',
		unit: 'nano',
		gate: 'nano',
		installer: 'nano-install gpu2',
		startWaitMs: 120_000,
		needGb: NANO_NEED_GB
	},
	// [WHY 2026-12-19] 사용자 «스피키에도 나노 설치해줘» — gpu1 의 나노(같은 설치기 · hosts/nano-install gpu1). 관문과 같은 상자라
	//   관문 경로 nano-gpu1 → 127.0.0.1:8095. gpu2 의 경로 이름(nano)은 예전 그대로 둔다(고정 판의 옛 실행기가 그 이름으로 찾는다).
	nanoGpu1: {
		label: '미스트랄 5 나노',
		host: 'gpu1',
		localPort: 18098,
		remotePort: 8095,
		health: '/health',
		envUrl: 'NANO_GPU1_LLM_URL',
		unit: 'nano',
		gate: 'nano-gpu1',
		installer: 'nano-install gpu1',
		startWaitMs: 120_000,
		needGb: NANO_NEED_GB
	},
	searx: {
		label: 'SearXNG',
		host: 'gpu1',
		localPort: 18888,
		remotePort: 8888,
		health: '/healthz',
		envUrl: 'SEARX_URL',
		unit: 'searxng',
		gate: 'searx'
	}
} satisfies Record<string, Service>

type Key = keyof typeof SERVICES

/** 바깥 이름 — 유닛 · 관문 경로 · ssh 별칭 · 화면 이름(~/.config/vibe-ai/machine.json). */
const unitOf = (s: Service) => `${hostCfg(s.host).units}-${s.unit}`
const routeOf = (s: Service) => (s.gate === 'host' ? hostCfg(s.host).gate_route : s.gate)
const sshOf = (s: Service) => hostCfg(s.host).ssh
const where = (s: Service) => `${hostLabel(s.host)} ${s.label}`

// [WHY 2026-12-06] 터널 왕복 = 한 번에 ~0.6초(cloudflared, 실측). 요청마다 «살아 있나» 확인을 먼저 보내면 그만큼 늦다.
//   최근 30초 안에 닿았으면 확인을 건너뛰고, 실제 요청이 실패하면 `forgetReachable` 후 다시 연다.
const FRESH_MS = 30_000
type State = { okAt: number; tunnel: ChildProcess | null; tunnelErr: string; opening: Promise<string> | null }
const state: Record<Key, State> = {
	llm: { okAt: 0, tunnel: null, tunnelErr: '', opening: null },
	llmGpu2: { okAt: 0, tunnel: null, tunnelErr: '', opening: null },
	nano: { okAt: 0, tunnel: null, tunnelErr: '', opening: null },
	nanoGpu1: { okAt: 0, tunnel: null, tunnelErr: '', opening: null },
	searx: { okAt: 0, tunnel: null, tunnelErr: '', opening: null },
	image: { okAt: 0, tunnel: null, tunnelErr: '', opening: null }
}

export function markReachable(k: Key = 'llm') {
	state[k].okAt = Date.now()
}
/** 실패 뒤 «다시 확인». 'llm' = LLM 호스트 전부(소비자는 어느 호스트로 갔는지 모른다 — 다음 고르기가 상태를 새로 읽는다). */
export function forgetReachable(k: Key = 'llm') {
	for (const x of k === 'llm' ? [...LLM_KEYS, 'nano' as const, 'nanoGpu1' as const] : [k]) state[x].okAt = 0
	forgetGate()
	if (k === 'llm') statusCache.clear()
}

function baseUrl(k: Key): string | null {
	// [WHY 2026-12-06] 옛 변수 이름은 ollama 를 가리켰다 — 남아 있으면 조용히 무시하지 않고 사유를 띄운다(개명 규칙 §3).
	if (k === 'llm' && env.OLLAMA_URL) throw new LlmUnavailable('OLLAMA_URL 은 폐기됐다 — Basalt 주소를 GPU1_LLM_URL 로 줘라')
	const s = SERVICES[k]
	const u = env[s.envUrl]
	if (u) return u.replace(/\/$/, '')
	return dev ? `http://127.0.0.1:${s.localPort}` : null
}

async function ping(k: Key, base: string, ms = 2500): Promise<boolean> {
	try {
		const r = await svcFetch(base + SERVICES[k].health, { signal: AbortSignal.timeout(ms) })
		return r.ok
	} catch (e) {
		// 토큰·정책 문제는 «꺼져 있다»가 아니다 — 사유를 그대로 올린다.
		if (e instanceof LlmUnavailable) throw e
		return false
	}
}

function openTunnel(k: Key) {
	const st = state[k]
	if (st.tunnel && st.tunnel.exitCode === null && !st.tunnel.killed) return
	st.tunnelErr = ''
	// [WHY] ExitOnForwardFailure — 포트를 못 잡으면 조용히 «연결만 된» ssh 가 남지 않게 죽는다.
	//   ControlMaster 를 쓰지 않는다: 다중화 클라이언트로 붙으면 포워딩이 마스터 수명에 묶여 엉뚱한 때 끊긴다.
	//   서비스마다 따로 연다 — 한 ssh 에 둘을 묶으면 한쪽 포트가 막힐 때 다른 쪽까지 같이 죽는다.
	const { localPort, remotePort } = SERVICES[k]
	const p = spawn(
		'ssh',
		[
			'-N',
			'-o', 'BatchMode=yes',
			'-o', 'ExitOnForwardFailure=yes',
			'-o', 'ServerAliveInterval=15',
			'-o', 'ServerAliveCountMax=4',
			'-o', 'ControlMaster=no',
			'-o', 'ControlPath=none',
			'-L', `${localPort}:127.0.0.1:${remotePort}`,
			sshOf(SERVICES[k])
		],
		{ stdio: ['ignore', 'ignore', 'pipe'] }
	)
	p.stderr?.on('data', (b) => (st.tunnelErr = (st.tunnelErr + String(b)).slice(-500)))
	p.on('exit', () => {
		if (st.tunnel === p) st.tunnel = null
	})
	st.tunnel = p
}

function sshRun(host: string, cmd: string, timeoutMs = 30_000): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, cmd], { timeout: timeoutMs }, (err, out, errOut) =>
			err ? reject(new Error(`${err.message} ${errOut}`.trim())) : resolve(out)
		)
	})
}

/** gpu1 에 서비스가 없으면 띄운다(멱등 — health 가 받으면 아무것도 안 한다). */
async function ensureRemote(k: Key) {
	const s: Service = SERVICES[k]
	await sshRun(
		sshOf(s),
		`curl -sf -m 3 127.0.0.1:${s.remotePort}${s.health} >/dev/null || systemctl --user start ${unitOf(s)} || ` +
			`{ echo '${unitOf(s)} 없음 — 맥에서 hosts/${s.installer ?? (s.host === 'gpu2' ? 'gpu2-llm-install' : 'gpu1-services-install')}' >&2; exit 1; } ; sleep 2`
	)
}

/** 띄우기 전 자리 확인(needGb 가 있는 서비스만) — 호스트 예산의 모델 자리(agentRoomGb)가 모자라면 사유를 담아 실패. 예산을 못 읽어도 실패. */
async function assertRoom(k: Key) {
	const s: Service = SERVICES[k]
	if (!s.needGb) return
	// 이미 떠 있거나 뜨는 중이면(다른 요청이 띄웠다) 자리는 이미 그 몫을 쓰고 있다 — 다시 재면 제 몫 때문에 «자리 없음»이 된다.
	const st = (await sshRun(sshOf(s), `systemctl --user is-active ${unitOf(s)} || true`).catch(() => '')).trim()
	if (st === 'active' || st === 'activating') return
	let room: number | undefined
	try {
		room = (await schedFreeGb()).get(s.host)
	} catch (e) {
		throw new LlmUnavailable(`${where(s)} 를 올릴지 못 정했다 — 호스트 예산을 못 읽었다(${(e as Error).message})`)
	}
	if (room === undefined || room < s.needGb)
		throw new LlmUnavailable(
			`${where(s)} 를 올릴 자리가 없다 — 필요 ${s.needGb}GB · ${hostLabel(s.host)} 여유 ${room === undefined ? '?' : room.toFixed(1)}GB(잡 · Basalt 가 메모리를 쓰는 중)`
		)
}

async function waitUp(k: Key, base: string, totalMs: number, bailOnTunnelErr = true): Promise<boolean> {
	const st = state[k]
	const until = Date.now() + totalMs
	while (Date.now() < until) {
		if (await ping(k, base)) return true
		if (bailOnTunnelErr && st.tunnel === null && st.tunnelErr) return false
		await new Promise((r) => setTimeout(r, 500))
	}
	return false
}

/** 관문 길 — 닿으면 관문/<이름>. 서비스가 꺼져 있으면(관문은 닿는데 윗단이 안 받음) 유닛을 한 번 띄우고 다시 본다. */
async function gateServiceBase(k: Key, gate: string): Promise<string> {
	const s = SERVICES[k]
	const st = state[k]
	const base = `${gate}/${routeOf(s)}`
	if (Date.now() - st.okAt < FRESH_MS) return base
	if (await ping(k, base, 2500)) {
		markReachable(k)
		return base
	}
	if (!st.opening) {
		st.opening = (async () => {
			await assertRoom(k)
			await ensureRemote(k)
			if (await waitUp(k, base, (s as Service).startWaitMs ?? 30_000, false)) {
				markReachable(k)
				return base
			}
			forgetGate()
			throw new LlmUnavailable(`관문(${gate})으로 ${where(s)} 에 닿지 못했다 — ${hostLabel(s.host)} 의 ${unitOf(s)} · ${hostLabel('gpu1')} 의 ${machine().unit_prefix}-vibe-gate 를 확인하라`)
		})().finally(() => (st.opening = null))
	}
	return st.opening
}

/** 서비스에 닿는 주소를 돌려준다. 못 닿으면 이유를 담아 LlmUnavailable. 동시 요청은 한 번의 여는 시도를 나눠 쓴다. */
async function serviceBase(k: Key): Promise<string> {
	const s = SERVICES[k]
	const st = state[k]
	if (!env[s.envUrl] && !(k === 'llm' && env.OLLAMA_URL)) {
		const gate = await gateBase()
		// 고정 경로(나노)는 관문에 그 경로가 있을 때만 — 아직 hosts/gate-install 을 안 돌렸으면 예전 길(터널)로
		if (gate && (!isNanoKey(k) || (await gateHasRoute(gate, routeOf(SERVICES[k]))))) return gateServiceBase(k, gate)
	}
	const base = baseUrl(k)
	if (!base) throw new LlmUnavailable(`${where(s)} 주소(${s.envUrl})가 없다 — 배포본은 ssh 터널을 못 연다`)
	if (Date.now() - st.okAt < FRESH_MS) return base
	if (await ping(k, base, 1500)) {
		markReachable(k)
		return base
	}
	// 주소를 받은 경우(배포본·터널) 서비스는 gpu1 systemd 가 띄운다 — 여기서 할 수 있는 건 사유를 알리는 것뿐이다.
	if (env[s.envUrl]) throw new LlmUnavailable(`${s.envUrl}(${base}) 이 응답하지 않는다 — ${hostLabel(s.host)} 의 systemd 서비스를 확인하라`)
	if (!st.opening) {
		st.opening = (async () => {
			openTunnel(k)
			// cloudflared 터널 연결 ~3초 + 여유
			if (await waitUp(k, base, 12_000)) {
				markReachable(k)
				return base
			}
			// 서비스가 꺼져 있을 수 있다(재부팅 뒤) → 한 번 띄우고 다시 본다(Basalt 는 --lazy 라 API 가 몇 초면 선다).
			// [WHY 2026-12-06] 터널을 «못 열었을» 때도 띄운다: 포트를 이미 쥔 쪽이 같은 곳으로 가는 터널일 수 있다
			//   (HMR 이 모듈을 다시 읽으면 옛 ssh 자식이 포트를 쥔 채 남는다 · 개발 서버 두 개). 그때 기동을 건너뛰면
			//   서비스가 꺼진 동안엔 영영 못 닿는다(실측). 진짜 남의 포트면 아래 waitUp 이 실패하고 ssh 사유가 그대로 뜬다.
			await assertRoom(k)
			await ensureRemote(k)
			if (await waitUp(k, base, (s as Service).startWaitMs ?? 30_000, false)) {
				markReachable(k)
				return base
			}
			throw new LlmUnavailable(`${where(s)} 에 닿지 못했다${st.tunnelErr ? ` — ssh: ${st.tunnelErr.trim()}` : ''}`)
		})().finally(() => (st.opening = null))
	}
	return st.opening
}

export const searxBase = () => serviceBase('searx')
export const imageBase = () => serviceBase('image')

const modelsCache = new Map<string, { at: number; names: Set<string> }>()

/** 서버가 내놓은 모델 이름 — 주소마다 60초 캐시. 캐시에 없는 이름이면 다시 물어본다. */
export async function hasModel(base: string, name: string): Promise<boolean> {
	const c = modelsCache.get(base)
	if (c && Date.now() - c.at < 60_000 && c.names.has(name)) return true
	const r = await svcFetch(`${base}/v1/models`, { signal: AbortSignal.timeout(10_000) })
	if (!r.ok) throw new Error(`/v1/models → ${r.status}`)
	const j = await r.json()
	const names = new Set<string>((j.data ?? []).map((m: { id: string }) => m.id))
	modelsCache.set(base, { at: Date.now(), names })
	return names.has(name)
}

// ── LLM 호스트 배분 ───────────────────────────────────────────────────
// [WHY 2026-12-09] 사용자 «gpu2에도 Qwen4 를 설치해서 … · 실측 반영». 호스트들은 배치 잡(잡 대기열)과 메모리를 나눠 쓴다 —
//   Basalt 가 올라가면 ~44GB(실측 gpu2: 힙 19.8 + GPU 22.4). 잡 대기열은 올라간 몫을 GPU 실측으로 예산에서 빼지만(`gpuAppsGb`),
//   «올리기 전» 에는 모른다 ⇒ 내려가 있는 호스트를 새로 올리는 건 그 호스트의 잡 대기열 예산 여유가 LOAD_NEED_GB 이상일 때만.
//   고르는 순서:
//     ① 올라가 있고(올리는 중 포함) 노는 호스트 — 부하(Basalt `/v1/status` concurrency.running+queued + 방금 보낸 요청) 가 0
//     ② 올라간 호스트가 다 바쁘면, 여유가 되는 꺼진 호스트를 올린다(동시 작업마다 호스트 하나 — 첫 토큰이 ~20초 늦다)
//     ③ 그것도 없으면 올라간 호스트 중 부하가 가장 적은 곳(Basalt 는 한 호스트에서도 여러 요청을 같이 돌린다)
//     ④ 올라간 호스트가 없으면 여유가 가장 큰 호스트를 올린다 — 둘 다 LOAD_NEED_GB 미만이면 사유를 담아 실패
//   🔴 잡 대기열 예산을 못 읽으면 «꺼진 호스트를 올리는» 길만 막는다(실패) — 모른 채 올리면 OOM 으로 잡을 죽인다.
//   🔴 맥 예비(mac)는 여기에 없다 — 자동 배분은 gpu1 · gpu2 만 고른다(맥은 메모리 34.7/36GB 예비 — 사람이 고를 때만 · pickHost 의 'mac' 분기).
export const LLM_KEYS = ['llm', 'llmGpu2'] as const satisfies readonly Key[]
type LlmKey = (typeof LLM_KEYS)[number]
/** Basalt 한 벌이 올라갈 때 필요한 잡 대기열 예산 여유(GB) — 실측 ~44 + 대화 KV·여유. */
export const LOAD_NEED_GB = 50
const STATUS_TTL_MS = 3_000
const PENDING_MS = 5_000

export type LlmHostStatus = {
	key: LlmKey
	host: string
	reachable: boolean
	loaded: boolean
	loading: boolean
	running: number
	queued: number
	error?: string
}
const statusCache = new Map<LlmKey, { at: number; v: LlmHostStatus; base: string | null }>()
/** 고른 뒤 Basalt 상태에 아직 안 잡혔을 요청 — 같은 순간 두 요청이 같은 호스트로 몰리지 않게. */
const pending = new Map<LlmKey, number[]>()
/** 오래 사는 작업(로컬 에이전트 실행)이 쥔 호스트 — 도구를 돌리는 동안엔 Basalt 가 «놀고 있음» 으로 보이므로 따로 센다. */
const held = new Map<LlmKey, number>()
/** 대화(Chat chatId · Code 실행 id) → 마지막에 쓴 호스트. [WHY 2026-12-09] 사용자 «왠만하면 같은 호스트로 — 캐시 때문에».
 *  Basalt 의 접두 KV 캐시는 호스트마다 따로라, 대화의 다음 턴이 다른 호스트로 가면 앞 대화 전부를 다시 읽는다(실측 19K 토큰 ≈ 2.8초).
 *  스튜디오 프로세스 메모리에만 산다 — 재시작하면 첫 턴만 다시 고른다(그 뒤로 다시 붙는다). */
const sticky = new Map<string, { key: LlmKey; at: number }>()
const STICKY_MS = 6 * 3600_000
const STICKY_MAX = 2000
function stickyGet(session: string | undefined): LlmKey | undefined {
	if (!session) return undefined
	const e = sticky.get(session)
	if (!e || Date.now() - e.at > STICKY_MS) return undefined
	return e.key
}
function stickySet(session: string | undefined, key: LlmKey) {
	if (!session) return
	sticky.delete(session) // 삽입 순서 = 오래된 순 — 넘치면 맨 앞부터 버린다
	sticky.set(session, { key, at: Date.now() })
	while (sticky.size > STICKY_MAX) sticky.delete(sticky.keys().next().value!)
}

function candidates(): LlmKey[] {
	// 배분본(dev 아님)은 주소 env 가 있는 호스트만 — 둘 다 없으면 serviceBase 가 사유를 띄운다(gpu1 쪽).
	const ks = LLM_KEYS.filter((k) => dev || env[SERVICES[k].envUrl])
	return ks.length ? ks : ['llm']
}

async function hostStatus(k: LlmKey, fresh = false): Promise<{ v: LlmHostStatus; base: string | null }> {
	const c = statusCache.get(k)
	if (!fresh && c && Date.now() - c.at < STATUS_TTL_MS) return c
	const host = SERVICES[k].host
	let out: { v: LlmHostStatus; base: string | null }
	try {
		const base = await serviceBase(k)
		const r = await svcFetch(`${base}/v1/status`, { signal: AbortSignal.timeout(5_000) })
		if (!r.ok) throw new Error(`/v1/status → ${r.status}`)
		const j = await r.json()
		const cc = j.concurrency ?? {}
		out = {
			base,
			v: { key: k, host, reachable: true, loaded: j.loaded === true, loading: j.loading === true, running: cc.running ?? 0, queued: cc.queued ?? 0 }
		}
	} catch (e) {
		if (e instanceof LlmUnavailable && /Access|토큰/.test(e.message)) throw e
		out = { base: null, v: { key: k, host, reachable: false, loaded: false, loading: false, running: 0, queued: 0, error: (e as Error).message } }
	}
	statusCache.set(k, { at: Date.now(), ...out })
	return out
}

/** 그 호스트의 주소(고르지 않는다) — 상태 화면용. */
export const llmBaseOf = (k: LlmKey) => serviceBase(k)

export async function llmStatuses(): Promise<LlmHostStatus[]> {
	return Promise.all(candidates().map(async (k) => (await hostStatus(k, true)).v))
}

function pendingCount(k: LlmKey): number {
	const now = Date.now()
	const xs = (pending.get(k) ?? []).filter((t) => now - t < PENDING_MS)
	pending.set(k, xs)
	return xs.length + (held.get(k) ?? 0)
}

let schedCache: { at: number; free: Map<string, number> } | null = null
async function schedFreeGb(): Promise<Map<string, number>> {
	if (schedCache && Date.now() - schedCache.at < 15_000) return schedCache.free
	// [WHY 2026-12-11] vibe-ai — 예산은 대상 설정 host_budget 어댑터(host-budget.ts). 예산을 두지 않는 대상 = 모든 호스트 여유 무한.
	const hosts = await loadHostBudget()
	const free = hosts
		? new Map(hosts.map((h) => [h.host, h.agentRoomGb])) // [WHY 2026-12-17] 에이전트 예약은 모델 몫 — 잡 여유(freeGb)가 아니라 모델 자리로 판단한다
		: new Map(candidates().map((k) => [SERVICES[k].host, Infinity]))
	schedCache = { at: Date.now(), free }
	return schedCache.free
}

/** 순수 판단(테스트 대상) — 후보 상태 · 예산 여유로 호스트 하나를 고른다. 못 고르면 사유 문자열. */
export function pickLlm(
	sts: (LlmHostStatus & { pending: number })[],
	free: Map<string, number> | null,
	schedErr = '',
	prefer?: LlmKey
): { key: LlmKey } | { error: string } {
	const up = sts.filter((s) => s.reachable)
	if (!up.length) return { error: `LLM 호스트에 닿지 못했다 — ${sts.map((s) => `${s.host}: ${s.error ?? '?'}`).join(' · ')}` }
	const load = (s: (typeof sts)[number]) => s.running + s.queued + s.pending
	// 방금 요청을 보낸 꺼진 호스트는 «올리는 중» — 상태 캐시(3초)엔 아직 꺼진 걸로 남아 있다(실측: 1초 간격 두 요청이 둘 다 gpu1 로 갔다).
	const isHot = (s: (typeof sts)[number]) => s.loaded || s.loading || s.pending > 0
	// ⓪ 이 대화가 지난 턴에 쓴 호스트 — 아직 올라가 있으면 바빠도 그곳(Basalt 는 동시 요청을 묶어 처리하고, 옮기면 접두 캐시를 잃는다).
	//   놓는 경우 = 닿지 않음 · 내려감(5분 유휴로 내려가면 캐시도 이미 없다) · 대기열이 찼다(queued > 0 = 64칸이 다 찼다).
	const pref = prefer ? up.find((s) => s.key === prefer) : undefined
	if (pref && isHot(pref) && pref.queued === 0) return { key: pref.key }
	const hot = up.filter(isHot).sort((a, b) => load(a) - load(b))
	const cold = up.filter((s) => !isHot(s))
	const roomy = free ? cold.filter((s) => (free.get(s.host) ?? -Infinity) >= LOAD_NEED_GB).sort((a, b) => free.get(b.host)! - free.get(a.host)!) : []
	if (hot.length && load(hot[0]) === 0) return { key: hot[0].key } // ①
	if (roomy.length) return { key: roomy[0].key } // ② · ④
	if (hot.length) return { key: hot[0].key } // ③
	const why = free
		? cold.map((s) => `${s.host} 여유 ${(free.get(s.host) ?? NaN).toFixed(1)}GB`).join(' · ')
		: `잡 대기열 예산을 못 읽었다(${schedErr})`
	return { error: `Qwen4 를 올릴 자리가 없다 — 잡이 메모리를 쓰는 중(필요 ${LOAD_NEED_GB}GB · ${why})` }
}

// ── 미스트랄 5 나노(gpu2 vLLM) ──────────────────────────────────────────
// [WHY 2026-12-18] 사용자 «Code 와 챗에서 Qwen4 말고 미스트랄5 나노 선택» — 모델이 곧 서비스다: 나노를 고르면 호스트 배분(Basalt 풀)을
//   타지 않고 gpu2 의 나노 서비스로 간다. 머신 설정 hosts.gpu2.nano(설치 폴더)가 없으면 이 모델은 없다.
export const NANO_MODEL = 'mistral-5-nano'
/** 나노 서비스의 문맥 한도 — hosts/nano/nano-args.sh 의 NANO_MAX_LEN 과 같은 값 */
export const NANO_CTX = 1048576
export const isNanoModel = (m: unknown): boolean => m === NANO_MODEL
// [WHY 2026-12-19] 사용자 «스피키에도 나노 설치해줘» — 나노는 machine.json hosts.<호스트>.nano(설치 폴더)가 있는 상자마다 하나씩
//   (hosts/nano-install <호스트>). 자동이면 무게가 올라가 있는 곳 → 같은 대화가 쓰던 곳 → 자리가 넉넉한 곳 순으로 고른다.
const NANO_KEYS = { gpu1: 'nanoGpu1', gpu2: 'nano' } as const satisfies Record<GpuHost, Key>
const isNanoKey = (k: Key) => k === 'nano' || k === 'nanoGpu1'
/** 나노가 깔린 상자(역할 이름) — machine.json hosts.<호스트>.nano 가 있는 곳. */
export function nanoHosts(): GpuHost[] {
	try {
		return GPU_HOSTS.filter((h) => typeof hostCfg(h).nano === 'string' && !!hostCfg(h).nano)
	} catch {
		return []
	}
}
export const nanoEnabled = (): boolean => nanoHosts().length > 0
/** 순수 판단(시험 대상) — 나노를 고른 요청의 호스트 선택이 맞는지. hosts = 나노가 깔린 상자. 맞으면 null, 아니면 사유. */
export function nanoHostError(only: string, hosts: readonly string[]): string | null {
	if (!hosts.length) return '미스트랄 5 나노가 이 머신 묶음에 없다(machine.json hosts.<호스트>.nano · hosts/nano-install)'
	if (only !== 'auto' && !hosts.includes(only))
		return `미스트랄 5 나노는 ${hosts.map(hostLabel).join(' · ')} 에서만 돈다 — 작업 호스트를 자동이나 그중 하나로`
	return null
}
/** 나노에 닿는 주소 — 띄우지 않는다(관문 길이면 관문으로). */
async function nanoPeekBase(h: GpuHost): Promise<string | null> {
	const k = NANO_KEYS[h]
	let gate = env[SERVICES[k].envUrl] ? null : await gateBase()
	if (gate && !(await gateHasRoute(gate, routeOf(SERVICES[k])))) gate = null
	return gate ? `${gate}/${routeOf(SERVICES[k])}` : baseUrl(k)
}
/** 나노 상태 — down = 유닛이 꺼짐 · unloaded = 떠 있으나 무게를 내림(--idle-unload 뒤 유휴 타이머가 끄기 전) · loading · loaded.
 *  띄우지 않는다. 화면(«올라감»/«내려감» · 머신 상태 AI 모델 칸)과 자동 고르기용. */
export async function nanoStatus(h: GpuHost): Promise<'down' | 'unloaded' | 'loading' | 'loaded'> {
	if (!nanoHosts().includes(h)) return 'down'
	try {
		const base = await nanoPeekBase(h)
		if (!base) return 'down'
		const r = await svcFetch(base + '/health', { signal: AbortSignal.timeout(3_000) })
		if (!r.ok) return 'down'
		const j = (await r.json().catch(() => ({}))) as { loaded?: boolean; loading?: boolean }
		return j.loading ? 'loading' : j.loaded ? 'loaded' : 'unloaded'
	} catch {
		return 'down'
	}
}
/** 나노가 어느 상자에든 떠 있나(무게가 올라가 있거나 올리는 중). */
export async function nanoUp(): Promise<boolean> {
	const sts = await Promise.all(nanoHosts().map(nanoStatus))
	return sts.some((st) => st === 'loaded' || st === 'loading')
}
const nanoSticky = new Map<string, GpuHost>() // 대화(세션) → 나노 상자 — 같은 대화는 프롬프트 캐시가 있는 곳으로
/** 자동일 때 나노 상자 고르기 — 올라간 곳(같은 대화가 쓰던 곳 먼저) → 떠 있으나 무게만 내린 곳 → 모델 자리가 가장 넉넉한 곳. */
async function pickNanoHost(hosts: GpuHost[], session?: string): Promise<GpuHost> {
	if (hosts.length === 1) return hosts[0]
	const sts = await Promise.all(hosts.map(async (h) => ({ h, st: await nanoStatus(h) })))
	const prefer = session ? nanoSticky.get(session) : undefined
	const hot = sts.filter((x) => x.st === 'loaded' || x.st === 'loading')
	if (hot.length) return (hot.find((x) => x.h === prefer) ?? hot[0]).h
	const warm = sts.find((x) => x.st === 'unloaded')
	if (warm) return warm.h
	const free = await schedFreeGb().catch(() => new Map<string, number>())
	return [...hosts].sort((a, b) => (free.get(b) ?? -1) - (free.get(a) ?? -1))[0]
}
// [WHY 2026-12-19] 사용자 «머신에 미니(나노)가 없는데» — 머신 상태 «AI 모델» 칸에서 나노도 올리고 내린다.
//   올리기 = 요청 길과 같은 serviceBase(자리 needGb 확인 → 유닛 기동 → 응답 기다림). 유닛은 떠 있는데 무게만 내려간 동안이면
//   자리를 직접 본 뒤 /load. 내리기 = /unload — 무게가 내려가면 유휴 타이머(hosts/nano/nano-idle.sh)가 1분 안에 유닛을 끈다.
export async function nanoControl(h: GpuHost, action: 'load' | 'unload'): Promise<unknown> {
	const why = nanoHostError(h, nanoHosts())
	if (why) throw new LlmUnavailable(why)
	const k = NANO_KEYS[h]
	const st = await nanoStatus(h)
	if (action === 'unload') {
		if (st === 'down' || st === 'unloaded') return { ok: true, already: true }
		const base = await nanoPeekBase(h)
		const r = await svcFetch(`${base}/unload`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15_000) })
		state[k].okAt = 0
		if (!r.ok) throw new Error(`나노 unload 실패(${r.status})`)
		return r.json().catch(() => ({}))
	}
	if (st === 'loaded' || st === 'loading') return { ok: true, already: true }
	if (st === 'unloaded') {
		const need = SERVICES[k].needGb ?? 0
		const room = (await schedFreeGb()).get(h)
		if (room === undefined || room < need)
			throw new LlmUnavailable(`${where(SERVICES[k])} 를 올릴 자리가 없다 — 필요 ${need}GB · ${hostLabel(h)} 여유 ${room === undefined ? '?' : room.toFixed(1)}GB`)
		const base = await nanoPeekBase(h)
		const r = await svcFetch(`${base}/load`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(180_000) })
		if (!r.ok) throw new Error(`나노 load 실패(${r.status})`)
		return r.json().catch(() => ({}))
	}
	await serviceBase(k) // 꺼져 있으면 자리를 보고 유닛을 띄운다(--lazy 가 없어 뜨면서 무게를 올린다)
	return { ok: true, started: true }
}
/** 나노 무게 크기(GB) — 머신 상태 칸 표시용(hosts/nano/nano-args.sh 실측 52GiB · KV 는 대화가 쓴 만큼 더). */
export const NANO_WEIGHTS_GB = 52

/** LLM 요청 한 번을 보낼 주소. Basalt 호스트 중 `pickLlm` 으로 고르고, 'mac' 이면 맥 예비(`hosts/mac-llm`)를 띄워 붙는다.
 *  model 이 나노면 gpu2 의 나노 서비스(필요하면 띄운다 — 십여 초). */
export async function llmBase(only: LlmHostChoice = 'auto', session?: string, model?: string): Promise<string> {
	return (await pickHost(only, session, model)).base
}

/** 오래 사는 작업용 — 고른 호스트를 `release()` 까지 «바쁨» 으로 센다. `host` = ssh 별칭(bin/llm-local 의 QWEN_LOCAL_HOST).
 *  맥 예비(host 'mac')는 Basalt 와 경쟁하지 않는다 ⇒ held/sticky 에 세지 않는다. */
export async function acquireLlm(
	only: LlmHostChoice = 'auto',
	session?: string,
	model?: string
): Promise<{ host: string; base: string; release: () => void; bind: (session: string) => void }> {
	const p = await pickHost(only, session, model)
	if (p.key) held.set(p.key, (held.get(p.key) ?? 0) + 1)
	let done = false
	return {
		host: p.host,
		base: p.base,
		release: () => {
			if (done) return
			done = true
			if (p.key) held.set(p.key, Math.max(0, (held.get(p.key) ?? 1) - 1))
		},
		/** 새 실행처럼 세션 id 가 고른 뒤에 생길 때 — 그 id 를 이 호스트에 붙인다(맥 예비에는 안 붙인다 — 캐시 논의가 없다). */
		bind: (sid: string) => {
			if (p.key) stickySet(sid, p.key)
			if (p.nanoHost) nanoSticky.set(sid, p.nanoHost)
		}
	}
}

/** [WHY 2026-12-11] 서버가 다시 뜬 뒤 «이미 도는 턴»에 다시 붙을 때 — 그 턴이 쓰는 호스트를 다시 센다(동시 배분이 틀리지 않게).
 *  host = 임대 때의 이름(gpu1 · gpu2 · mac). 맥 예비는 세지 않는다(acquireLlm 과 같음). */
export function adoptLlm(host: string): () => void {
	const id = hostId(host) // 옛 턴은 바깥 이름(예전 호스트 이름)으로 남아 있을 수 있다
	const key = LLM_KEYS.find((k) => SERVICES[k].host === id)
	if (!key) return () => {}
	held.set(key, (held.get(key) ?? 0) + 1)
	let done = false
	return () => {
		if (done) return
		done = true
		held.set(key, Math.max(0, (held.get(key) ?? 1) - 1))
	}
}

/** 사람이 고르는 LLM 호스트 — 'auto' = 배분기(`pickLlm` · gpu1 · gpu2 만). 'mac' = 느린 예비(`hosts/mac-llm` · 사람이 고를 때만). */
export const LLM_HOST_CHOICES = ['auto', 'gpu1', 'gpu2', 'mac'] as const
export type LlmHostChoice = (typeof LLM_HOST_CHOICES)[number]
/** 요청·저장된 값 → 선택지. 바깥 이름(화면 이름 · ssh 별칭 · 옛 실행 기록의 호스트 이름)도 받는다(~/.config/vibe-ai/machine.json). 모르면 null. */
export function hostChoice(v: unknown): LlmHostChoice | null {
	return v === 'auto' ? 'auto' : hostId(v)
}

// ── 맥 예비(hosts/mac-llm) ────────────────────────────────────────────────
// [WHY 2026-12-10] 사용자 «예비호스트로 연결은 해놔» — oMLX(Qwen4 MLX 3bit · 12-11 전엔 llama-server IQ3_XXS · 문맥 65536 · 127.0.0.1:18096 · 유휴 10분 뒤 스스로 내림)가
//   느린 예비다. 올라가 있는 동안 맥 전체 메모리 34.7/36GB + 스왑 3.2GB(실측) ⇒ 자동 배분은 절대 고르지 않는다(LLM_KEYS 에 맥이 없다).
//   'mac' 분기는 SERVICES·ssh 터널·잡 대기열 예산 판정을 타지 않는다: `hosts/mac-llm start`(멱등 — 떠 있으면 바로 끝남) 후 직접 붙는다.
const MAC_LLM_BASE = 'http://127.0.0.1:18096'
/** `hosts/mac-llm start` 상한 — 안 떠 있으면 기동 후 /health 까지 최대 ~4분(스크립트가 120×2초 poll). */
const MAC_START_TIMEOUT_MS = 300_000

/** 순수 판단(시험 대상) — 'mac' 만 맥 예비 분기(배분·held/sticky 없음). 'auto' 는 여기 절대 안 온다. */
export function isMacLlm(only: LlmHostChoice): only is 'mac' {
	return only === 'mac'
}

/** 맥 예비가 올라갔는지 — GET /health(2초 타임아웃 · 띄우지 않는다). 호스트 셀렉트 라벨 «올라감»/«내려감»용(`/api/llm/status` macUp). */
export async function macUp(): Promise<boolean> {
	try {
		const r = await fetch(MAC_LLM_BASE + '/health', { signal: AbortSignal.timeout(2_000) })
		return r.ok
	} catch {
		return false
	}
}

/** 맥 예비 주소 — `hosts/mac-llm start`(도구 자리 기준 · execFile) 후 127.0.0.1:18096. 실패하면 mac-llm 출력 꼬리가 사유다. */
async function macStart(): Promise<string> {
	if (!dev) throw new LlmUnavailable('맥 예비(hosts/mac-llm)는 로컬 앱(vite dev)에만 있다')
	await new Promise<void>((resolve, reject) => {
		execFile(path.join(toolHome(), 'hosts/mac-llm'), ['start'], { timeout: MAC_START_TIMEOUT_MS }, (err, stdout, stderr) => {
			if (!err) return resolve()
			const tail = `${stdout ?? ''}${stderr ?? ''}`.trim().slice(-400)
			reject(new LlmUnavailable(`mac-llm start 실패 — ${tail || err.message}`))
		})
	})
	return MAC_LLM_BASE
}

// [WHY 2026-12-09] 사용자 «gpu2에서 작업할건지 gpu1에서 작업할건지도 · 자동선택도». 호스트를 정해도 같은 규칙을 그 한 곳에만 건다 —
//   올라가 있으면(바빠도) 그곳, 꺼져 있으면 그 호스트의 잡 대기열 예산 여유 ≥ LOAD_NEED_GB 일 때만 올린다(아니면 사유를 담아 실패).
//   정한 호스트가 못 쓰면 다른 호스트로 넘기지 않는다 — 사람이 고른 것을 조용히 바꾸면 그 선택이 무엇을 했는지 알 수 없다.
async function pickHost(only: LlmHostChoice = 'auto', session?: string, model?: string): Promise<{ key?: LlmKey; nanoHost?: GpuHost; host: string; base: string }> {
	// [WHY 2026-12-10] 맥 예비 — 배분(SERVICES·터널·예산) 없이 hosts/mac-llm start 후 직접 붙는다. Basalt 호스트와 경쟁하지 않는다.
	only = hostChoice(only) ?? only // 저장된 옛 이름
	// [WHY 2026-12-18] 나노 — Basalt 배분을 타지 않는다(held/sticky 없음 · 호스트 하나). 자리 확인 · 기동은 serviceBase('nano').
	if (isNanoModel(model)) {
		const hs = nanoHosts()
		const why = nanoHostError(only, hs)
		if (why) throw new LlmUnavailable(why)
		const h = only === 'auto' ? await pickNanoHost(hs, session) : (only as GpuHost)
		if (session) nanoSticky.set(session, h)
		return { host: h, nanoHost: h, base: await serviceBase(NANO_KEYS[h]) }
	}
	if (isMacLlm(only)) return { host: 'mac', base: await macStart() }
	const all = candidates()
	const ks = only === 'auto' ? all : all.filter((k) => SERVICES[k].host === only)
	if (!ks.length) throw new LlmUnavailable(`${hostLabel(only)} LLM 은 이 스튜디오에서 쓸 수 없다(주소 env ${only === 'gpu2' ? 'GPU2_LLM_URL' : 'GPU1_LLM_URL'} 없음)`)
	const got = await Promise.all(ks.map((k) => hostStatus(k)))
	const sts = got.map((g) => ({ ...g.v, pending: pendingCount(g.v.key) }))
	let free: Map<string, number> | null = null
	let schedErr = ''
	const prefer = stickyGet(session)
	const stickOk = sts.some((s) => s.key === prefer && s.reachable && (s.loaded || s.loading || s.pending > 0) && s.queued === 0)
	const hotIdle = sts.some((s) => s.reachable && (s.loaded || s.loading) && s.running + s.queued + s.pending === 0)
	if (!stickOk && !hotIdle && sts.some((s) => s.reachable && !s.loaded && !s.loading && s.pending === 0)) {
		try {
			free = await schedFreeGb()
		} catch (e) {
			schedErr = (e as Error).message
		}
	}
	const p = pickLlm(sts, free, schedErr, prefer)
	if ('error' in p) throw new LlmUnavailable(p.error)
	pending.get(p.key)!.push(Date.now())
	stickySet(session, p.key) // 지정 호스트로 간 턴도 기록 — 자동으로 돌아와도 캐시가 있는 그곳에 붙는다
	return { key: p.key, host: SERVICES[p.key].host, base: got.find((g) => g.v.key === p.key)!.base! }
}
