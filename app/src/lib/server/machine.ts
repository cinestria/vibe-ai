import fs from 'fs';
import path from 'path';
import os from 'os';
import { configDirs, toolHome } from './target.ts';

/**
 * 머신 묶음 설정(machine.json — 설정 자리 ~/.config/vibe-ai) — 셸·파이썬 쪽 같은 읽기 = bin/lib/machine.py.
 *
 * [WHY 2026-12-12] 대상 저장소 · 머신 고유 값은 저장소 밖 설정에 둔다.
 *   코드는 호스트를 역할 이름으로만 부른다 — gpu1(관문·그림·검색·검사 모델이 함께 도는 주 상자) · gpu2 …(Basalt 만 도는 다른 상자) ·
 *   mac(이 맥의 예비). 바깥 이름(ssh 별칭 · 관문 경로 · systemd 유닛 · 예산 장부의 호스트 이름 · WireGuard 주소)은 커밋하지 않는
 *   설정 자리의 machine.json 에서 읽는다. 없으면 견본 local.example/machine.json.
 *   자리 = VIBE_AI_MACHINE(시험용) → 설정 자리(target.ts configDirs · 고정 판은 얼린 사본만)/machine.json → <도구 자리>/local.example/machine.json.
 * 🔴 fail-loud — 파일이 깨졌으면 던진다(엉뚱한 호스트로 조용히 가지 않게).
 */

export const GPU_HOSTS = ['gpu1', 'gpu2'] as const;
export type GpuHost = (typeof GPU_HOSTS)[number];

export type HostCfg = {
	/** 화면 이름 */
	label: string;
	/** ~/.ssh/config 별칭 */
	ssh: string;
	/** 관문 경로 /<이름>/ — 관문 GATE_HOSTS 의 이름 */
	gate_route: string;
	/** 예산 장부(sched_hosts)의 호스트 이름 */
	sched: string;
	/** WireGuard 주소 */
	wg: string;
	/** systemd 사용자 유닛 접두어 — <units>-basalt · -image · -searxng */
	units: string;
	/** gpu1 ↔ gpu2 직결선에서 이 상자의 주소 */
	link?: string;
	/** 미스트랄 5 나노(Basalt 팩 · 무게)가 깔린 폴더 — 있으면 이 상자에 나노 서비스(<units>-nano)가 있다(hosts/nano-install) */
	nano?: string;
	/** 머신 상태 «AI 모델» 칸에 보일 모델(스튜디오가 직접 모으는 상자 = gpu2). 없으면 기본(DEFAULT_MODELS). */
	models?: HostModel[];
};
// [WHY 2026-12-19] 사용자 «머신에 미니(나노)가 없는데» → «config 같은걸로 안되나» → «모델 목록 자체를 machine.json으로 빼줘».
//   그 칸의 목록을 코드에 박지 않고 machine.json hosts.<호스트>.models 로 둔다. 코드에 남는 것 = 종류(kind)마다 상태를 읽고
//   올리고 내리는 방법뿐 — basalt = 그 상자의 Basalt Qwen4(<units>-basalt) · nano = 미스트랄 5 나노 서비스(hosts.<호스트>.nano 가 있는 상자).
//   gpu1 칸은 그 상자의 그림 서버(hosts/image/qwen-image-server.py /models/all)가 Qwen4 · 검사 · 그림 · 영상을 모아 준다 ⇒ gpu1 의
//   이 키는 그 뒤에 붙는 줄(나노)만 — basalt 는 두지 않는다.
// [WHY 2026-12-19] 사용자 «스피키에도 나노 설치해줘» — 나노는 gpu2 하나가 아니라 nano 폴더가 있는 상자마다.
export const MODEL_KINDS = ['basalt', 'nano'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];
export type HostModel = {
	/** 화면 · 올리기/내리기 요청의 이름 — 상자 안에서 겹치지 않게 */
	id: string;
	/** 상태를 읽고 올리고 내리는 방법 */
	kind: ModelKind;
	/** 화면 이름 */
	label: string;
	/** 한 줄 설명 — 없으면 종류의 기본 설명 */
	use?: string;
};
const DEFAULT_MODELS: Record<ModelKind, Omit<HostModel, 'kind'>> = {
	basalt: { id: 'basalt', label: 'Qwen4 35B (Basalt)' },
	nano: { id: 'nano', label: 'Mistral 5 Nano (Basalt)' }
};
export type Machine = {
	state_dir: string;
	unit_prefix: string;
	hosts: Record<GpuHost, HostCfg>;
	wg: { mac: string; port: number; iface: string };
	file: string;
};

function file(): string {
	if (process.env.VIBE_AI_MACHINE) return process.env.VIBE_AI_MACHINE;
	const f = [...configDirs().map((d) => path.join(d, 'machine.json')), path.join(toolHome(), 'local.example/machine.json')].find((p) => fs.existsSync(p));
	if (!f) throw new Error('머신 설정이 없다 — ~/.config/vibe-ai/machine.json(견본 local.example/machine.json)');
	return f;
}

let cached: { key: string; m: Machine } | null = null;

export function machine(): Machine {
	const f = file();
	const key = `${f}:${fs.statSync(f).mtimeMs}`;
	if (cached?.key === key) return cached.m;
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(fs.readFileSync(f, 'utf8'));
	} catch (e) {
		throw new Error(`머신 설정을 못 읽었다(${f}): ${(e as Error).message}`);
	}
	const hosts = (raw.hosts ?? {}) as Record<string, Partial<HostCfg>>;
	for (const h of GPU_HOSTS)
		for (const k of ['label', 'ssh', 'gate_route', 'sched', 'wg', 'units'] as const)
			if (typeof hosts[h]?.[k] !== 'string') throw new Error(`머신 설정 ${f}: hosts.${h}.${k} 가 없다`);
	for (const h of GPU_HOSTS) {
		const ms = hosts[h]?.models;
		if (ms === undefined) continue;
		if (!Array.isArray(ms)) throw new Error(`머신 설정 ${f}: hosts.${h}.models 는 목록이어야 한다`);
		const ids = new Set<string>();
		for (const [i, m] of ms.entries()) {
			const at = `hosts.${h}.models[${i}]`;
			if (!m || typeof m.id !== 'string' || !/^[\w.:-]+$/.test(m.id)) throw new Error(`머신 설정 ${f}: ${at}.id 가 없거나 이상하다`);
			if (ids.has(m.id)) throw new Error(`머신 설정 ${f}: ${at}.id «${m.id}» 가 겹친다`);
			ids.add(m.id);
			if (!(MODEL_KINDS as readonly string[]).includes(m.kind)) throw new Error(`머신 설정 ${f}: ${at}.kind 는 ${MODEL_KINDS.join(' · ')} 중 하나`);
			if (m.kind === 'nano' && !hosts[h].nano) throw new Error(`머신 설정 ${f}: ${at} — nano 는 hosts.${h}.nano(나노 설치 폴더)가 있는 상자에만 둔다`);
			if (m.kind === 'basalt' && h === 'gpu1') throw new Error(`머신 설정 ${f}: ${at} — gpu1 의 Qwen4 는 그림 서버가 모은다(basalt 를 두지 않는다)`);
			if (typeof m.label !== 'string' || !m.label) throw new Error(`머신 설정 ${f}: ${at}.label 이 없다`);
			if (m.use !== undefined && typeof m.use !== 'string') throw new Error(`머신 설정 ${f}: ${at}.use 는 글자여야 한다`);
		}
	}
	const sd = String(raw.state_dir || '~/.local/share/vibe-ai');
	const m: Machine = {
		state_dir: sd.startsWith('~/') ? path.join(os.homedir(), sd.slice(2)) : sd,
		unit_prefix: String(raw.unit_prefix || 'vibe'),
		hosts: hosts as Record<GpuHost, HostCfg>,
		wg: raw.wg as Machine['wg'],
		file: f
	};
	cached = { key, m };
	return m;
}

export const hostCfg = (h: GpuHost): HostCfg => machine().hosts[h];

/** 그 상자의 «AI 모델» 칸 목록 — machine.json hosts.<h>.models, 없으면 기본(gpu2 = Basalt · gpu1 = 없음(그림 서버 몫) + 나노 폴더가 있으면 나노).
 *  gpu1 은 그림 서버 목록 뒤에 붙는 줄이다. */
export function hostModels(h: GpuHost): HostModel[] {
	const c = hostCfg(h);
	if (c.models) return c.models;
	const kinds: ModelKind[] = [...(h === 'gpu2' ? (['basalt'] as const) : []), ...(c.nano ? (['nano'] as const) : [])];
	return kinds.map((kind) => ({ ...DEFAULT_MODELS[kind], kind }));
}

/** 역할 이름 → 화면 이름(mac · auto 는 그대로). */
export function hostLabel(h: string): string {
	return (GPU_HOSTS as readonly string[]).includes(h) ? hostCfg(h as GpuHost).label : h;
}

/** 바깥 이름(옛 실행 기록·쿠키의 호스트 이름 · 화면 이름 · ssh 별칭 · 관문 경로)도 받아 역할 이름으로. 모르면 null. */
export function hostId(v: unknown): GpuHost | 'mac' | null {
	if (typeof v !== 'string' || !v) return null;
	if (v === 'mac') return 'mac';
	if ((GPU_HOSTS as readonly string[]).includes(v)) return v as GpuHost;
	try {
		for (const h of GPU_HOSTS) {
			const c = hostCfg(h);
			if ([c.label, c.ssh, c.gate_route, c.sched].includes(v)) return h;
		}
	} catch {
		/* 설정을 못 읽으면 바깥 이름은 모른다 */
	}
	return null;
}
