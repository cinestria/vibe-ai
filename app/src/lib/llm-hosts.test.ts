// [WHY 2026-12-10] 작업 호스트 상자의 글자 — 맥 예비(hosts/mac-llm) «올라감»/«내려감» · Basalt 말(«올라감»/«올리는 중»/«대기»/«닿지 않음»)은 그대로.
import { describe, expect, it } from 'vitest';
import { LLM_HOSTS, hostAllowed, hostForModel, hostOptionLabel, modelOptionLabel, thinkForModel } from './llm-hosts';

const MAC_LABEL = LLM_HOSTS.find((h) => h.v === 'mac')!.label;
const hosts = [
	{ host: 'gpu1', reachable: true, loaded: true, loading: false, running: 1, queued: 0 },
	{ host: 'gpu2', reachable: true, loaded: false, loading: false, running: 0, queued: 0 }
];

describe('LLM_HOSTS — 선택지', () => {
	it('auto · gpu1 · gpu2 · mac', () => {
		expect(LLM_HOSTS.map((h) => h.v)).toEqual(['auto', 'gpu1', 'gpu2', 'mac']);
	});
	it('맥 라벨 = «맥 · 예비(oMLX) · 64K»', () => {
		expect(MAC_LABEL).toBe('맥 · 예비(oMLX) · 64K');
	});
});

describe('hostOptionLabel', () => {
	it('auto = «작업 호스트: 자동» — 상태를 보지 않는다', () => {
		expect(hostOptionLabel('auto', '자동', [], true)).toBe('작업 호스트: 자동');
		expect(hostOptionLabel('auto', '자동', hosts, false)).toBe('작업 호스트: 자동');
	});
	it('[WHY 2026-12-10] auto label 인자 = «자동(gpu1)» 처럼 붙인 글자(Code 헤더가 이 실행의 호스트를 보여 줄 때)', () => {
		expect(hostOptionLabel('auto', '자동(gpu1)', hosts, true)).toBe('작업 호스트: 자동(gpu1)');
		expect(hostOptionLabel('auto', '자동(mac)', [], null)).toBe('작업 호스트: 자동(mac)');
	});
	it('mac = 라벨 + «올라감»/«내려감»', () => {
		expect(hostOptionLabel('mac', MAC_LABEL, [], true)).toBe('작업 호스트: 맥 · 예비(oMLX) · 64K · 올라감');
		expect(hostOptionLabel('mac', MAC_LABEL, [], false)).toBe('작업 호스트: 맥 · 예비(oMLX) · 64K · 내려감');
	});
	it('mac 상태를 못 물으면(조회 실패 전) 라벨만 — «올라감/내려감» 안 붙인다', () => {
		expect(hostOptionLabel('mac', MAC_LABEL, [], null)).toBe('작업 호스트: 맥 · 예비(oMLX) · 64K');
		expect(hostOptionLabel('mac', MAC_LABEL, [], undefined)).toBe('작업 호스트: 맥 · 예비(oMLX) · 64K');
	});
	it('mac 에는 Basalt 말이 붙지 않는다(«대기»/«닿지 않음»/«올리는 중» 아님)', () => {
		expect(hostOptionLabel('mac', MAC_LABEL, [], false)).not.toMatch(/대기|닿지 않음|올리는 중/);
	});
	it('Basalt 호스트는 예전 말 그대로 — 올라감(부하) · 대기 · 닿지 않음', () => {
		expect(hostOptionLabel('gpu1', 'gpu1', hosts)).toBe('작업 호스트: gpu1 · 올라감 (1)');
		expect(hostOptionLabel('gpu2', 'gpu2', hosts)).toBe('작업 호스트: gpu2 · 대기');
		expect(hostOptionLabel('gpu1', 'gpu1', [{ ...hosts[0], reachable: false }])).toBe('작업 호스트: gpu1 · 닿지 않음');
		expect(hostOptionLabel('gpu2', 'gpu2', [{ ...hosts[1], loading: true }])).toBe('작업 호스트: gpu2 · 올리는 중');
	});
});
describe('모델이 정하는 호스트(미스트랄 5 나노 = gpu2)', () => {
	const models = [
		{ name: 'qwen4-35b-a3b', ctx: 1048576, vision: true },
		{ name: 'mistral-5-nano', ctx: 131072, vision: false, hosts: ['gpu2'] }
	];
	it('Basalt 모델은 어느 호스트든', () => {
		for (const v of ['auto', 'gpu1', 'gpu2', 'mac']) expect(hostAllowed(v, 'qwen4-35b-a3b', models)).toBe(true);
	});
	it('나노는 자동 · gpu2 만', () => {
		expect(['auto', 'gpu1', 'gpu2', 'mac'].filter((v) => hostAllowed(v, 'mistral-5-nano', models))).toEqual(['auto', 'gpu2']);
	});
	it('모델을 나노로 바꾸면 gpu1 · 맥 → 자동, gpu2 는 그대로', () => {
		expect(hostForModel('gpu1', 'mistral-5-nano', models)).toBe('auto');
		expect(hostForModel('mac', 'mistral-5-nano', models)).toBe('auto');
		expect(hostForModel('gpu2', 'mistral-5-nano', models)).toBe('gpu2');
	});
	it('목록에 없는 모델은 막지 않는다(서버가 판정)', () => {
		expect(hostAllowed('gpu1', 'unknown', models)).toBe(true);
	});
	it('선택지 글자', () => {
		expect(modelOptionLabel(models[0])).toBe('qwen4-35b-a3b · NVFP4 · 1M 컨텍스트 · 이미지');
		expect(modelOptionLabel(models[1], (h) => (h === 'gpu2' ? '둘째' : h), false)).toBe(
			'mistral-5-nano · MXFP4 · 128K 컨텍스트 · 둘째 전용 · 내려감(첫 요청 몇 분)'
		);
		expect(modelOptionLabel(models[1], undefined, true)).toBe('mistral-5-nano · MXFP4 · 128K 컨텍스트 · gpu2 전용 · 올라감');
	});
});

describe('thinkForModel', () => {
	it('기본값 그대로면 새 모델의 기본값으로 따라간다', () => {
		expect(thinkForModel('high', 'qwen4-35b-a3b', 'mistral-5-nano')).toBe('low');
		expect(thinkForModel('low', 'mistral-5-nano', 'qwen4-35b-a3b')).toBe('high');
		expect(thinkForModel('high', '', 'mistral-5-nano')).toBe('low');
	});
	it('사람이 고른 다른 값은 그대로 둔다', () => {
		expect(thinkForModel('false', 'qwen4-35b-a3b', 'mistral-5-nano')).toBe('false');
		expect(thinkForModel('high', 'mistral-5-nano', 'qwen4-35b-a3b')).toBe('high');
		expect(thinkForModel('medium', 'qwen4-35b-a3b', 'qwen4-35b-a3b')).toBe('medium');
	});
});
