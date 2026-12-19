import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import postgres from 'postgres';
import { targetConfig, targetRepo } from './target';
import { GPU_HOSTS, hostCfg, hostId, type GpuHost } from './machine';

/**
 * LLM 호스트 메모리 예산 — 호스트 고르기(llm-backend pickLlm)·모델 카드(gpu2·mac)가 «올려도 되나»를 묻는 곳.
 *
 * [WHY 2026-12-11] 예산은 «그 맥·상자를 함께 쓰는 다른 일»(예: 계산 잡 대기열)이 정한다 ⇒ 대상마다 다르다 → 대상 설정 host_budget 이 고른다:
 *   - none     : 예산 없음(제약 없이 올린다) — loadHostBudget() = null
 *   - sched-db : 잡 대기열의 PostgreSQL 예산 장부(sched_hosts · sched_jobs 표 — 아래 schedDbMachines 의 칸)를 읽는다.
 *                주소 = 대상 저장소 env 파일의 url_key(기본 .env · DATABASE_URL) 또는 SCHED_DATABASE_URL. (옛 이름도 받는다 — target.ts)
 *   - command  : 대상 저장소에서 명령을 돌려 JSON 배열 [{host, free_gb, limit_gb?, anon_gb?, unmanaged_gb?}] 을 받는다.
 *   장부·명령의 호스트 이름은 바깥 이름(~/.config/vibe-ai/machine.json hosts.<역할>.sched)이다 — 역할 이름(gpu1·gpu2)으로 바꿔 돌려준다.
 * 🔴 읽기만 한다(예외 하나 — 아래 setAgentReserve). 못 읽으면 던진다 — 호출자는 «올리지 않는다»로 받는다(예산을 모르면 잡을 죽일 수 있다).
 *
 * [WHY 2026-12-17] 사용자 «머신에 로컬 에이전트 예약 스위치 — 켜져 있으면 로컬 에이전트 띄울 수 있는 메모리 예약».
 *   잡이 예산을 채운 호스트(실측 gpu1 · gpu2 여유 14GB)에서는 Basalt 를 올릴 자리가 영영 안 났다 ⇒ 장부 sched_hosts.agent_reserve_gb
 *   (null = 끔)를 잡 대기열이 «규약 밖 몫 = max(실측, 예약)» 으로 센다. 그래서 여유가 둘로 갈린다:
 *     freeGb       = 잡이 보는 여유 = 예산 − 실행 예약 − max(규약 밖, 에이전트 예약)   (잡 대기열 셈과 같다 — 카드의 «여유»)
 *     agentRoomGb  = 모델이 보는 자리 = 예산 − 실행 예약 − 규약 밖                      (예약은 모델 몫이니 빼지 않는다 — 올리기 관문)
 *   예약이 꺼져 있으면 둘이 같다.
 */
export type HostBudget = {
	host: string;
	freeGb: number;
	agentRoomGb: number;
	limitGb: number | null;
	anonGb: number | null;
	unmanagedGb: number | null;
};

const CACHE_MS = 15_000;
let cache: { at: number; v: HostBudget[] } | null = null;

/** 예산 표. null = 이 대상은 예산을 두지 않는다(제약 없음). */
export async function loadHostBudget(): Promise<HostBudget[] | null> {
	const hb = targetConfig(null).host_budget; // 호스트 예산 = 호스트(gpu1·gpu2)의 일 — 기본 대상의 설정을 쓴다(대상마다 다르지 않다)
	if (hb.kind === 'none') return null;
	if (cache && Date.now() - cache.at < CACHE_MS) return cache.v;
	const v = hb.kind === 'sched-db' ? await schedDb(hb.env_file, hb.url_key) : await command(hb.cmd);
	cache = { at: Date.now(), v };
	return v;
}

/** 한 호스트(역할 이름 gpu1·gpu2·mac) — 예산이 없으면 null, 예산 표에 그 호스트가 없으면 던진다. */
export async function hostBudget(host: string): Promise<HostBudget | null> {
	const all = await loadHostBudget();
	if (!all) return null;
	const h = all.find((x) => x.host === host);
	if (!h) throw new Error(`호스트 예산에 ${host} 행이 없다`);
	return h;
}

// ── command ───────────────────────────────────────────────────────────────
function command(cmd: string[]): Promise<HostBudget[]> {
	return new Promise((resolve, reject) =>
		execFile(cmd[0], cmd.slice(1), { cwd: targetRepo(null), timeout: 15_000 }, (err, stdout) => {
			if (err) return reject(new Error(`호스트 예산 명령 실패: ${err.message.slice(0, 300)}`));
			try {
				const rows = JSON.parse(String(stdout)) as Record<string, unknown>[];
				resolve(
					rows.map((r) => ({
						host: hostId(String(r.host)) ?? String(r.host),
						freeGb: Number(r.free_gb),
						agentRoomGb: Number(r.free_gb),
						limitGb: r.limit_gb == null ? null : Number(r.limit_gb),
						anonGb: r.anon_gb == null ? null : Number(r.anon_gb),
						unmanagedGb: r.unmanaged_gb == null ? null : Number(r.unmanaged_gb)
					}))
				);
			} catch (e) {
				reject(new Error(`호스트 예산 명령 출력이 JSON 배열이 아니다: ${(e as Error).message}`));
			}
		})
	);
}

// ── sched-db (잡 대기열의 예산 장부) ───────────────────────────────────────
// 셈: 여유 = 예산 − 실행 중 잡 mem_gb 합 − 공유 몫(이름마다 최대값 × 0.5) − 규약 밖 몫(observed_unmanaged_gb · 잡이 아닌 프로세스가 쥔 메모리).
//   잡 대기열 쪽 셈과 같아야 한다(카드와 대기열이 다른 여유를 말하지 않게).
const SHARE_RESIDENT = 0.5;

function envFromFile(file: string, key: string): string {
	if (!fs.existsSync(file)) return '';
	for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
		const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
		if (m && m[1] === key) return m[2].replace(/^['"]|['"]$/g, '');
	}
	return '';
}

let sql: ReturnType<typeof postgres> | null = null;
let sqlUrl = '';

/**
 * 머신 한 대의 상태 — /machines 카드.
 * [WHY 2026-12-11] 사용자 «vibe-ai 탭에 머신 상태» — 예산 막대(실행 예약 · 규약 밖 · 여유) · 실측(힙 · 캐시 / 상한) · CPU · GPU.
 *   sched-db 만 칸이 다 찬다. command 는 여유·상한·힙만(나머지 null) · none 은 머신 표 없음.
 *   🔴 «사용» 체크(sched_hosts.paused 쓰기)는 잡 대기열 쪽 도구의 일이다(여기는 표시만). 쓰는 칸은 agent_reserve_gb 하나(setAgentReserve).
 */
export type Machine = {
	host: string;
	budgetGb: number | null;
	maxJobs: number | null;
	paused: boolean;
	note: string | null;
	workerAlive: boolean | null;
	runGb: number;
	runN: number;
	queuedN: number;
	poolN: number;
	shares: { name: string; gb: number; counted: number }[];
	unmanagedGb: number | null;
	observedAt: string | null;
	/** 로컬 에이전트 예약 GB — null = 끔(또는 이 대상이 예약을 모른다). */
	agentReserveGb: number | null;
	/** 장부에 예약 칸이 있나 — 없으면(대상 저장소 마이그레이션 전) 스위치를 잠근다. */
	reserveReady: boolean;
	/** 예약 가운데 아직 모델이 안 쓰는 몫 = max(0, 예약 − 규약 밖) — 막대의 «에이전트 예약» 조각. */
	heldGb: number;
	freeGb: number;
	agentRoomGb: number;
	real: { anon: number; cache: number; limit: number; at: string } | null;
	cpu: { busy: number; cores: number; at: string } | null;
	gpu: { util: number | null; power: number | null; temp: number | null; at: string | null } | null;
};

/** 여유 둘로 가르기(순수 — 시험 대상). 잡 대기열의 입장 셈과 같다: 규약 밖 몫 = max(실측, 예약). */
export function budgetSplit(budgetGb: number, runGb: number, unmanagedGb: number | null, reserveGb: number | null) {
	const agentReserveGb = reserveGb && reserveGb > 0 ? reserveGb : null; // 0 = 끔
	const heldGb = Math.max(0, (agentReserveGb ?? 0) - (unmanagedGb ?? 0));
	const agentRoomGb = budgetGb - runGb - (unmanagedGb ?? 0);
	return { agentReserveGb, heldGb, freeGb: agentRoomGb - heldGb, agentRoomGb };
}

const WORKER_STALE_S = 60; // 잡 대기열 일꾼의 WORKER_STALE_S 와 같은 값
const num = (x: unknown) => (x == null ? null : Number(x));
const iso = (x: unknown) => (x == null ? null : x instanceof Date ? x.toISOString() : String(x));

/** 머신 표. null = 이 대상은 머신 예산을 두지 않는다(host_budget none). */
export async function loadMachines(): Promise<Machine[] | null> {
	const hb = targetConfig(null).host_budget; // 호스트 예산 = 호스트(gpu1·gpu2)의 일 — 기본 대상의 설정을 쓴다(대상마다 다르지 않다)
	if (hb.kind === 'none') return null;
	if (hb.kind === 'sched-db') return schedDbMachines(hb.env_file, hb.url_key);
	return (await command(hb.cmd)).map((b) => ({
		host: b.host, budgetGb: null, maxJobs: null, paused: false, note: null, workerAlive: null,
		runGb: 0, runN: 0, queuedN: 0, poolN: 0, shares: [], unmanagedGb: b.unmanagedGb, observedAt: null,
		agentReserveGb: null, reserveReady: false, heldGb: 0, freeGb: b.freeGb, agentRoomGb: b.agentRoomGb,
		real: b.limitGb != null && b.anonGb != null ? { anon: b.anonGb, cache: 0, limit: b.limitGb, at: new Date().toISOString() } : null,
		cpu: null, gpu: null
	}));
}

async function db(envFile: string, urlKey: string) {
	// [WHY 2026-12-11] 대상 저장소가 장부를 가진 저장소가 아닐 때(예: vibe-ai 자기 수정) — SCHED_ENV_FILE(절대 경로)로 장부 주소를 담은 env 파일을 가리킨다.
	const url =
		process.env.SCHED_DATABASE_URL || envFromFile(process.env.SCHED_ENV_FILE || path.resolve(targetRepo(null), envFile), urlKey);
	if (!url) throw new Error(`예산 장부 주소가 없다(대상 ${envFile} 의 ${urlKey} · SCHED_DATABASE_URL)`);
	if (!sql || sqlUrl !== url) {
		await sql?.end({ timeout: 1 }).catch(() => {});
		sql = postgres(url, { max: 2, idle_timeout: 30, connect_timeout: 8, prepare: false, onnotice: () => {} });
		sqlUrl = url;
	}
	return sql;
}

async function schedDbMachines(envFile: string, urlKey: string): Promise<Machine[]> {
	const q = await db(envFile, urlKey);
	// [WHY 2026-12-17] select * — 에이전트 예약 칸(agent_reserve_gb)이 아직 없는 장부(대상 저장소 마이그레이션 전)에서도 카드 · 호스트 고르기가
	//   42703 으로 죽지 않게. 칸이 없으면 예약 = 끔 · 스위치는 잠근다(reserveReady).
	const hosts = await q<Record<string, unknown>[]>`select * from sched_hosts order by host`;
	const active = await q<{ host: string | null; state: string; mem_gb: number; share_name: string | null; share_gb: number | null; eligible_hosts: string[] | null }[]>`
		select host, state, mem_gb, share_name, share_gb, eligible_hosts from sched_jobs where state in ('queued', 'running')`;
	const now = Date.now();
	const pool = active.filter((j) => j.host == null && j.state === 'queued');
	return hosts.map((h) => {
		const host = String(h.host); // 장부의 이름(바깥 이름) — 잡 행과 맞출 때는 이것으로
		const running = active.filter((j) => j.host === host && j.state === 'running');
		const shareMap = new Map<string, number>();
		for (const j of running) if (j.share_name) shareMap.set(j.share_name, Math.max(shareMap.get(j.share_name) ?? 0, Number(j.share_gb ?? 0)));
		const shares = [...shareMap].map(([name, gb]) => ({ name, gb, counted: gb * SHARE_RESIDENT }));
		const runGb = running.reduce((s, j) => s + Number(j.mem_gb), 0) + shares.reduce((s, x) => s + x.counted, 0);
		const unmanagedGb = num(h.observed_unmanaged_gb);
		const budgetGb = Number(h.mem_budget_gb);
		const split = budgetSplit(budgetGb, runGb, unmanagedGb, num(h.agent_reserve_gb));
		const memAt = iso(h.observed_mem_at);
		const seen = iso(h.worker_seen_at);
		const gpuAny = h.observed_gpu_util_pct != null || h.observed_gpu_power_w != null || h.observed_gpu_temp_c != null;
		return {
			host: hostId(host) ?? host,
			budgetGb,
			maxJobs: num(h.max_jobs),
			paused: Boolean(h.paused),
			note: (h.note as string | null) ?? null,
			workerAlive: seen != null && now - Date.parse(seen) <= WORKER_STALE_S * 1000,
			runGb,
			runN: running.length,
			queuedN: active.filter((j) => j.host === host && j.state === 'queued').length,
			poolN: pool.filter((j) => (j.eligible_hosts ?? []).includes(host)).length,
			shares,
			unmanagedGb,
			observedAt: iso(h.observed_at),
			...split,
			reserveReady: 'agent_reserve_gb' in h,
			real: memAt && h.observed_limit_gb ? { anon: num(h.observed_anon_gb) ?? 0, cache: num(h.observed_cache_gb) ?? 0, limit: Number(h.observed_limit_gb), at: memAt } : null,
			cpu: memAt && h.observed_cpu_busy != null && h.observed_cpu_cores ? { busy: Number(h.observed_cpu_busy), cores: Number(h.observed_cpu_cores), at: memAt } : null,
			gpu: gpuAny ? { util: num(h.observed_gpu_util_pct), power: num(h.observed_gpu_power_w), temp: num(h.observed_gpu_temp_c), at: memAt } : null
		};
	});
}

/** 예산 표(sched-db) = 머신 표에서 고르기에 쓰는 칸만. 셈이 한 곳이어야 카드와 호스트 고르기가 갈리지 않는다. */
async function schedDb(envFile: string, urlKey: string): Promise<HostBudget[]> {
	return (await schedDbMachines(envFile, urlKey)).map((m) => ({
		host: m.host,
		freeGb: m.freeGb,
		agentRoomGb: m.agentRoomGb,
		limitGb: m.real?.limit ?? null,
		anonGb: m.real?.anon ?? null,
		unmanagedGb: m.unmanagedGb
	}));
}

/** 에이전트 예약을 켤 수 있는 호스트 = Basalt 가 도는 GPU 호스트(잡 대기열이 GPU 실측으로 Basalt 몫을 센다 — 예약과 두 번 세지 않는다).
 *  맥은 빠진다 — 맥 예비(oMLX)의 메모리는 규약 밖 실측에 안 잡혀 «max(실측, 예약)» 셈이 맞지 않는다. */
export const RESERVE_HOSTS = GPU_HOSTS;

/** 에이전트 예약을 고르는 단위(GB) — 화면의 − · + 가 이만큼씩 움직인다. */
export const RESERVE_STEP_GB = 10;

/** 예약 GB 가 받을 만한가(순수 — 시험 대상). null = 받는다 · 문자열 = 거절 사유. 단위의 배수 · 한 단위 이상 · 그 호스트 예산 이하. */
export function reserveGbError(gb: number, budgetGb: number | null): string | null {
	if (!Number.isInteger(gb) || gb < RESERVE_STEP_GB || gb % RESERVE_STEP_GB !== 0) return `예약은 ${RESERVE_STEP_GB}GB 단위로 — ${gb}`;
	if (budgetGb != null && gb > budgetGb) return `예약 ${gb}GB 가 예산 ${budgetGb}GB 보다 크다`;
	return null;
}

/**
 * 로컬 에이전트 예약 켜기·끄기·크기 — 장부 sched_hosts.agent_reserve_gb 한 칸만 쓴다(sched-db 대상만).
 * [WHY 2026-12-17] 사용자 «머신에 로컬 에이전트 사용 예약 스위치». 켜기 = gb(Basalt 올리기 문턱 LOAD_NEED_GB) · 끄기 = null.
 *   도는 잡은 건드리지 않는다 — 잡 대기열이 다음 입장부터 비켜 간다.
 * [WHY 2026-12-19] 사용자 «로컬 에이전트 예약을 10GB 단위로 조절할수 있게» — 나노(70GB)처럼 문턱이 모델마다 달라 50 고정으로는 모자라거나
 *   남는다 ⇒ gb 를 RESERVE_STEP_GB 단위로 받는다(예산을 넘으면 거절 — 넘게 잡으면 새 잡이 영영 못 들어간다).
 */
export async function setAgentReserve(host: string, gb: number | null): Promise<void> {
	if (!(RESERVE_HOSTS as readonly string[]).includes(host)) throw new Error(`에이전트 예약은 ${RESERVE_HOSTS.join(' · ')} 만 — ${host}`);
	if (gb != null) {
		const bad = reserveGbError(gb, null);
		if (bad) throw new Error(bad);
	}
	const hb = targetConfig(null).host_budget;
	if (hb.kind !== 'sched-db') throw new Error(`이 대상은 예약을 둘 장부가 없다(host_budget.kind = ${hb.kind})`);
	const q = await db(hb.env_file, hb.url_key);
	const name = hostCfg(host as GpuHost).sched;
	const row = await q<{ mem_budget_gb: number | null }[]>`select mem_budget_gb from sched_hosts where host = ${name}`;
	if (!row.length) throw new Error(`장부에 ${name} 행이 없다`);
	if (gb != null) {
		const bad = reserveGbError(gb, num(row[0].mem_budget_gb));
		if (bad) throw new Error(bad);
	}
	await q`update sched_hosts set agent_reserve_gb = ${gb}, updated_at = now() where host = ${name}`;
	cache = null; // 고르기 예산 캐시를 비운다 — 다음 조회가 새 예약을 본다
}
