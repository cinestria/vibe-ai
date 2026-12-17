import { describe, expect, it } from 'vitest';
import path from 'path';
import { controlGate, controlPlaneHits, controlPlaneRe } from './local-agent-control';

const cfgDir = path.resolve(__dirname, '../../../test/fixtures/demo/.local_llm'); // 시험용 견본 대상의 정책 — 입력 경로도 그 (가상) 저장소 기준
describe('울타리 병합 관문', () => {
	const re = controlPlaneRe(cfgDir);
	it('정책 파일의 정규식이 실행기·검사기·중계·정책을 잡고 일반 파일은 놓아준다', () => {
		expect(controlPlaneHits(['bin/qwen-local', 'bin/qwen-local-sandbox', 'bin/agent-bg', '.claude/local-model/guard.py', '.local_llm/settings.json',
			'bin/mac-wg', 'scripts/src/lib/remote-op-core.mjs', 'apps/web/src/lib/server/local-agent.ts', 'apps/web/src/routes/api/agent/runs/+server.ts'], re)).toHaveLength(9);
		expect(controlPlaneHits(['modules/standalone/x.rs', 'docs/wiki/llm/USAGE.md', 'apps/web/src/routes/report/+page.svelte', 'bin/research/batch/run.sh'], re)).toEqual([]);
	});
	it('울타리 파일이 있으면 검토 완료가 그 head 에 찍혀 있어야 연다', () => {
		expect(controlGate([], 'abc', undefined).ok).toBe(true);
		expect(controlGate(['bin/agent-bg'], 'abc', undefined).ok).toBe(false);
		expect(controlGate(['bin/agent-bg'], 'abc', 'abc').ok).toBe(true);
		const r = controlGate(['bin/agent-bg'], 'def', 'abc');
		expect(r.ok).toBe(false);
		expect(r.reason).toContain('다시 검토');
	});
});
