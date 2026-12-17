// [WHY 2026-12-06] 로컬 에이전트 실행 조작 — 중지 · 검사 후 main 병합·푸시(다이얼로그) · 브랜치 푸시 재시도 · 버리기 · 배포.
// [WHY 2026-12-10] «대기 중인 지시» 카드의 취소 = action 'unqueue' + 번호(n).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { hostChoice } from '#lib/server/llm-backend.ts';
import {
	ARCHIVED_ERR,
	markControlReviewed,
	checkAndMerge,
	discardRun,
	getRun,
	isArchivedRun,
	pushBranch,
	rejectDeploy,
	applySchedProposal,
	rejectSchedProposal,
	resumeAuto,
	runDeploy,
	setAutoMax,
	stopAuto,
	stopRun,
	unqueueRun
} from '#lib/server/local-agent.ts';
import { termKill } from '#lib/server/local-agent-term.ts';

export const POST: RequestHandler = async ({ params, request, url }) => {
	const { action, deploy, n, prefs, max, sched } = (await request.json().catch(() => ({}))) as {
		action?: string;
		sched?: unknown;
		max?: unknown;
		deploy?: unknown;
		n?: unknown;
		prefs?: Record<string, unknown>;
	};
	try {
		// [WHY 2026-12-10] 보관된 실행은 읽기 전용 — 중지·병합·푸시·버리기·배포·대기열 취소 모두 거부(워크트리는 이미 없다).
		if (isArchivedRun(params.id)) throw new Error(ARCHIVED_ERR);
		if (action === 'stop') stopRun(params.id);
		// [WHY 2026-12-10] «연속 실행 멈춤» — 지금 턴은 살리고(끝까지) 같은 사슬의 연속 실행만 끈다(다음 사이클부터).
		else if (action === 'auto_stop') stopAuto(params.id);
		// [WHY 2026-12-12] «무한으로» — 도는 사슬의 최대 사이클을 바꾼다(0 = 무한).
		else if (action === 'auto_max' && typeof max === 'number') setAutoMax(params.id, max);
		// [WHY 2026-12-10] «연속 실행 재개» — 멈춘 사슬을 같은 실행(같은 세션)에서 다시 켠다. 턴이 도는 중이면 거부.
		else if (action === 'auto_resume') {
			const p = prefs ?? {};
			const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
			await resumeAuto(params.id, url.origin, {
				model: str(p.model),
				think: ['false', 'low', 'medium', 'high'].includes(p.think as string) ? (p.think as string) : undefined,
				compact: Number.isInteger(p.compact) && (p.compact as number) >= 32768 && (p.compact as number) <= 1048576 ? (p.compact as number) : undefined,
				web: typeof p.web === 'boolean' ? p.web : undefined,
				korean: typeof p.korean === 'boolean' ? p.korean : undefined,
				host: hostChoice(p.host) ?? undefined
			});
		}
		// [WHY 2026-12-07] 병합 = 다이얼로그의 «검사 후 병합» — 검사를 한 번 돌리고 통과하면 병합·푸시(바로 돌아오고 진행은 사건으로).
		// [WHY 2026-12-09] 검사 명령은 더 받지 않는다 — 서버가 바뀐 파일로 고른다(checkPlan · 사용자 «시스템이 자동으로»).
		else if (action === 'merge') checkAndMerge(params.id, url.origin);
		// [WHY 2026-12-11] «울타리 검토 완료» — 울타리 파일을 바꾼 실행의 병합 관문을 지금 head 에 한해 연다(사람 버튼만).
		else if (action === 'control_reviewed') markControlReviewed(params.id);
		else if (action === 'push') await pushBranch(getRun(params.id));
		else if (action === 'discard') {
			termKill(params.id); // 워크트리를 지우기 전에 그 안의 셸부터
			await discardRun(params.id);
		}
		// [WHY 2026-12-07] 배포 = 모델의 제안을 사람이 누를 때만(local-agent 머리말). 배포 id 만 받는다 — 명령은 서버가 저장한 값.
		else if (action === 'deploy' && typeof deploy === 'string' && /^[a-z0-9]+$/.test(deploy))
			await runDeploy(params.id, deploy);
		// [WHY 2026-12-14] 사용자 «배포할때 거부 기능이 없네?» — 제안을 닫는다(뒤에 매달린 순서 제안도 같이 · rejectChain).
		else if (action === 'deploy_reject' && typeof deploy === 'string' && /^[a-z0-9]+$/.test(deploy))
			rejectDeploy(params.id, deploy);
		// [WHY 2026-12-17] 예약 제안 — 모델이 답 끝 ```schedule 로 낸 만들기 · 고치기 · 지우기를 사람이 반영 · 거부(제안 id 만 받는다 — 내용은 서버가 저장한 값).
		//   만들기의 실행 설정 = 누른 화면의 헤더 값(prefs · createSchedule 이 검사).
		else if (action === 'sched_apply' && typeof sched === 'string' && /^[a-z0-9]+$/.test(sched))
			return json({ ok: true, sched: applySchedProposal(params.id, sched, prefs ?? {}, url.origin) });
		else if (action === 'sched_reject' && typeof sched === 'string' && /^[a-z0-9]+$/.test(sched)) rejectSchedProposal(params.id, sched);
		// [WHY 2026-12-10] 대기열 취소 — n 은 화면이 보여 준 대기 번호(1부터 자리). 없는 번호면 unqueueRun 이 거른다.
		else if (action === 'unqueue' && typeof n === 'number' && Number.isInteger(n) && n >= 1)
			unqueueRun(params.id, n);
		else
			return json(
				{ error: 'action = stop | auto_stop | auto_resume | merge | push | discard | deploy | deploy_reject(+deploy id) | sched_apply · sched_reject(+sched id) | unqueue(+n)' },
				{ status: 400 }
			);
		return json({ ok: true });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};
