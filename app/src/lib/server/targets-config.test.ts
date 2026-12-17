import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { parseTargetConfig } from './target';
import { planChecks } from './local-agent-checks';
import { controlPlaneHits, controlPlaneRe } from './local-agent-control';

// [WHY 2026-12-11] 저장소에 든 대상 설정(targets/<이름>/.local_llm) 전부를 앱이 읽는 길 그대로 읽는다 — 깨진 정규식·빠진 칸이 기동 때가 아니라 시험에서 걸리게.
// [WHY 2026-12-12] 대상 고유 값이 저장소에 들지 않게 실제 대상 설정은 커밋하지 않는 local/targets/ 로 뺐다
//   — 시험은 거기를 읽지 않는다(다른 사람의 클론·검사 샌드박스엔 없다).
//   저장소에 남은 것 = 예시 대상(targets/example) + 시험용 견본 대상(app/test/fixtures/demo) ⇒ 둘 다 같은 길로 읽는다.
const TARGETS = path.resolve(__dirname, '../../../../targets');
const FIXTURE = path.resolve(__dirname, '../../../test/fixtures/demo/.local_llm');
const dirs: Record<string, string> = Object.fromEntries(
	fs
		.readdirSync(TARGETS)
		.filter((n) => fs.existsSync(path.join(TARGETS, n, '.local_llm', 'vibe-ai.json')))
		.map((n) => [n, path.join(TARGETS, n, '.local_llm')])
);
dirs.demo = FIXTURE;
const names = Object.keys(dirs);
const cfgDir = (n: string) => dirs[n];
const load = (n: string) => parseTargetConfig(JSON.parse(fs.readFileSync(path.join(cfgDir(n), 'vibe-ai.json'), 'utf8')), n, n);
const files = (...p: string[]) => p.map((x) => ({ path: x, deleted: false }));

describe('대상 설정 — 모두 읽힌다', () => {
	it('예시 대상(example) · 시험용 견본 대상(demo)이 있다', () => {
		expect(names).toEqual(expect.arrayContaining(['example', 'demo']));
	});
	for (const n of names)
		it(`${n}: vibe-ai.json · 울타리 정규식 · 보호 경로`, () => {
			expect(load(n).name).toBe(n);
			expect(controlPlaneRe(cfgDir(n))).toBeInstanceOf(RegExp);
			const re = path.join(cfgDir(n), 'protected-paths.re');
			if (fs.existsSync(re)) expect(() => new RegExp(fs.readFileSync(re, 'utf8').trim())).not.toThrow();
		});
});

describe('예시 대상 — vibe-ai 자기 수정', () => {
	const re = controlPlaneRe(cfgDir('example'));
	it('울타리 — 실행기·검사기·중계·모델 서버·정책·실행 관리·데몬·호스트 고르기·의존성은 사람 검토', () => {
		const fence = [
			'CLAUDE.md',
			'bin/qwen-local',
			'bin/qwen-local-sandbox',
			'bin/vibe-ai-agentd',
			'gate/vibe-gate.mjs',
			'guard/guard.py',
			'relay/remote-op-broker.mjs',
			'hosts/gpu1-services-install',
			'targets/example/.local_llm/settings.json',
			'local/targets/demo/.local_llm/settings.json',
			'local/machine.json',
			'local.example/machine.json',
			'app/src/lib/server/local-agent.ts',
			'app/src/lib/server/local-agent-turn.ts',
			'app/src/lib/server/agentd.ts',
			'app/src/lib/server/target.ts',
			'app/src/lib/server/host-budget.ts',
			'app/src/lib/server/llm-backend.ts',
			'app/src/lib/server/gpu-models.ts',
			'app/src/lib/server/mac-models.ts',
			'app/src/lib/server/machine.ts',
			'app/src/hooks.server.ts',
			'app/src/env.ts',
			'app/src/routes/api/agent/approval/+server.ts',
			'app/package.json',
			'app/vite.config.ts',
			'.claude/settings.json'
		];
		expect(controlPlaneHits(fence, re)).toEqual([...fence].sort());
	});
	it('화면·문서는 울타리 밖(병합 버튼만)', () => {
		const free = [
			'app/src/routes/llm/+page.svelte',
			'app/src/routes/machines/+page.svelte',
			'app/src/lib/components/AgentSidebar.svelte',
			'README.md',
			'docs/wiki/USAGE.md'
		];
		expect(controlPlaneHits(free, re)).toEqual([]);
	});
	it('검사 — 바뀐 파일에 맞는 단계만', () => {
		const rules = load('example').checks;
		const p = planChecks(rules, files('app/src/routes/llm/+page.svelte', 'bin/vibe-ai-agentd', 'relay/x.mjs', 'guard/guard.py'), {
			base: 'main',
			pg: false
		});
		expect(p.steps.map((s) => s.label).sort()).toEqual(
			['JS 문법', '관문 시험', '검사기 정책 시험', '셸 문법', '앱 타입·시험', '충돌 표식 없음', '파이썬 문법'].sort()
		);
		const g = planChecks(rules, files('targets/example/.local_llm/settings.json'), { base: 'main', pg: false });
		expect(g.steps.map((s) => s.label).sort()).toEqual(['JSON 문법', '검사기 정책 시험', '충돌 표식 없음'].sort());
	});
});

describe('연속 실행의 사이클 병합 [2026-12-12 사용자 승인]', () => {
	it('대상 설정이 켤 때만 — 견본 대상은 켜고, 예시 대상(vibe-ai 자기 수정)은 사람 버튼', () => {
		expect(load('demo').auto_merge?.on).toBe(true);
		expect(load('example').auto_merge?.on ?? false).toBe(false);
	});
	it('hold_re — 코어·워커·공용 모듈·상태·배포·DB 스키마·의존성·웹은 사람 검토 · 연구 문서·독립 모듈·연구 스크립트는 자동', () => {
		const re = new RegExp(load('demo').auto_merge!.hold_re!);
		for (const f of ['apps/core/src/live/a.rs', 'apps/worker-a/x.ts', 'modules/shared/x.rs', 'state/a.json', 'bin/deploy', 'Cargo.lock', 'apps/web/src/x.ts', 'db/migrations/1.sql'])
			expect(re.test(f), f).toBe(true);
		for (const f of ['modules/standalone/x.rs', 'docs/wiki/research/a.md', 'bin/research/batch/run.sh', 'scripts/src/research/x.mjs'])
			expect(re.test(f), f).toBe(false);
	});
	it('auto_merge 가 깨졌으면 설정 오류', () => {
		expect(() => parseTargetConfig({ auto_merge: { on: 'yes' } }, 'f', 'x')).toThrow(/auto_merge\.on/);
		expect(() => parseTargetConfig({ auto_merge: { on: true, hold_re: '(' } }, 'f', 'x')).toThrow(/hold_re/);
	});
});

describe('샌드박스 밖 명령 허용 목록 host_commands [2026-12-17]', () => {
	const parse = (v: unknown) => parseTargetConfig({ host_commands: v }, 'x.json', 'r');
	it('없으면 빈 목록 · 기본 시간 · 상한 · _ 로 시작하는 설명 키는 건너뛴다', () => {
		expect(parse(undefined).host_commands).toEqual({});
		expect(parse({ _why: '설명', 'daily-check': { cmd: ['bin/daily-check'] } }).host_commands).toEqual({
			'daily-check': { cmd: ['bin/daily-check'], label: 'bin/daily-check', timeout_s: 600, max_bytes: 200_000, model: false }
		});
	});
	it('저장소 밖 · 절대 경로 · 셸 문자 · 틀린 키 · 범위 밖 시간 = 설정 오류', () => {
		expect(() => parse({ w: { cmd: ['../x'] } })).toThrow(/상대 경로/);
		expect(() => parse({ w: { cmd: ['bin/../../x'] } })).toThrow(/상대 경로/);
		expect(() => parse({ w: { cmd: ['/bin/sh'] } })).toThrow(/상대 경로/);
		expect(() => parse({ w: { cmd: ['bin/x', '$(rm)'] } })).toThrow(/쓸 수 없는 문자/);
		expect(() => parse({ w: { cmd: ['bin/x', 'a;b'] } })).toThrow(/쓸 수 없는 문자/);
		expect(() => parse({ W: { cmd: ['bin/x'] } })).toThrow(/키는/);
		expect(() => parse({ w: { cmd: [] } })).toThrow(/문자열 배열/);
		expect(() => parse({ w: { cmd: ['bin/x'], timeout_s: 5 } })).toThrow(/10~3600/);
		expect(parse({ w: { cmd: ['bin/daily-check', '--only', 'db,disk'] } }).host_commands.w.cmd).toEqual(['bin/daily-check', '--only', 'db,disk']);
	});
	it('model · args_re · 옛 이름 schedule_commands = 설정 오류', () => {
		const c = parse({ w: { cmd: ['bin/x'], model: true, args_re: '--only [a-z,]+' } }).host_commands.w;
		expect(c.model).toBe(true);
		expect(c.args_re).toBe('--only [a-z,]+');
		expect(() => parse({ w: { cmd: ['bin/x'], model: 'yes' } })).toThrow(/model 은 true\/false/);
		expect(() => parse({ w: { cmd: ['bin/x'], args_re: '(' } })).toThrow(/args_re 정규식/);
		expect(() => parseTargetConfig({ schedule_commands: {} }, 'x.json', 'r')).toThrow(/host_commands 로 이름이 바뀌었다/);
	});
});
