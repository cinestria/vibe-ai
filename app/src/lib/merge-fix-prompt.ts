/**
 * [WHY 2026-12-10] 병합 다이얼로그 «Qwen 에게 수정 요청» — 병합 전 검사가 실패하면 같은 실행으로 보낼 지시문을 조립한다.
 *  검사 명령은 단계마다 머리 줄(`▶ <단계>`)을 찍고 처음 실패에서 멈춘다(`./server/local-agent-checks`) — 출력에서 마지막으로
 *  나온 ▶ 줄이 실패한 단계다. 지시문 조립은 순수 함수로 두른다(시험 merge-fix-prompt.test.ts).
 */

/** 출력 꼬리 줄 수(마지막 N 줄) — 지시문에 넣는 자르는 양. */
export const FIX_TAIL = 60;

/** 실패 단계 이름 — 출력에서 마지막으로 나온 `▶ ` 줄의 라벨. ▶ 줄이 없으면 null. */
export function fixStepLabel(lines: readonly string[]): string | null {
	let label: string | null = null;
	for (const l of lines) {
		const m = /^▶ (.+)$/.exec(l.trim());
		if (m) label = m[1].trim();
	}
	return label;
}

/** 펜스 — 출력에 백틱이 들어 있으면 가장 긴 연속보다 길어야 펜스가 깨지지 않는다(최소 3개). */
function fenceFor(text: string): string {
	let run = 0;
	let max = 0;
	for (const ch of text) {
		run = ch === '`' ? run + 1 : 0;
		if (run > max) max = run;
	}
	return '`'.repeat(Math.max(3, max + 1));
}

/** 지시문 조립 — 실패 단계 · 명령 · 출력 꼬리(마지막 tail 줄, 기본 60). step/cmd 를 못 구하면 «?» 로 넣는다. */
export function fixRequestPrompt(opts: {
	step: string | null;
	cmd: string;
	lines: readonly string[];
	tail?: number;
}): string {
	const { step, cmd, lines } = opts;
	const tail = opts.tail ?? FIX_TAIL;
	const out = lines.slice(-tail).join('\n');
	const fence = fenceFor(out);
	return (
		`병합 전 검사가 실패했다. 실패 단계: ${step?.trim() || '?'} · 명령: ${cmd.trim() || '?'} · 출력 꼬리(마지막 ${tail}줄):\n` +
		`${fence}\n${out}\n${fence} — 원인을 고치고 같은 검사를 워크트리에서 돌려 통과를 확인한 뒤 커밋하라. ` +
		`검사 명령 자체가 잘못됐다고 판단되면 고치지 말고 그 이유를 보고하라.`
	);
}
