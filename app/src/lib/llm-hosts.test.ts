// [WHY 2026-12-10] 작업 호스트 상자의 글자 — 맥 예비(hosts/mac-llm) «올라감»/«내려감» · Basalt 말(«올라감»/«올리는 중»/«대기»/«닿지 않음»)은 그대로.
import { describe, expect, it } from 'vitest';
import { LLM_HOSTS, hostOptionLabel } from './llm-hosts';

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