// [WHY 2026-12-11] 대상 어댑터 설정(vibe-ai.json) 읽기 — 견본이 읽히고, 깨진 규칙은 기동 전에 던진다(fail-loud).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { configDirs, configPath, parseTargetConfig, pickTarget, target, targetConfig, targetDataDir, targetEnv, targetNames } from './target';

const FILE = path.resolve(__dirname, '../../../test/fixtures/demo/.local_llm/vibe-ai.json'); // 시험용 견본 대상

describe('parseTargetConfig', () => {
	it('시험용 견본 대상 — 이름·검사·배포·시험 DB·예산·스킬·사이클 병합', () => {
		const c = parseTargetConfig(JSON.parse(fs.readFileSync(FILE, 'utf8')), FILE, 'demo');
		expect(c.name).toBe('demo');
		expect(c.worktree_name).toBe('demo');
		expect(c.checks.length).toBeGreaterThan(5);
		expect(c.deploy?.targets['deploy-live-a'].money).toBe(true);
		expect(c.deploy?.targets['deploy-svc-exec'].money).toEqual({ except_first: ['staging'] });
		expect(c.run_db?.create[0]).toBe('bin/db-local');
		expect(c.host_budget.kind).toBe('sched-db');
		expect(c.skills).toEqual({ dir: '.claude/skills', plugin: 'demo' });
		expect(c.auto_merge?.on).toBe(true);
	});
	it('빈 설정 = 기본값(대상 폴더 이름 · main · 검사·배포·예산 없음)', () => {
		const c = parseTargetConfig({}, 'x', 'other');
		expect([c.name, c.main_branch, c.worktree_name, c.checks, c.deploy, c.run_db, c.host_budget.kind]).toEqual(['other', 'main', 'other', [], undefined, undefined, 'none']);
		expect(c.skills).toEqual({ dir: '.claude/skills', plugin: 'other' }); // 스킬 접두어 기본 = 대상 이름
	});
	it('깨진 규칙은 던진다', () => {
		expect(() => parseTargetConfig({ checks: [{ label: 'x', match: '(', cmd: 'true' }] }, 'x', 'r')).toThrow('정규식');
		expect(() => parseTargetConfig({ checks: [{ label: 'x' }] }, 'x', 'r')).toThrow('label·match·cmd');
		expect(() => parseTargetConfig({ host_budget: { kind: 'mystery' } }, 'x', 'r')).toThrow('host_budget');
	});
});

// [WHY 2026-12-12] 대상 등록부 — 데몬 하나가 여러 대상을 맡는다. 기본 대상(env) + `.env.<이름>` 파일마다 하나.
//   🔴 대상을 잘못 고르면 다른 저장소의 정책·데이터 폴더로 돈다 ⇒ 이름 → 경로 해석을 여기서 잠근다.
describe('대상 등록부', () => {
	const HOME = path.resolve(__dirname, '../../../..'); // 이 저장소(bin/qwen-local 이 있다)
	const KEYS = ['VIBE_AI_HOME', 'VIBE_AI_TARGET', 'VIBE_AI_TARGET_CONFIG', 'VIBE_AI_DATA', 'VIBE_AI_PROFILE_DIR'] as const;
	let saved: Record<string, string | undefined>;
	let tmp: string;
	const repo = (name: string, cfg?: object) => {
		const r = path.join(tmp, name);
		fs.mkdirSync(path.join(r, '.git'), { recursive: true });
		if (cfg) {
			fs.mkdirSync(path.join(r, '.local_llm'), { recursive: true });
			fs.writeFileSync(path.join(r, '.local_llm/vibe-ai.json'), JSON.stringify(cfg));
		}
		return r;
	};
	// [WHY 2026-12-12] 사용자 «샌드박스 안에서 동작하는 걸 전제로 시험을 짜줘» — 병합 전 검사(Seatbelt)는 `.env*` 파일 읽기를 거부한다
	//   (비밀 보호 · 쓰기는 된다). ⇒ 대상 파일은 빈 채로 만들어 목록(readdir)에 나오게 하고, 내용은 메모리에서 준다(readFileSync 를 그 폴더만 가로챔).
	//   줄 해석(KEY=값 · 큰따옴표 · 다른 키 무시)은 target.ts 의 readProfile 그대로 돈다.
	const texts = new Map<string, string>();
	const profile = (name: string, lines: string[], dir = 'prof') => {
		const f = path.join(tmp, dir, `.env.${name}`);
		fs.writeFileSync(f, '');
		texts.set(f, lines.join('\n') + '\n');
	};

	beforeEach(() => {
		saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
		texts.clear();
		const real = fs.readFileSync;
		vi.spyOn(fs, 'readFileSync').mockImplementation(((f: fs.PathOrFileDescriptor, o?: unknown) =>
			typeof f === 'string' && texts.has(f) ? texts.get(f)! : real(f, o as never)) as typeof fs.readFileSync);
		tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'va-target-')));
		fs.mkdirSync(path.join(tmp, 'prof'));
		process.env.VIBE_AI_HOME = HOME;
		process.env.VIBE_AI_TARGET = repo('alpha', { name: 'alpha-main', main_branch: 'trunk' });
		delete process.env.VIBE_AI_TARGET_CONFIG;
		process.env.VIBE_AI_DATA = path.join(tmp, 'data');
		process.env.VIBE_AI_PROFILE_DIR = path.join(tmp, 'prof');
	});
	afterEach(() => {
		vi.restoreAllMocks();
		for (const k of KEYS) if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	it('대상 파일이 없으면 기본 대상 하나 — 이름은 그 설정의 name', () => {
		expect(targetNames()).toEqual(['alpha-main']);
		expect(target(null)).toEqual({ name: 'alpha-main', repo: path.join(tmp, 'alpha'), configDir: path.join(tmp, 'alpha/.local_llm'), dataDir: path.join(tmp, 'data') });
		expect(target('alpha-main').repo).toBe(path.join(tmp, 'alpha'));
		expect(targetConfig(null).main_branch).toBe('trunk');
	});

	it('`.env.<이름>` 마다 대상 하나 — 저장소·설정·데이터 폴더가 대상마다 따로', () => {
		const beta = repo('beta', { main_branch: 'main' });
		const cfgB = path.join(tmp, 'cfg-b');
		fs.mkdirSync(cfgB);
		fs.writeFileSync(path.join(cfgB, 'vibe-ai.json'), JSON.stringify({ main_branch: 'dev' }));
		profile('beta', [`VIBE_AI_TARGET=${beta}`, `VIBE_AI_TARGET_CONFIG="${cfgB}"`, `VIBE_AI_DATA=${path.join(tmp, 'data-b')}`, 'VIBE_AI_AGENTD_PORT=5191', 'SECRET_KEY=읽지않는다']);
		profile('gamma', [`VIBE_AI_TARGET=${repo('gamma')}`]); // 데이터 폴더를 안 주면 <기본 데이터>/targets/<이름>
		profile('example', ['VIBE_AI_TARGET=/nowhere']); // 견본·vite 모드 이름은 대상이 아니다
		expect(targetNames()).toEqual(['alpha-main', 'beta', 'gamma']);
		expect(target('beta')).toEqual({ name: 'beta', repo: beta, configDir: cfgB, dataDir: path.join(tmp, 'data-b') });
		expect(targetConfig('beta').main_branch).toBe('dev');
		expect(targetConfig('alpha-main').main_branch).toBe('trunk');
		expect(targetDataDir('gamma')).toBe(path.join(tmp, 'data/targets/gamma'));
		expect(targetDataDir(null)).toBe(path.join(tmp, 'data'));
		// 실행기에 넘기는 env = 그 대상의 것(프로세스 env 의 기본 대상이 아니라)
		expect(targetEnv('beta')).toEqual({ VIBE_AI_HOME: HOME, VIBE_AI_TARGET: beta, VIBE_AI_TARGET_CONFIG: cfgB, VIBE_AI_DATA: path.join(tmp, 'data-b') });
	});

	it('고르기 — 없거나 모르는 이름은 기본 대상 · 모르는 이름을 직접 부르면 던진다', () => {
		profile('beta', [`VIBE_AI_TARGET=${repo('beta')}`]);
		expect(pickTarget('beta')).toBe('beta');
		expect(pickTarget(undefined)).toBe('alpha-main');
		expect(pickTarget('../etc')).toBe('alpha-main');
		expect(() => target('없는것')).toThrow('모르는 대상');
	});

	it('깨진 대상은 목록에서 빠지고 부르면 이유를 던진다 — 다른 대상은 그대로', () => {
		profile('broken', [`VIBE_AI_TARGET=${path.join(tmp, 'nowhere')}`]);
		profile('empty', ['# 저장소가 없다']);
		expect(targetNames()).toEqual(['alpha-main']);
		expect(() => target('broken')).toThrow('git 저장소가 아니다');
		expect(() => target('empty')).toThrow('대상 저장소가 없다');
		expect(target(null).name).toBe('alpha-main');
	});

	it('이름·데이터 폴더가 겹치면 던진다(두 대상의 실행 기록이 섞인다)', () => {
		profile('alpha-main', [`VIBE_AI_TARGET=${repo('other')}`]);
		expect(() => targetNames()).toThrow('이름이 겹친다');
		// 겹친 파일을 지우지 않고 새 대상 폴더로 옮긴다 — 샌드박스는 `.env*` 의 lstat(지우기)도 막는다. 폴더가 바뀌면 등록부 캐시 키도 바뀐다.
		fs.mkdirSync(path.join(tmp, 'prof2'));
		process.env.VIBE_AI_PROFILE_DIR = path.join(tmp, 'prof2');
		profile('beta', [`VIBE_AI_TARGET=${repo('beta')}`, `VIBE_AI_DATA=${path.join(tmp, 'data')}`], 'prof2');
		expect(() => targetNames()).toThrow('같은 데이터 폴더');
	});
});

// [WHY 2026-12-12] 실제 대상 설정이 local/targets/ 로 갔다 — 옛 값(targets/<이름>/…)을 둔 .env 도 그대로 돌아야 한다.
describe('configPath', () => {
	let home: string;
	const old = process.env.VIBE_AI_HOME;
	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cfgpath-'));
		fs.mkdirSync(path.join(home, 'bin'));
		fs.writeFileSync(path.join(home, 'bin/qwen-local'), ''); // toolHome 표식
		process.env.VIBE_AI_HOME = home;
	});
	afterEach(() => {
		if (old === undefined) delete process.env.VIBE_AI_HOME;
		else process.env.VIBE_AI_HOME = old;
		fs.rmSync(home, { recursive: true, force: true });
	});
	it('도구 자리에 있으면 그것 · 없으면 local/ 아래 · 둘 다 없으면 도구 자리 경로(뒤에서 «없다»로 던진다)', () => {
		fs.mkdirSync(path.join(home, 'targets/a/.local_llm'), { recursive: true });
		fs.mkdirSync(path.join(home, 'local/targets/a/.local_llm'), { recursive: true });
		fs.mkdirSync(path.join(home, 'local/targets/b/.local_llm'), { recursive: true });
		expect(configPath('targets/a/.local_llm')).toBe(path.join(home, 'targets/a/.local_llm'));
		expect(configPath('targets/b/.local_llm')).toBe(path.join(home, 'local/targets/b/.local_llm'));
		expect(configPath('targets/c/.local_llm')).toBe(path.join(home, 'targets/c/.local_llm'));
		expect(configPath('/abs/x')).toBe('/abs/x');
	});
	// [WHY 2026-12-13] 설정 자리가 사용자 폴더(~/.config/vibe-ai · VIBE_AI_CONFIG)로 갔다 — 고정 판은 얼린 사본만 본다.
	describe('설정 자리', () => {
		const oldCfg = process.env.VIBE_AI_CONFIG;
		let cfg: string;
		beforeEach(() => {
			cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'cfghome-'));
			process.env.VIBE_AI_CONFIG = cfg;
		});
		afterEach(() => {
			if (oldCfg === undefined) delete process.env.VIBE_AI_CONFIG;
			else process.env.VIBE_AI_CONFIG = oldCfg;
			fs.rmSync(cfg, { recursive: true, force: true });
		});
		it('체크아웃 = VIBE_AI_CONFIG → 옛 local/ → ~/.config/vibe-ai 순서', () => {
			expect(configDirs()).toEqual([cfg, path.join(home, 'local'), path.join(os.homedir(), '.config/vibe-ai')]);
			fs.mkdirSync(path.join(cfg, 'targets/d/.local_llm'), { recursive: true });
			fs.mkdirSync(path.join(home, 'local/targets/d/.local_llm'), { recursive: true });
			fs.mkdirSync(path.join(home, 'local/targets/e/.local_llm'), { recursive: true });
			expect(configPath('targets/d/.local_llm')).toBe(path.join(cfg, 'targets/d/.local_llm'));
			expect(configPath('targets/e/.local_llm')).toBe(path.join(home, 'local/targets/e/.local_llm'));
			// 옛 견본 값(local/ 접두) — 설정 자리 아래 targets/ 로도 찾는다
			fs.mkdirSync(path.join(cfg, 'targets/h/.local_llm'), { recursive: true });
			expect(configPath('local/targets/h/.local_llm')).toBe(path.join(cfg, 'targets/h/.local_llm'));
		});
		it('고정 판(.vibe-ai-pinned) = 얼린 <판>/local 만 — 사용자 폴더에만 있는 대상은 새지 않고 «없다»', () => {
			fs.writeFileSync(path.join(home, '.vibe-ai-pinned'), 'sha=x\n');
			expect(configDirs()).toEqual([path.join(home, 'local')]);
			fs.mkdirSync(path.join(cfg, 'targets/f/.local_llm'), { recursive: true });
			fs.mkdirSync(path.join(home, 'local/targets/g/.local_llm'), { recursive: true });
			expect(configPath('targets/f/.local_llm')).toBe(path.join(home, 'targets/f/.local_llm'));
			expect(configPath('targets/g/.local_llm')).toBe(path.join(home, 'local/targets/g/.local_llm'));
		});
	});
});
