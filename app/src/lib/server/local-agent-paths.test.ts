// [WHY 2026-12-10] «실행마다 폴더 하나» 경로 해석 — ./local-agent-paths.ts 의 시험(vitest · 순수 노드).
import { describe, expect, it } from 'vitest';
import path from 'path';
import { qwenBase, newRunRoot, runPaths } from './local-agent-paths';

const QWEN_BASE = qwenBase(null); // null = 기본 대상(VIBE_AI_DATA)

describe('runPaths — 새 실행(root 있음)', () => {
	it('작업 폴더 = root/demo-repo · tmp 는 root 안 · bg 는 root 밖(runs/<id>.bg — 모델 쓰기 범위 밖)', () => {
		const p = runPaths({ id: 'r1', wt: '/어디든/root/demo-repo', root: '/base/sandbox/r1' });
		expect(p.root).toBe('/base/sandbox/r1');
		expect(p.wt).toBe(path.join('/base/sandbox/r1', 'demo-repo'));
		expect(p.tmp).toBe(path.join('/base/sandbox/r1', 'tmp'));
		expect(p.bg).toBe(path.join(QWEN_BASE, 'runs', 'r1.bg'));
		expect(p.bg.startsWith('/base/sandbox/r1')).toBe(false);
	});

	it('wt 를 주어도 root 에서 파생한다(root 가 진리 · 이름만 wt 의 끝)', () => {
		const p = runPaths({ id: 'r1', wt: '/옛/경로/demo-repo', root: '/base/sandbox/r1' });
		expect(p.wt).toBe(path.join('/base/sandbox/r1', 'demo-repo'));
	});
});

describe('runPaths — 옛 실행(root 없음)', () => {
	it('작업 폴더 = meta.wt 그대로 · bg = runs/<id>.bg · tmp 없음', () => {
		const p = runPaths({ id: 'old1', wt: '/base/wt/old1' });
		expect(p.root).toBeUndefined();
		expect(p.wt).toBe('/base/wt/old1');
		expect(p.tmp).toBeUndefined();
		expect(p.bg).toBe(path.join(QWEN_BASE, 'runs', 'old1.bg'));
	});
});

describe('newRunRoot', () => {
	it('실행 폴더 = sandbox/<id>', () => {
		expect(newRunRoot('r1', null)).toBe(path.join(QWEN_BASE, 'sandbox', 'r1'));
	});
});