import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * 도구 자리 · 대상 저장소 · 대상 설정 · 데이터 폴더 해석 — vibe-ai 의 «경로 세 개»(README «구조»).
 *
 * [WHY 2026-12-11] 대상 저장소 안에서 자랄 때는 `repoRoot()` 하나가 «도구가 있는 곳»과 «모델이 일하는 곳»을 함께 뜻했다
 *   (실행기 bin/qwen-local 도, 워크트리를 만들 저장소도 같은 체크아웃). 떼어 낸 뒤로는 둘이 다르다:
 *   - 도구 자리(toolHome) = 이 저장소 — 실행기·검사기·중계를 «여기서» 부른다(모델의 워크트리 사본이 아니라).
 *   - 대상 저장소(targetRepo) = VIBE_AI_TARGET — 워크트리·병합·푸시·시험 DB·배포 스크립트는 «거기서».
 *   - 대상 설정(configDir) = VIBE_AI_TARGET_CONFIG(기본 <대상>/.local_llm) — 정책 settings.json · 어댑터 vibe-ai.json · 보호 경로.
 *   - 데이터(dataDir) = VIBE_AI_DATA(기본 ~/.local/share/vibe-ai) — 실행 기록·실행 폴더·승인 기억.
 * 셸 쪽 같은 해석 = bin/lib/target.sh. 상대 경로는 도구 자리 기준(셸·앱이 같은 값을 얻게).
 * 값은 process.env 에서 읽는다 — app/.env 의 VIBE_AI_* 는 hooks.server.ts 가 기동 때 process.env 로 옮긴다
 *   (그래서 이 모듈은 SvelteKit 없이 vitest 에서도 돈다 · 띄운 bin/* 도 같은 값을 물려받는다).
 * 🔴 설정은 fail-loud — 못 읽으면 던진다(빈 목록으로 조용히 돌면 관문이 사라진다).
 *
 * [WHY 2026-12-12] 대상이 여럿 — 사용자 «프로젝트가 늘면 데몬이 계속 늘어난다 · 하나로 합칠 수 없나». 예전엔 대상마다 데몬 하나
 *   (프로세스 = 대상 하나 · 값은 process.env 전역)였다. 이제 한 프로세스가 «대상 등록부»를 쥐고 실행마다 대상을 고른다:
 *   - 기본 대상 = app/.env(process.env)의 VIBE_AI_TARGET · _TARGET_CONFIG · _DATA. 이름 = 그 설정(vibe-ai.json)의 name.
 *   - 더한 대상 = 진짜 app/.env 옆의 `.env.<이름>` 파일마다 하나(같은 세 키만 읽는다 · 이름 = 파일 이름의 <이름>).
 *     VIBE_AI_DATA 를 안 주면 <기본 데이터>/targets/<이름>. 예전 «대상마다 데몬» 때 쓰던 파일 그대로다(데이터 폴더도 그대로 ⇒ 옛 실행이 남는다).
 *   - 대상 파일을 찾을 폴더는 VIBE_AI_PROFILE_DIR 로 덮을 수 있다(시험용 · 없는 폴더를 주면 기본 대상 하나만).
 *   🔴 고르는 쪽이 늘 이름을 «명시»한다 — 아래 함수들은 이름(string) 또는 null(= 기본 대상)을 «반드시» 받는다. 인자 없이 부를 수 없게 해
 *     실행의 대상을 잊은 자리를 타입 검사가 잡는다(조용히 기본 대상의 정책·저장소로 도는 일이 없게).
 */

/** 이 앱이 뜬 도구 자리(app/ 의 부모). VIBE_AI_HOME 으로 덮을 수 있다. */
export function toolHome(): string {
	const h = path.resolve(process.env.VIBE_AI_HOME || path.resolve(process.cwd(), '..'));
	if (!fs.existsSync(path.join(h, 'bin/qwen-local')))
		throw new TargetUnavailable(`vibe-ai 도구 자리를 못 찾았다(${h}/bin/qwen-local 없음) — app/ 에서 띄우거나 VIBE_AI_HOME 을 준다`);
	return h;
}

export class TargetUnavailable extends Error {}

const expand = (p: string, base: string) => {
	const x = p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
	return path.resolve(base, x);
};

export function dataDir(): string {
	const v = process.env.VIBE_AI_DATA;
	if (!v) return path.join(os.homedir(), '.local/share/vibe-ai');
	return path.isAbsolute(v) || v.startsWith('~/') ? expand(v, '/') : expand(v, toolHome());
}

/**
 * 설정 자리 — 커밋하지 않는 대상 설정(targets/<이름>/)·머신 설정(machine.json)이 사는 폴더들, 찾는 순서대로.
 * [WHY 2026-12-13] 사용자 «local 폴더 말고 사용자 폴더에» — 저장소 안 local/(gitignore)은 main 체크아웃에만 있어 워크트리 세션이
 *   고칠 수 없었고(앱의 워크트리 보호가 main 체크아웃 수정을 막는다), 옛 워크트리마다 낡은 사본이 남았다 ⇒ ~/.config/vibe-ai 한 곳.
 *   - 고정 판(<판>/.vibe-ai-pinned 표식)은 판을 만들 때 얼린 사본 <판>/local 만 본다 — «사람이 판을 올리기 전엔 효력이 없다»를 지킨다
 *     (사용자 폴더를 고쳐도 도는 데몬·턴에는 닿지 않는다 · 얼린 사본에 없는 대상은 사용자 폴더로 새지 않고 «없다»).
 *   - 체크아웃(main · 워크트리)은 VIBE_AI_CONFIG → 옛 <도구 자리>/local(옮기기 전 호환) → ~/.config/vibe-ai.
 * 셸·파이썬 쪽 같은 규칙 = bin/lib/target.sh · bin/lib/machine.py · 판 얼리기 = bin/vibe-ai-agentd build.
 */
export function configDirs(): string[] {
	const h = toolHome();
	if (fs.existsSync(path.join(h, '.vibe-ai-pinned'))) return [path.join(h, 'local')];
	const env = process.env.VIBE_AI_CONFIG;
	return [env ? expand(env, h) : '', path.join(h, 'local'), path.join(os.homedir(), '.config/vibe-ai')].filter(Boolean);
}

/**
 * 대상 설정 폴더 경로. 상대 경로는 도구 자리 기준이고, 거기 없으면 설정 자리(configDirs) 아래를 차례로 본다.
 * [WHY 2026-12-12] 실제 대상 설정이 저장소의 targets/<이름>/ 에서 커밋하지 않는 자리로 갔다 — 옛 값(`targets/<이름>/.local_llm`)을
 *   그대로 둔 app/.env 도 돌고, 그 .env 를 읽는 옛 고정 판도 그대로 돈다 — 판 올리기 앞뒤로 .env 를 고칠 필요가 없다.
 *   셸 쪽 같은 규칙 = bin/lib/target.sh.
 */
export function configPath(v: string): string {
	const p = expand(v, toolHome());
	if (path.isAbsolute(v) || v.startsWith('~/') || fs.existsSync(p)) return p;
	// 옛 값 `local/targets/<이름>/…`(설정이 저장소 local/ 에 있던 때의 견본) — 설정 자리 아래의 `targets/<이름>/…` 로도 찾는다.
	const rels = v.startsWith('local/') ? [v, v.slice('local/'.length)] : [v];
	return configDirs().flatMap((d) => rels.map((r) => path.join(d, r))).find((q) => fs.existsSync(q)) ?? p;
}

// ── 대상 등록부 ────────────────────────────────────────────────────────────

/** 대상 하나 — 이름 · 저장소(main 체크아웃) · 설정 폴더 · 데이터 폴더(실행 기록·실행 폴더). 모두 절대 경로. */
export type Target = { name: string; repo: string; configDir: string; dataDir: string };
/** 대상 이름 또는 null(= 기본 대상 — app/.env 의 것). */
export type TargetName = string | null;

type Raw = { name: string | null; where: string; repo?: string; config?: string; data?: string };
const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const NOT_PROFILE = ['example', 'local', 'development', 'production', 'test'];
const KEYS = ['VIBE_AI_TARGET', 'VIBE_AI_TARGET_CONFIG', 'VIBE_AI_DATA'] as const;

/** `.env.<이름>` 한 장에서 경로 세 키만 — 셸(bin/vibe-ai-agentd -t)과 같은 읽기(줄 = KEY=값 · 양끝 큰따옴표 벗김). 다른 키는 읽지 않는다. */
function readProfile(file: string): Partial<Record<(typeof KEYS)[number], string>> {
	const out: Partial<Record<(typeof KEYS)[number], string>> = {};
	for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
		const i = line.indexOf('=');
		if (i <= 0) continue;
		const k = line.slice(0, i).trim() as (typeof KEYS)[number];
		if (!KEYS.includes(k)) continue;
		out[k] = line.slice(i + 1).trim().replace(/^"|"$/g, '');
	}
	return out;
}

/** 대상 파일을 찾을 폴더 — «진짜» app/.env 가 있는 곳(고정 판의 app/.env 는 소스 체크아웃의 것을 가리키는 링크다 ⇒ 판을 올려도 대상 목록이 같다). */
function profileDir(): string {
	if (process.env.VIBE_AI_PROFILE_DIR) return path.resolve(process.env.VIBE_AI_PROFILE_DIR);
	const appDir = path.join(toolHome(), 'app');
	try {
		return path.dirname(fs.realpathSync(path.join(appDir, '.env')));
	} catch {
		return appDir;
	}
}

function raws(): Raw[] {
	const def: Raw = {
		name: null,
		where: 'app/.env',
		repo: process.env.VIBE_AI_TARGET,
		config: process.env.VIBE_AI_TARGET_CONFIG,
		data: process.env.VIBE_AI_DATA
	};
	const dir = profileDir();
	const out = [def];
	for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
		const n = f.startsWith('.env.') ? f.slice(5) : '';
		if (!n || NOT_PROFILE.includes(n) || !PROFILE_RE.test(n)) continue;
		const v = readProfile(path.join(dir, f));
		out.push({ name: n, where: `app/${f}`, repo: v.VIBE_AI_TARGET, config: v.VIBE_AI_TARGET_CONFIG, data: v.VIBE_AI_DATA });
	}
	return out;
}

function resolve(x: Raw): Target {
	if (!x.repo) throw new TargetUnavailable(`대상 저장소가 없다 — ${x.where} 에 VIBE_AI_TARGET=<저장소 main 체크아웃> 을 준다`);
	const repo = expand(x.repo, toolHome());
	if (!fs.existsSync(path.join(repo, '.git'))) throw new TargetUnavailable(`VIBE_AI_TARGET 이 git 저장소가 아니다(${x.where}): ${repo}`);
	const configDir = x.config ? configPath(x.config) : path.join(repo, '.local_llm');
	const data = x.name === null ? dataDir() : x.data ? (path.isAbsolute(x.data) || x.data.startsWith('~/') ? expand(x.data, '/') : expand(x.data, toolHome())) : path.join(dataDir(), 'targets', x.name);
	// 기본 대상의 이름 = 설정의 name(없으면 저장소 폴더 이름) · 더한 대상 = 파일 이름
	const name = x.name ?? loadConfig(configDir, path.basename(repo)).name;
	return { name, repo, configDir, dataDir: data };
}

// 등록부는 잠깐 쥔다 — emit·saveMeta 가 사건마다 부른다(파일을 매번 다시 읽지 않게). 대상 파일을 더하면 3초 안에 보인다.
const REG_MS = 3000;
let reg: { at: number; key: string; list: { raw: Raw; t?: Target; err?: TargetUnavailable }[] } | null = null;
function registry() {
	const key = [process.env.VIBE_AI_HOME, process.env.VIBE_AI_TARGET, process.env.VIBE_AI_TARGET_CONFIG, process.env.VIBE_AI_DATA, process.env.VIBE_AI_PROFILE_DIR].join('|');
	if (reg && reg.key === key && Date.now() - reg.at < REG_MS) return reg.list;
	const list = raws().map((raw) => {
		try {
			return { raw, t: resolve(raw) };
		} catch (e) {
			if (e instanceof TargetUnavailable) return { raw, err: e };
			throw e;
		}
	});
	const names = list.map((x) => x.t?.name).filter(Boolean);
	const dup = names.find((n, i) => names.indexOf(n) !== i);
	if (dup) throw new TargetUnavailable(`대상 이름이 겹친다: ${dup} — app/.env.<이름> 의 이름을 바꾼다`);
	const datas = list.map((x) => x.t?.dataDir).filter(Boolean);
	const dupData = datas.find((d, i) => datas.indexOf(d) !== i);
	if (dupData) throw new TargetUnavailable(`두 대상이 같은 데이터 폴더를 쓴다: ${dupData} — 대상마다 VIBE_AI_DATA 를 따로 준다`);
	reg = { at: Date.now(), key, list };
	return list;
}

/** 쓸 수 있는 대상 이름들 — 기본 대상이 맨 앞. 깨진 대상(저장소 없음 등)은 뺀다(그 이름으로 target() 을 부르면 이유를 던진다). */
export function targetNames(): string[] {
	return registry().flatMap((x) => (x.t ? [x.t.name] : []));
}

/** 대상 하나 — null = 기본 대상. 모르는 이름·깨진 대상이면 이유를 던진다. */
export function target(name: TargetName): Target {
	const list = registry();
	const hit = name === null ? list[0] : list.find((x) => (x.t?.name ?? x.raw.name) === name);
	if (!hit) throw new TargetUnavailable(`모르는 대상이다: ${name} (쓸 수 있는 대상: ${targetNames().join(' · ') || '없음'})`);
	if (!hit.t) throw hit.err!;
	return hit.t;
}

/** 쿠키·요청이 준 이름을 등록된 대상 이름으로 — 없거나 모르는 이름이면 기본 대상. */
export function pickTarget(name: string | undefined | null): string {
	const names = targetNames();
	return name && names.includes(name) ? name : target(null).name;
}

export const targetRepo = (name: TargetName): string => target(name).repo;
export const targetConfigDir = (name: TargetName): string => target(name).configDir;
/** 그 대상의 데이터 폴더(실행 기록·실행 폴더). null = 기본 대상 = dataDir() — 저장소가 깨져 있어도 답한다. */
export const targetDataDir = (name: TargetName): string => (name === null ? dataDir() : target(name).dataDir);

/** 셸 실행기(bin/*)에 넘길 경로 env — 앱과 셸이 같은 해석을 쓰게 절대경로로. */
export function targetEnv(name: TargetName): Record<string, string> {
	const t = target(name);
	return {
		VIBE_AI_HOME: toolHome(),
		VIBE_AI_TARGET: t.repo,
		VIBE_AI_TARGET_CONFIG: t.configDir,
		VIBE_AI_DATA: t.dataDir
	};
}

// ── 대상 어댑터 설정(<configDir>/vibe-ai.json) ─────────────────────────────

export type CheckRule = {
	label: string;
	/** 바뀐 파일 경로 정규식 */
	match: string;
	/** 이 정규식에 맞는 파일은 뺀다 */
	exclude?: string;
	/** true = 지운 파일은 빼고 본다(문법 검사처럼 파일을 읽는 단계) */
	live?: boolean;
	/** 맞은 파일을 «검사됨»으로 칠지 — true(기본) · false · 정규식(맞는 것만) */
	cover?: boolean | string;
	/** 'pg' = 런 전용 시험 DB 가 있을 때만 */
	needs?: 'pg';
	/** 이 정규식에 맞는 파일이 하나라도 있어야 단계가 선다(기본: match 에 맞는 파일이 있으면) */
	when_any?: string;
	/** 셸 명령 — {files} = 맞은 파일 목록(작은따옴표) · {base} = 병합 기준 커밋 */
	cmd: string;
};

export type DeployTarget = {
	/** 첫 인자 허용 목록 */
	first?: string[];
	/** --dry-run 허용 */
	dry?: boolean;
	/** 실자금 대상 — true · false · {except_first: [...]}(첫 인자가 이 중 하나면 실자금 아님) */
	money: boolean | { except_first: string[] };
};

/** 샌드박스 밖 명령 하나 — 실행 데몬이 대상 저장소 main 체크아웃을 cwd 로 셸 없이 돌린다(#lib/agent-schedule.ts PreResult 머리말).
 *  쓰는 곳 둘: 예약의 «먼저 돌릴 명령»(인자 없이 cmd 그대로) · model 이 켜진 것은 모델이 답 끝 ```host-cmd 로 «다시 돌리기»를 요청한다
 *  (턴이 끝난 뒤 데몬이 돌려 출력을 다음 턴에 넣는다 · ./local-agent-host-cmd.ts). */
export type HostCommand = {
	/** [실행 파일(대상 저장소 기준 상대 경로), 인자…] — 셸을 거치지 않는다 */
	cmd: string[];
	/** 화면에 보일 설명 */
	label: string;
	/** 이 시간을 넘기면 프로세스 묶음째 끊는다(초) */
	timeout_s: number;
	/** 모델에게 줄 출력 상한(바이트) — 넘으면 앞·뒤만(전체는 기록 파일) */
	max_bytes: number;
	/** 모델이 ```host-cmd 로 요청할 수 있나(기본 false — 예약의 먼저 돌릴 명령으로만 쓴다) */
	model: boolean;
	/** 모델이 덧붙일 수 있는 인자 — 공백으로 이은 인자 문자열 전체가 맞아야 한다(^…$ 를 서버가 씌운다). 없으면 인자 없이만 */
	args_re?: string;
};

export type TargetConfig = {
	name: string;
	main_branch: string;
	/** 실행 폴더 안 작업 폴더 이름(기본 = 대상 저장소 폴더 이름) */
	worktree_name: string;
	/** 워크트리에 APFS 클론할 node_modules(대상 기준 · 끝의 * 하나 허용: apps/* /node_modules) */
	node_modules: string[];
	run_db?: { create: string[]; drop: string[]; env?: Record<string, string>; url_re: string };
	checks: CheckRule[];
	deploy?: {
		dir: string;
		pattern: string;
		example: string;
		targets: Record<string, DeployTarget>;
		/** [WHY 2026-12-12] «지금 도는 판»을 묻는 명령(대상 저장소 기준 경로) — `<running_ref> <script> <args…>` 가 sha 한 줄을 찍는다.
		 *  배포 카드가 «지금 도는 판 → 올릴 판 · 같이 실리는 커밋 N»을 보여 주는 재료. 없거나 실패하면 그 줄만 빠진다(배포는 막지 않는다). */
		running_ref?: string;
	};
	host_budget: { kind: 'none' } | { kind: 'sched-db'; env_file: string; url_key: string } | { kind: 'command'; cmd: string[] };
	prompt: { studio: string[] };
	/** [WHY 2026-12-12] 연속 실행의 사이클 병합 — 켜면 사이클(턴) 끝마다 «main 에 병합» 버튼과 같은 검사·병합을 서버가 돈다.
	 *  hold_re 에 걸리거나 울타리(control_plane_re)를 건드린 변경은 자동 병합하지 않고 사람 검토로 남긴다. */
	auto_merge?: { on: boolean; hold_re?: string };
	/** 프로젝트 스킬 — dir = 스킬 폴더(대상 저장소 기준 · 기본 .claude/skills) · plugin = 세션에서 붙는 이름(`<plugin>:<스킬>` · 기본 = name).
	 *  bin/lib/target_cfg.py(VA_SKILLS_*)와 같은 해석 — 입력창 «/» 목록(local-agent-skills.ts)이 읽는다. */
	skills: { dir: string; plugin: string };
	/** [WHY 2026-12-17] 샌드박스 밖 명령 허용 목록 — 키 → 명령. 예약의 «먼저 돌릴 명령»과 모델의 «다시 돌리기»가 같은 목록을 쓴다.
	 *  이 파일은 모델이 쓰지 못하는 대상 설정 폴더에 있다 ⇒ 샌드박스 밖에서 도는 명령을 고르는 것은 사람뿐이다(배포 허용 목록 deploy 와 같은 원칙).
	 *  사용자 «할 때마다 동사를 새로 만드는 방식은 안 좋다» ⇒ 명령을 늘리는 것은 설정 한 줄이다(코드 · 중계 동사를 늘리지 않는다). */
	host_commands: Record<string, HostCommand>;
};

const fail = (file: string, m: string): never => {
	throw new TargetUnavailable(`대상 설정 오류(${file}): ${m}`);
};

export function parseTargetConfig(raw: unknown, file: string, repoName: string): TargetConfig {
	const o = (raw ?? {}) as Record<string, any>;
	const arr = (v: unknown, k: string) => (Array.isArray(v) ? v : fail(file, `${k} 가 배열이 아니다`));
	const checks = arr(o.checks ?? [], 'checks').map((c: any, i: number) => {
		if (typeof c?.label !== 'string' || typeof c?.cmd !== 'string' || typeof c?.match !== 'string')
			fail(file, `checks[${i}] 에 label·match·cmd 가 있어야 한다`);
		for (const k of ['match', 'exclude', 'when_any'] as const)
			if (c[k] != null)
				try {
					new RegExp(c[k]);
				} catch (e) {
					fail(file, `checks[${i}].${k} 정규식: ${(e as Error).message}`);
				}
		return c as CheckRule;
	});
	const hb = o.host_budget ?? { kind: 'none' };
	if (!['none', 'sched-db', 'command'].includes(hb.kind)) fail(file, `host_budget.kind 를 모른다: ${hb.kind}`);
	if (o.run_db && !(Array.isArray(o.run_db.create) && Array.isArray(o.run_db.drop)))
		fail(file, 'run_db.create·drop 이 배열이어야 한다');
	if (o.deploy) {
		if (typeof o.deploy.dir !== 'string' || typeof o.deploy.pattern !== 'string') fail(file, 'deploy.dir·pattern');
		if (!o.deploy.targets || typeof o.deploy.targets !== 'object') fail(file, 'deploy.targets');
		if (o.deploy.running_ref != null && !/^[\w./-]+$/.test(String(o.deploy.running_ref))) fail(file, 'deploy.running_ref 는 경로 하나여야 한다');
		// 폐기된 키 — 조용히 무시하면 «병합 없이 안 된다»는 옛 뜻으로 읽힌다(지금은 규칙이 하나다 · local-agent-deploy.ts pickRef).
		for (const [k, t] of Object.entries(o.deploy.targets as Record<string, any>))
			if (t && 'needs_merge' in t) fail(file, `deploy.targets.${k}.needs_merge 는 폐기됐다 — 지운다(올릴 판 규칙은 대상마다 다르지 않다)`);
	}
	const name = typeof o.name === 'string' && o.name ? o.name : repoName;
	// [WHY 2026-12-17] 옛 이름 — 조용히 무시하면 예약의 먼저 돌릴 명령이 «허용 목록에서 빠졌다»로 실패한다(이름만 바뀐 것을 모른 채).
	if (o.schedule_commands != null) fail(file, 'schedule_commands 는 host_commands 로 이름이 바뀌었다 — 키 이름만 고친다');
	const host_commands = hostCommandsOf(o.host_commands, file);
	return {
		host_commands,
		name,
		skills: { dir: o.skills?.dir || '.claude/skills', plugin: o.skills?.plugin || name },
		main_branch: o.main_branch || 'main',
		worktree_name: o.worktree_name || repoName,
		node_modules: arr(o.node_modules ?? [], 'node_modules'),
		run_db: o.run_db ? { url_re: '^postgresql://\\S+$', ...o.run_db } : undefined,
		checks,
		deploy: o.deploy,
		host_budget: hb,
		prompt: { studio: arr(o.prompt?.studio ?? [], 'prompt.studio') },
		auto_merge: o.auto_merge ? autoMergeOf(o.auto_merge, file) : undefined
	};
}

// 실행 파일 = 대상 저장소 안의 상대 경로(.. · 절대 경로 금지) · 인자 = 셸 특수문자 없는 낱말(셸을 거치지 않지만 «자유 문자열 없음»을 지킨다).
const CMD_PATH_RE = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[\w.-]+(\/[\w.-]+)*$/;
export const CMD_ARG_RE = /^[\w.,:=@%+\/-]+$/;

function hostCommandsOf(v: any, file: string): Record<string, HostCommand> {
	if (v == null) return {};
	if (typeof v !== 'object' || Array.isArray(v)) fail(file, 'host_commands 가 객체(키 → 명령)가 아니다');
	const out: Record<string, HostCommand> = {};
	for (const [k, c] of Object.entries(v as Record<string, any>)) {
		if (k.startsWith('_')) continue; // _why 같은 설명 키
		if (!/^[a-z0-9][a-z0-9-]*$/.test(k)) fail(file, `host_commands 키는 소문자·숫자·- 만: ${k}`);
		const cmd = c?.cmd;
		if (!Array.isArray(cmd) || !cmd.length || !cmd.every((x: unknown) => typeof x === 'string'))
			fail(file, `host_commands.${k}.cmd 는 문자열 배열(실행 파일, 인자…)이어야 한다`);
		if (!CMD_PATH_RE.test(cmd[0])) fail(file, `host_commands.${k}.cmd[0] 는 대상 저장소 안의 상대 경로여야 한다(.. · 절대 경로 금지): ${cmd[0]}`);
		for (const a of cmd.slice(1)) if (!CMD_ARG_RE.test(a)) fail(file, `host_commands.${k}.cmd 인자에 쓸 수 없는 문자가 있다: ${a}`);
		const num = (x: unknown, d: number, lo: number, hi: number, what: string) => {
			if (x == null) return d;
			if (typeof x !== 'number' || !Number.isInteger(x) || x < lo || x > hi) fail(file, `host_commands.${k}.${what} 는 ${lo}~${hi} 정수다`);
			return x as number;
		};
		out[k] = {
			cmd: [...cmd],
			label: typeof c.label === 'string' && c.label ? c.label : cmd.join(' '),
			timeout_s: num(c.timeout_s, 600, 10, 3600, 'timeout_s'),
			max_bytes: num(c.max_bytes, 200_000, 1_000, 1_000_000, 'max_bytes'),
			model: c.model == null ? false : c.model === true ? true : c.model === false ? false : fail(file, `host_commands.${k}.model 은 true/false 다`),
			...(c.args_re != null ? { args_re: argsReOf(c.args_re, `host_commands.${k}.args_re`, file) } : {})
		};
	}
	return out;
}

function argsReOf(v: unknown, what: string, file: string): string {
	if (typeof v !== 'string' || !v) fail(file, `${what} 는 정규식 문자열이다`);
	try {
		new RegExp(`^(?:${v})$`);
	} catch (e) {
		fail(file, `${what} 정규식: ${(e as Error).message}`);
	}
	return v as string;
}

function autoMergeOf(v: any, file: string): { on: boolean; hold_re?: string } {
	if (typeof v?.on !== 'boolean') fail(file, 'auto_merge.on 이 true/false 가 아니다');
	if (v.hold_re != null)
		try {
			new RegExp(v.hold_re);
		} catch (e) {
			fail(file, `auto_merge.hold_re 정규식: ${(e as Error).message}`);
		}
	return { on: v.on, hold_re: typeof v.hold_re === 'string' ? v.hold_re : undefined };
}

const cache = new Map<string, { mtime: number; cfg: TargetConfig }>();

/** 대상 어댑터 설정. 파일이 없으면 빈 설정(검사 = 충돌 표식만 · 배포·시험 DB·예산 없음) — 깨졌으면 던진다. */
export function targetConfig(name: TargetName): TargetConfig {
	const t = target(name);
	return loadConfig(t.configDir, path.basename(t.repo));
}

function loadConfig(dir: string, repoName: string): TargetConfig {
	const file = path.join(dir, 'vibe-ai.json');
	const mtime = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
	const hit = cache.get(file);
	if (hit && hit.mtime === mtime) return hit.cfg;
	let raw: unknown = {};
	if (mtime)
		try {
			raw = JSON.parse(fs.readFileSync(file, 'utf8'));
		} catch (e) {
			fail(file, (e as Error).message);
		}
	const cfg = parseTargetConfig(raw, file, repoName);
	cache.set(file, { mtime, cfg });
	return cfg;
}

/** 보호 경로 정규식(<configDir>/protected-paths.re) — 병합 다이얼로그 경고. 파일이 없으면 null(경고 없음). */
export function protectedRe(name: TargetName): RegExp | null {
	const f = path.join(targetConfigDir(name), 'protected-paths.re');
	if (!fs.existsSync(f)) return null;
	return new RegExp(fs.readFileSync(f, 'utf8').trim());
}

export function targetInfo(name: TargetName) {
	const t = target(name);
	return { name: t.name, repo: t.repo, configDir: t.configDir };
}
