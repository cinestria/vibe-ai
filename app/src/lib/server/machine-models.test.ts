import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// [WHY 2026-12-19] 사용자 «모델 목록 자체를 machine.json으로 빼줘» — 머신 상태 «AI 모델» 칸의 목록 = machine.json hosts.<h>.models.
//   없으면 기본(Basalt + 나노 폴더가 있으면 나노) · 있으면 그대로 · 이상하면 읽을 때 던진다(fail-loud). 시험용 설정은 VIBE_AI_MACHINE.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-models-'));
const host = (n: string, extra: Record<string, unknown> = {}) => ({ label: n, ssh: n, gate_route: n, sched: n, wg: '10.0.0.9', units: `t-${n}`, ...extra });
let seq = 0;
async function load(gpu2: Record<string, unknown>, gpu1: Record<string, unknown> = {}) {
	const f = path.join(dir, `m${seq++}.json`);
	fs.writeFileSync(f, JSON.stringify({ hosts: { gpu1: host('gpu1', gpu1), gpu2: host('gpu2', gpu2) } }));
	process.env.VIBE_AI_MACHINE = f;
	vi.resetModules();
	return import('./machine');
}

describe('머신 설정 hosts.<h>.models', () => {
	afterAll(() => {
		delete process.env.VIBE_AI_MACHINE;
		fs.rmSync(dir, { recursive: true, force: true });
	});
	it('없으면 기본 — Basalt 하나, gpu2 에 나노 폴더가 있으면 나노도', async () => {
		let m = await load({});
		expect(m.hostModels('gpu2').map((x) => x.kind)).toEqual(['basalt']);
		m = await load({ nano: '~/n' });
		expect(m.hostModels('gpu2')).toEqual([
			{ id: 'basalt', kind: 'basalt', label: 'Qwen4 35B (Basalt)' },
			{ id: 'nano', kind: 'nano', label: 'Mistral 5 Nano (Basalt)' }
		]);
	});
	it('있으면 그 목록 그대로(순서 · 이름 · 설명)', async () => {
		const models = [
			{ id: 'nano', kind: 'nano', label: '나노', use: '설명' },
			{ id: 'q', kind: 'basalt', label: '큐웬' }
		];
		const m = await load({ nano: '~/n', models });
		expect(m.hostModels('gpu2')).toEqual(models);
	});
	it('gpu1 = 그림 서버 목록 뒤에 붙는 줄 — 기본은 나노 폴더가 있으면 나노만', async () => {
		expect((await load({})).hostModels('gpu1')).toEqual([]);
		expect((await load({}, { nano: '~/n' })).hostModels('gpu1').map((x) => x.kind)).toEqual(['nano']);
	});
	it('빈 목록이면 칸이 빈다', async () => {
		const m = await load({ models: [] });
		expect(m.hostModels('gpu2')).toEqual([]);
	});
	it('이상한 목록은 읽을 때 던진다', async () => {
		const bad = async (gpu2: Record<string, unknown>, gpu1: Record<string, unknown> = {}) => (await load(gpu2, gpu1)).machine();
		await expect(bad({ models: {} })).rejects.toThrow(/목록/);
		await expect(bad({ models: [{ id: 'x', kind: 'ollama', label: 'x' }] })).rejects.toThrow(/kind/);
		await expect(bad({ models: [{ id: 'a b', kind: 'basalt', label: 'x' }] })).rejects.toThrow(/id/);
		await expect(bad({ models: [{ id: 'x', kind: 'basalt', label: 'x' }, { id: 'x', kind: 'nano', label: 'y' }] })).rejects.toThrow(/겹친다/);
		await expect(bad({ models: [{ id: 'x', kind: 'basalt' }] })).rejects.toThrow(/label/);
		await expect(bad({}, { models: [{ id: 'n', kind: 'nano', label: 'n' }] })).rejects.toThrow(/나노 설치 폴더/);
		await expect(bad({}, { nano: '~/n', models: [{ id: 'q', kind: 'basalt', label: 'q' }] })).rejects.toThrow(/그림 서버/);
	});
});
