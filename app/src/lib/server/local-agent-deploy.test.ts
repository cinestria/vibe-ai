// [WHY 2026-12-07] 배포 제안 허용 목록이 넓어지면 모델이 실자금 경로에 임의 인자를 실을 수 있다 — 경계를 시험으로 잠근다.
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { MAX_PROPOSALS, deployLines, parseDeploy as parse, pickRef, rejectChain, stagingArgs, stagingGap, stagingRuleLines } from './local-agent-deploy';

// [WHY 2026-12-11] 허용 목록 = 대상 설정 — 시험용 견본 대상(app/test/fixtures/demo/.local_llm/vibe-ai.json)으로 경계를 잠근다.
const CFG = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../test/fixtures/demo/.local_llm/vibe-ai.json'), 'utf8')).deploy;
const parseDeploy = (l: string) => parse(l, CFG);

describe('parseDeploy', () => {
	it('허용 목록의 명령과 정해진 인자만 받는다', () => {
		expect(parseDeploy('bin/deploy-svc-exec staging')).toEqual({ script: 'deploy-svc-exec', args: ['staging'], money: false });
		expect(parseDeploy('bin/deploy-svc-exec prod-a --dry-run')).toMatchObject({ money: true, args: ['prod-a', '--dry-run'] });
		expect(parseDeploy('bin/deploy-live-a')).toMatchObject({ money: true, args: [] });
		expect(parseDeploy('./bin/deploy-crawler --dry-run')).toMatchObject({ money: false });
		expect(parseDeploy('bin/deploy-paper')).toEqual({ script: 'deploy-paper', args: [], money: false });
	});
	it('올릴 판 규칙은 대상마다 다르지 않다 — 검증 결과에 병합 예외가 실리지 않는다', () => {
		for (const l of ['bin/deploy-svc-exec staging', 'bin/deploy-svc-exec prod-a', 'bin/deploy-live-a'])
			expect(parseDeploy(l), l).not.toHaveProperty('needsMerge');
		expect(JSON.stringify(CFG.targets)).not.toContain('needs_merge');
	});
	it('목록 밖·자유 인자·DEPLOY_REF 를 거부한다', () => {
		for (const bad of [
			'bin/deploy-svc-hub --bootstrap',
			'bin/deploy-svc-exec',
			'bin/deploy-svc-exec prod',
			'bin/deploy-svc-exec staging DEPLOY_REF=abc',
			'bin/deploy-svc-exec staging; rm -rf /',
			'bin/deploy-live-a --dry-run',
			'bin/deploy-paper --dry-run',
			'bash bin/deploy-live-a',
			'bin/../bin/deploy-live-a',
			'ALLOW_ROLLBACK=1 bin/deploy-live-b'
		])
			expect(typeof parseDeploy(bad), bad).toBe('string');
	});
});

// [WHY 2026-12-12] 예시 대상(targets/example = vibe-ai 자신) — 데몬 판 올리기(bin/deploy-agentd)만 · 인자는 --dry-run 뿐(데몬이 하나라 대상 인자가 없다).
const SELF = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../targets/example/.local_llm/vibe-ai.json'), 'utf8')).deploy;
describe('parseDeploy — 예시 대상(vibe-ai 자신 · 데몬 판 올리기)', () => {
	it('인자 없이 또는 --dry-run 만 받는다', () => {
		expect(parse('bin/deploy-agentd', SELF)).toEqual({ script: 'deploy-agentd', args: [], money: false });
		expect(parse('bin/deploy-agentd --dry-run', SELF)).toMatchObject({ args: ['--dry-run'] });
	});
	it('대상 인자(옛 모양)·자유 인자·다른 스크립트는 거부한다', () => {
		for (const bad of ['bin/deploy-agentd vibe-ai', 'bin/deploy-agentd prod', 'bin/deploy-agentd main', 'bin/vibe-ai-agentd upgrade', 'bin/deploy-agentd; kill 1'])
			expect(typeof parse(bad, SELF), bad).toBe('string');
	});
});

// [WHY 2026-12-12] 올릴 판 규칙 한 벌 — 잠기는 상태는 «main 에 없는 커밋이 있다» 하나뿐이고, 그 밖엔 언제나 main 위의 sha 하나가 정해진다.
describe('pickRef — 올릴 판', () => {
	const M = 'a'.repeat(40);
	const P = 'b'.repeat(40);
	it('병합 안 된 커밋이 있으면 잠긴다 — 예전에 병합한 적이 있어도', () => {
		expect(pickRef({ own: 2, pin: P })).toHaveProperty('blocked');
		expect(pickRef({ own: 1, merged: M, pin: P })).toHaveProperty('blocked');
	});
	it('병합됐으면 병합 sha — 제안 때의 main 보다 먼저다', () => {
		expect(pickRef({ own: 0, merged: M, pin: P })).toEqual({ ref: M, kind: 'merged' });
	});
	it('병합할 것이 없으면 제안 때의 main', () => {
		expect(pickRef({ own: 0, pin: P })).toEqual({ ref: P, kind: 'pin' });
	});
	it('main 을 못 읽은 제안은 잠긴다 — 누를 때 main 을 대신 읽지 않는다', () => {
		expect(pickRef({ own: 0 })).toHaveProperty('blocked');
	});
});

describe('deployLines — 답의 배포 블록 전부', () => {
	it('한 블록의 여러 줄 · 여러 블록을 순서대로 모은다', () => {
		const t = 'staging 먼저:\n```deploy\nbin/deploy-svc-exec staging\n\nbin/deploy-svc-exec prod-a\n```\n그다음:\n```deploy\nbin/deploy-svc-exec prod-b\n```\n';
		expect(deployLines(t)).toEqual(['bin/deploy-svc-exec staging', 'bin/deploy-svc-exec prod-a', 'bin/deploy-svc-exec prod-b']);
	});
	it('배포 블록이 아니면 줍지 않는다', () => {
		expect(deployLines('```bash\nbin/deploy-live-a\n```\nbin/deploy-live-a')).toEqual([]);
		expect(MAX_PROPOSALS).toBeGreaterThanOrEqual(3);
	});
});

// [WHY 2026-12-14] 사용자 «배포할때 거부 기능이 없네?» — 거부의 범위를 잠근다(돈 경로 카드가 거부 뒤에 열린 채 남지 않게).
describe('rejectChain', () => {
	const chain = (sa = 'proposed', sb = 'proposed', sc = 'proposed') => [
		{ id: 'a', state: sa },
		{ id: 'b', state: sb, after: 'a' },
		{ id: 'c', state: sc, after: 'b' },
		{ id: 'x', state: 'proposed' } // 다른 답의 제안 — 순서와 무관
	];
	it('앞을 거부하면 뒤에 매달린 제안까지 닫는다(순서와 무관한 제안은 둔다)', () => {
		expect(rejectChain(chain(), 'a')).toEqual(['a', 'b', 'c']);
		expect(rejectChain(chain(), 'b')).toEqual(['b', 'c']);
		expect(rejectChain(chain(), 'x')).toEqual(['x']);
	});
	it('실패·결과 모름 카드도 거부할 수 있다', () => {
		expect(rejectChain(chain('fail'), 'a')).toEqual(['a', 'b', 'c']);
		expect(rejectChain(chain('ok', 'lost'), 'b')).toEqual(['b', 'c']);
	});
	it('도는 중 · 끝난 · 이미 거부한 · 없는 제안은 거부하지 않는다', () => {
		expect(rejectChain(chain('running'), 'a')).toMatch(/running/);
		expect(rejectChain(chain('ok'), 'a')).toMatch(/ok/);
		expect(rejectChain(chain('rejected'), 'a')).toBe('이미 거부했다');
		expect(rejectChain(chain(), 'zz')).toBe('없는 배포 제안이다');
	});
});

// [WHY 2026-12-14] 사용자 «왜 시험 대상에 먼저 배포하자고 제안을 안 했지?» — 실자금 줄은 같은 스크립트의 시험 대상이 먼저여야 카드가 된다.
describe('stagingGap — 시험 대상 먼저', () => {
	const P = (l: string) => {
		const p = parseDeploy(l);
		if (typeof p === 'string') throw new Error(p);
		return p;
	};
	const st = { script: 'deploy-svc-exec', args: ['staging'] };
	it('시험 대상 인자 = money.except_first ∩ first', () => {
		expect(stagingArgs(CFG.targets['deploy-svc-exec'])).toEqual(['staging']);
		expect(stagingArgs(CFG.targets['deploy-live-a'])).toEqual([]);
		expect(stagingArgs(CFG.targets['deploy-paper'])).toEqual([]);
	});
	it('앞에 시험 대상 줄이 없으면 실자금 줄을 막는다', () => {
		expect(stagingGap(P('bin/deploy-svc-exec prod-a'), CFG, [])).toMatch(/staging/);
		expect(stagingGap(P('bin/deploy-svc-exec prod-b'), CFG, [{ script: 'deploy-svc-exec', args: ['prod-a'] }])).toMatch(/staging/);
	});
	it('앞 줄 또는 이 실행에서 성공한 시험 대상이 있으면 받는다', () => {
		expect(stagingGap(P('bin/deploy-svc-exec prod-a'), CFG, [st])).toBeUndefined();
		expect(stagingGap(P('bin/deploy-svc-exec prod-b'), CFG, [st, { script: 'deploy-svc-exec', args: ['prod-a'] }])).toBeUndefined();
	});
	it('드라이런 시험 대상은 채우지 않고, 드라이런 실자금 줄은 요구하지 않는다', () => {
		expect(stagingGap(P('bin/deploy-svc-exec prod-a'), CFG, [{ script: 'deploy-svc-exec', args: ['staging', '--dry-run'] }])).toMatch(/staging/);
		expect(stagingGap(P('bin/deploy-svc-exec prod-a --dry-run'), CFG, [])).toBeUndefined();
	});
	it('다른 스크립트의 시험 대상은 세지 않는다 · 시험 대상이 없는 스크립트·시험 대상 자신은 막지 않는다', () => {
		expect(stagingGap(P('bin/deploy-svc-exec prod-a'), CFG, [{ script: 'deploy-crawler', args: ['staging'] }])).toMatch(/staging/);
		expect(stagingGap(P('bin/deploy-live-a'), CFG, [])).toBeUndefined();
		expect(stagingGap(P('bin/deploy-svc-exec staging'), CFG, [])).toBeUndefined();
	});
	it('안내문은 시험 대상이 있는 스크립트마다 한 줄', () => {
		const l = stagingRuleLines(CFG);
		expect(l).toHaveLength(1);
		expect(l[0]).toContain('bin/deploy-svc-exec staging');
		expect(l[0]).toContain('prod-a · prod-b');
		expect(stagingRuleLines(SELF)).toEqual([]);
	});
});
