// [WHY 2026-12-10] 사용자 «일하는 중인데 거의 멈춰 있고 105 t/s 그대로 — 좀 더 인터렉티브하게». 모델이 쉬는 동안(명령 실행·sleep 대기)에도
//   «최근 t/s» 만 보여 서 무엇을 기다리는지 알 수 없었다. 사건 흐름에서 «지금 하는 일»을 뽑는다(순수 함수 · vitest agent-activity.test.ts):
//   마지막 tool 사건에 짝(tool_result)이 아직 없으면 = 명령 실행 중(그 명령 · 시작 시각 · `sleep N` 이면 남은 시간),
//   아니면 = 모델 차례(생각·생성 — 속도는 Basalt 실시간 값이 채운다).
export type Activity =
	| { kind: 'tool'; name: string; summary: string; since: number; sleepSec: number | null }
	| { kind: 'model'; since: number };

type Ev = { t: string; ts?: unknown; id?: unknown; name?: unknown; input?: unknown; [k: string]: unknown };

const tsOf = (e: Ev) => (typeof e.ts === 'number' ? e.ts : Number(e.ts) || 0);

function commandOf(input: unknown): string {
	if (input && typeof input === 'object') {
		const o = input as Record<string, unknown>;
		for (const k of ['command', 'description', 'file_path', 'pattern', 'url', 'prompt'])
			if (typeof o[k] === 'string' && o[k]) return o[k] as string;
	}
	return typeof input === 'string' ? input : '';
}

export function currentActivity(events: readonly Ev[]): Activity | null {
	const done = new Set<unknown>();
	for (let i = events.length - 1; i >= 0; i--) {
		const e = events[i];
		if (e.t === 'tool_result') done.add(e.id);
		else if (e.t === 'tool') {
			if (done.has(e.id)) break; // 끝난 명령 — 그 뒤는 모델 차례
			const cmd = commandOf(e.input).replace(/\s+/g, ' ').trim();
			const sl = /^sleep\s+(\d+(?:\.\d+)?)\b/.exec(cmd);
			return { kind: 'tool', name: typeof e.name === 'string' ? e.name : '도구', summary: cmd, since: tsOf(e), sleepSec: sl ? Number(sl[1]) : null };
		} else if (['text', 'think', 'usage', 'status', 'log', 'user', 'auto_cycle'].includes(e.t)) {
			// 모델 차례 — 가장 최근 사건 시각부터(마지막 tool_result 나 응답 조각 뒤로 흐른 시간)
			return { kind: 'model', since: tsOf(events[events.length - 1]) || tsOf(e) };
		}
	}
	const last = events[events.length - 1];
	return last ? { kind: 'model', since: tsOf(last) } : null;
}

/** 경과 «1:23» · 한 시간 넘으면 «1:02:03». */
export function fmtElapsed(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const ss = String(s % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
