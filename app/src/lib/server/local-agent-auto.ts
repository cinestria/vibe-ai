// [WHY 2026-12-10] 사용자 «한 턴이 끝나도 멈추지 않고 다음 사이클을 스스로 이어 가고, 사람이 언제든 멈출 수 있게» — 연속 실행.
// [WHY 2026-12-12] 사용자 «클로드에서 오토모드는 권한 자동모드이고 여기 vibe-ai 에서는 자동 진행모드 … 용어 정리가 필요» — 이름을 «오토모드» → «연속 실행»으로 바꿨다.
//   코드의 `auto` · `AutoState` · `autoMax` · 대상 폴더 `automode/` = 연속 실행(Claude Code auto mode 아님). 저장된 실행 기록 필드라 이름은 그대로 둔다.
//   실행마다 컨텍스트가 차므로(사이클당 60~95k/128k 실측) 같은 실행으로 이어가면 2~3 사이클 만에 넘친다 ⇒ 사이클마다 «새 실행»으로
//   이어 간다. 이어 갈지 말지 · 다음 사이클 지시 만들기 · 직전 보고 잘라 내기는 순수 함수로 두는다(local-agent-queue.ts 와 같은 이유).
import type { Ev } from './local-agent';

/** 실행에 붙는 연속 실행 상태 — prompt 는 사이클 1 의 «원래 지시» 그대로 · chainId 는 한 사슬 전체가 함께 쓰는 id(사슬 첫 실행 id). */
export type AutoState = {
	on: boolean; // 멈추면 false — 이번 턴은 끝까지 돌고 «다음 사이클»만 막는다
	prompt: string; // 원래 지시(사이클마다 같은 원본으로 다시 조립한다)
	cycle: number; // 지금 몇 번째 사이클인가(1부터)
	max: number; // 최대 사이클(1~50) · 0 = 무한([WHY 2026-12-12] 사용자 «사이클 제한없이 무한모드»)
	chainId: string; // 사슬 id = 사이클 1 의 실행 id — 멈춤 버튼이 같은 사슬 전체를 끈다
	prevId?: string; // 직전 사이클의 실행 id(사슬 첫 실행은 없다)
	stoppedReason?: string; // 왜 멈췄는지(마지막 턴이 실패했거나 시작 실패) — 화면이 보여 준다
	idle?: number; // 연속 «헛도는» 턴 수(커밋 0) — 무한일 때 AUTO_IDLE_LIMIT 에 닿으면 멈춘다
};

/** [WHY 2026-12-12] 무한 연속 실행의 안전띠 — 커밋 없이 끝난 턴이 연속 이만큼이면 사슬을 멈춘다
 *  (r2gv 사이클 1~2 처럼 검사기·중계에 막혀 아무것도 못 한 사이클이 무한히 쌓이지 않게). */
export const AUTO_IDLE_LIMIT = 3;

/** 사이클이 남았나 — max 0 = 무한. */
export function autoHasNext(a: { cycle: number; max: number }): boolean {
	return a.max === 0 || a.cycle < a.max;
}

/** 화면·지시용 최대 사이클 표기 — 0 이면 ∞. */
export function maxLabel(max: number): string {
	return max === 0 ? '∞' : String(max);
}

/** 턴 끝 «헛돎» 세기 — 커밋이 생겼으면 0 으로, 없으면 하나 더. 무한이고 한도에 닿으면 멈춤 사유를 돌려준다. */
export function countIdle(a: AutoState, committed: boolean): string | undefined {
	a.idle = committed ? 0 : (a.idle ?? 0) + 1;
	if (a.max === 0 && a.idle >= AUTO_IDLE_LIMIT)
		return `무한 연속 실행 — 커밋 없이 끝난 턴이 연속 ${a.idle}번이라 멈췄다(검사기·중계에 막혔는지 확인)`;
	return undefined;
}

/** 다음 사이클로 이어갈까 —(done · 대기열 빔 · 켜짐 · 사이클이 남음) 네 가지가 모두 참일 때만.
 *  [WHY 2026-12-10] 백그라운드 작업이 돌고 있으면 넘어가지 않는다 — 그 작업이 끝나면 «[백그라운드 작업 완료] …» 지시가
 *  같은 세션으로 이어 가므로(대기열) 사이클을 먼저 세면 그 지시와 겹친다. */
export function shouldAutoNext(meta: {
	status: string;
	queue?: readonly unknown[];
	auto?: AutoState | null;
	bgJobs?: readonly { status: string }[];
}): boolean {
	return (
		meta.status === 'done' &&
		!(meta.queue?.length ?? 0) &&
		!(meta.bgJobs ?? []).some((j) => j.status === 'running') &&
		!!meta.auto?.on &&
		!meta.auto.stoppedReason &&
		autoHasNext(meta.auto)
	);
}

/** 직전 실행의 «최종 보고» — 마지막 text 사건들에서 뒤로 모으되 join 의 줄바꿈까지 포함해 maxChars 를 넘지 않는다(초과분은 옛 쪽을 자른다). */
export function lastTexts(events: readonly Ev[], maxChars = 4000): string {
	const parts: string[] = [];
	let total = 0;
	for (let i = events.length - 1; i >= 0; i--) {
		const e = events[i];
		if (e.t !== 'text' || typeof e.v !== 'string') continue;
		const v = e.v.trim();
		if (!v) continue;
		const room = maxChars - total - (parts.length ? 1 : 0); // 사건 사이 줄바꿈도 센다
		if (room <= 0) break;
		parts.unshift(v.length > room ? v.slice(v.length - room) : v);
		total += Math.min(v.length, room) + (parts.length > 1 ? 1 : 0);
	}
	return parts.join('\n');
}

/** 다음 사이클의 지시 — 원래 지시 + 직전 사이클의 최종 보고(이어받는 문맥) + «반복하지 말 것». */
export function autoCyclePrompt(
	original: string,
	cycle: number,
	max: number,
	prevId: string,
	lastText: string
): string {
	return [
		original,
		'',
		`[연속 실행 사이클 ${cycle}/${maxLabel(max)}] 직전 사이클(${prevId})의 최종 보고:`,
		'```',
		lastText,
		'```',
		'직전 결과를 이어받아 다음 사이클을 진행하라. 이미 한 것은 반복하지 말 것.'
	].join('\n');
}
/** [WHY 2026-12-10] 사용자 «클로드처럼 한 세션에서 계속 돌아가게» — 다음 사이클을 «같은 실행(같은 세션 · --resume)» 의 이어서 지시로 넣는다.
 *  문맥은 세션에 그대로 있으니 직전 보고를 다시 붙이지 않는다. 원래 지시만 다시 싣는다 — 대화가 길어져 Claude Code 가 자동 압축하면
 *  처음 지시가 요약 속에서 흐려지기 때문이다(압축 창 = Basalt 1M · bin/qwen-local CTX_WIN). */
export function autoContinuePrompt(original: string, cycle: number, max: number): string {
	return [
		`[연속 실행 사이클 ${cycle}/${maxLabel(max)}] 같은 세션에서 다음 사이클을 이어서 진행하라. 이미 한 것(이 세션에서 한 사이클들)은 반복하지 말 것.`,
		'원래 지시(그대로):',
		'```',
		original,
		'```'
	].join('\n');
}

/** [WHY 2026-12-12] 사슬의 «계보» — 원래 지시의 첫 줄(빈 줄 빼고 · 200자). 판(헤드 v40 → v41)만 바뀐 같은 일은 첫 줄이 같다.
 *  연속 실행 실측: 병합 끝난 fo6l 이 «연속 실행 재개»로 되살아나 새 사슬 9w34 와 같은 발굴 로그 끝에 «사이클 N» 을 쓸 뻔했다. */
export function lineageKey(prompt: string): string {
	return (prompt.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 200);
}

/** 같은 계보로 «일하는 중»인 다른 사슬의 실행 id — 켜져 있고 · 멈춤 사유 없고 · 버리지 않았고 · (사이클이 남았거나 턴이 돈다). 없으면 undefined. */
export function lineageBusy(
	runs: readonly { id: string; status: string; auto?: AutoState | null }[],
	me: { id: string; chainId?: string },
	key: string
): string | undefined {
	if (!key) return undefined;
	return runs.find(
		(o) =>
			o.id !== me.id &&
			!!o.auto?.on &&
			!o.auto.stoppedReason &&
			o.auto.chainId !== me.chainId &&
			o.status !== 'discarded' &&
			(autoHasNext(o.auto) || o.status === 'running') &&
			lineageKey(o.auto.prompt) === key
	)?.id;
}

/** [WHY 2026-12-12] main 이 이 브랜치보다 앞섰을 때 다음 사이클 지시 앞에 붙는 안내 — 옛 HEAD 위에서 이미 끝난 일을 또 하지 않게.
 *  behind = 브랜치에 없는 main 커밋 수 · titles = 그 제목(병합 커밋 빼고 · 최근 것부터). behind 0 이면 빈 문자열. */
export function staleNote(
	st: { behind: number; titles: readonly string[] },
	sync: { merged?: boolean; conflicts?: readonly string[] } = {}
): string {
	if (!st.behind) return '';
	// [WHY 2026-12-12] 9w34 실측 — «git merge origin/main 하라»는 지시가 검사 훅의 사람 승인(git 상태 변경)으로 가 600초 멈춘 뒤 거부됐다.
	//   병합은 서버가 사이클 사이에 한다(syncRunWithMain) — 모델은 그 결과만 받는다.
	const how = sync.conflicts?.length
		? [
				'서버가 이 워크트리에서 `git merge origin/main` 을 시작했는데 충돌이 났다. 충돌 파일:',
				...sync.conflicts.map((f) => `- ${f}`),
				'먼저 각 파일의 <<<<<<< ======= >>>>>>> 구간을 양쪽 새 내용을 모두 살려 풀어라(기록 문서는 양쪽 절을 모두 남긴다).',
				'커밋 · git merge --abort · reset · checkout 은 하지 말 것 — 턴이 끝나면 서버가 병합 커밋을 만든다.'
			]
		: sync.merged
			? ['서버가 이미 origin/main 을 이 브랜치에 병합했다(병합 커밋 있음) — git merge 는 하지 말 것.']
			: ['서버가 main 을 병합하지 못했다(워크트리가 깨끗하지 않음) — git merge 는 하지 말고, 위 커밋들과 겹치지 않게 진행하라.'];
	return [
		`[main 이 앞섰다] origin/main 이 이 브랜치보다 ${st.behind}커밋 앞서 있었다(병합 커밋을 뺀 제목 · 최근 것부터):`,
		...st.titles.map((t) => `- ${t}`),
		...(st.behind > st.titles.length ? ['- …'] : []),
		...how,
		'그다음 지금 하려는 일이 이미 main 에서 끝났는지(기록 문서의 마지막 절 · 라벨) 확인하고, 끝났으면 다음 일로 넘어가라.',
		''
	].join('\n');
}
