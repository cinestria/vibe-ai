// [WHY 2026-12-17] 로컬 에이전트 예약 — 카드의 «여유»(잡)와 «모델 자리»(Basalt 관문)가 잡 대기열 셈과 같게 갈리는지.
import { describe, expect, it } from 'vitest';
import { budgetSplit } from './host-budget';

describe('budgetSplit', () => {
	it('예약이 꺼져 있으면 둘이 같다', () => {
		expect(budgetSplit(116, 102, 0, null)).toEqual({ agentReserveGb: null, heldGb: 0, freeGb: 14, agentRoomGb: 14 });
		expect(budgetSplit(116, 102, 0, 0).agentReserveGb).toBe(null);
	});
	it('모델이 내려가 있으면 예약만큼 잡 여유가 준다 — 모델 자리는 그대로', () => {
		expect(budgetSplit(116, 40, 0, 50)).toEqual({ agentReserveGb: 50, heldGb: 50, freeGb: 26, agentRoomGb: 76 });
	});
	it('모델이 올라가면 실측이 예약을 대신한다 — 두 번 세지 않는다', () => {
		expect(budgetSplit(116, 40, 44, 50)).toEqual({ agentReserveGb: 50, heldGb: 6, freeGb: 26, agentRoomGb: 32 });
		expect(budgetSplit(116, 40, 60, 50)).toEqual({ agentReserveGb: 50, heldGb: 0, freeGb: 16, agentRoomGb: 16 });
	});
	it('잡이 이미 예약 자리를 쓰고 있으면 잡 여유가 음수 — 새 잡은 안 든다', () => {
		expect(budgetSplit(116, 102, 0, 50).freeGb).toBe(-36);
	});
});
