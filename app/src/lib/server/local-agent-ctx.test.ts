import { describe, expect, it } from 'vitest';
import { lastCtxFromTranscript, transcriptPath } from './local-agent-ctx';

const a = (u: object, extra: object = {}) => JSON.stringify({ type: 'assistant', message: { usage: u }, ...extra });

describe('lastCtxFromTranscript', () => {
	it('마지막 주 assistant usage = input + cache_read + cache_creation', () => {
		const t = [a({ input_tokens: 10, cache_read_input_tokens: 100 }), a({ input_tokens: 84, cache_read_input_tokens: 91251, cache_creation_input_tokens: 5 })].join('\n');
		expect(lastCtxFromTranscript(t)).toBe(91340);
	});
	it('사이드체인·user·잘린 줄은 건너뛴다', () => {
		const t = [a({ input_tokens: 7 }), a({ input_tokens: 999 }, { isSidechain: true }), JSON.stringify({ type: 'user', message: { usage: { input_tokens: 5 } } }), '{"type":"assistant","usage"'].join('\n');
		expect(lastCtxFromTranscript(t)).toBe(7);
	});
	it('없으면 null', () => {
		expect(lastCtxFromTranscript('')).toBeNull();
		expect(lastCtxFromTranscript(a({}))).toBeNull();
	});
});

describe('transcriptPath', () => {
	it('작업 폴더 경로의 영숫자 밖 = -', () => {
		expect(transcriptPath('/Users/u/.local/share/demo-repo/qwen-local/wt/20261210-125449-ism9', 'S', '/H')).toBe(
			'/H/.claude/projects/-Users-u--local-share-demo-repo-qwen-local-wt-20261210-125449-ism9/S.jsonl'
		);
	});
});
