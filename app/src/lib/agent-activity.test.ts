import { describe, expect, it } from 'vitest';
import { currentActivity, fmtElapsed } from './agent-activity';

describe('currentActivity — 지금 하는 일', () => {
	it('짝 없는 tool = 명령 실행 중(sleep N 이면 그 길이)', () => {
		const a = currentActivity([
			{ t: 'text', v: '대기', ts: 1 },
			{ t: 'tool', id: 'a', name: 'Bash', input: { command: 'sleep 200; bin/remote-op-agent jobs gpu2' }, ts: 1000 }
		]);
		expect(a).toEqual({ kind: 'tool', name: 'Bash', summary: 'sleep 200; bin/remote-op-agent jobs gpu2', since: 1000, sleepSec: 200 });
	});
	it('짝이 온 뒤 = 모델 차례(마지막 사건 시각부터)', () => {
		const a = currentActivity([
			{ t: 'tool', id: 'a', name: 'Bash', input: { command: 'ls' }, ts: 1000 },
			{ t: 'tool_result', id: 'a', ts: 1500 }
		]);
		expect(a).toEqual({ kind: 'model', since: 1500 });
	});
	it('여러 도구 중 하나가 아직이면 그것', () => {
		const a = currentActivity([
			{ t: 'tool', id: 'a', name: 'Read', input: { file_path: '/x' }, ts: 10 },
			{ t: 'tool', id: 'b', name: 'Grep', input: { pattern: 'foo' }, ts: 11 },
			{ t: 'tool_result', id: 'a', ts: 12 }
		]);
		expect(a?.kind).toBe('tool');
		expect(a && a.kind === 'tool' && a.name).toBe('Grep');
	});
	it('빈 기록', () => expect(currentActivity([])).toBeNull());
	it('경과 표기', () => {
		expect(fmtElapsed(83_000)).toBe('1:23');
		expect(fmtElapsed(3_723_000)).toBe('1:02:03');
	});
});
