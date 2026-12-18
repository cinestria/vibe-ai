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
	/** 미스트랄 5 나노(Basalt 팩 · 무게)가 깔린 폴더 — 있으면 이 상자에 나노 서비스(<units>-nano)가 있다(gpu2 만 · hosts/gpu2-nano-install) */
	nano?: string;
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
