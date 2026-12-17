/**
 * 병합 전 자동 검사 — 실행 브랜치가 바꾼 파일(base...HEAD)을 보고 검사 명령을 서버가 고른다.
 *
 * [WHY 2026-12-09] 사용자 «병합 전 검사 명령 UI 는 삭제하고 시스템이 자동으로 검사하게» — 사람이 명령을 손으로 쓰던 칸(+«터미널 마지막
 *   명령»)은 비어 있으면 병합을 못 하고, `true` 를 넣으면 검사 없이 지나갔다. 이제 바뀐 파일의 영역마다 정해진 검사를 붙인다.
 *   돌리는 곳은 그대로 `bin/qwen-local-check`(Seatbelt · 비운 환경 · cargo «통과 0개 = 실패»).
 * 🔑 앱 단위 검사는 «지금 main 에서 통과하는 것»만 넣는다 — 원래 깨진 검사를 넣으면 모든 병합이 막힌다(실측 2026-12-09:
 *   studio svelte-check·vitest · signal svelte-check 0 오류. 나머지 TS 앱은 tsconfig 가 없어 바꾼 파일의 문법만 본다).
 * 🔑 검사할 수 없는 파일(런타임이 따로 읽는 코드 · 스키마 · 문서 일반)은 «자동 검사 없음»으로 다이얼로그에 보여 준다 —
 *   조용히 통과로 치지 않는다. 그래도 공통 검사(충돌 표식)는 언제나 돈다 ⇒ 검사 단계가 0개인 병합은 없다.
 */
export type ChangedFile = { path: string; deleted: boolean };
export type CheckStep = { label: string; cmd: string; files: number };
export type CheckPlan = { steps: CheckStep[]; unchecked: string[]; cmd: string };

import type { CheckRule } from './target';

/** 셸 작은따옴표 감싸기. */
export const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const list = (fs: string[]) => fs.map(sq).join(' ');

/**
 * [WHY 2026-12-11] vibe-ai — 영역별 검사 목록은 대상 설정(vibe-ai.json checks)이 쥔다. 규칙을 위에서부터 차례로 본다:
 *   match(·exclude)에 맞는 바뀐 파일이 있으면 단계 하나 — live = 지운 파일 빼고 · needs 'pg' = 시험 DB 있을 때만 ·
 *   when_any = 이 정규식에 맞는 파일이 하나라도 있어야 · cover = 맞은 파일을 «검사됨»으로 칠지(정규식이면 맞는 것만) ·
 *   cmd 의 {files} = 맞은 파일(작은따옴표) · {base} = 병합 기준.
 *   공통 단계(충돌 표식)는 대상과 무관하게 언제나 마지막에 붙는다 ⇒ 검사 단계가 0개인 병합은 없다.
 */
export function planChecks(rules: CheckRule[], files: ChangedFile[], opts: { base: string; pg: boolean }): CheckPlan {
	const steps: CheckStep[] = [];
	const covered = new Set<string>();
	const all = files.map((f) => f.path);
	const live = files.filter((f) => !f.deleted).map((f) => f.path);
	for (const r of rules) {
		const m = new RegExp(r.match);
		const ex = r.exclude ? new RegExp(r.exclude) : null;
		const hit = (r.live ? live : all).filter((p) => m.test(p) && !(ex && ex.test(p)));
		if (!hit.length) continue;
		const coverRe = typeof r.cover === 'string' ? new RegExp(r.cover) : null;
		if (r.cover !== false) for (const p of hit) if (!coverRe || coverRe.test(p)) covered.add(p);
		if (r.needs === 'pg' && !opts.pg) continue;
		if (r.when_any && !hit.some((p) => new RegExp(r.when_any!).test(p))) continue;
		steps.push({ label: r.label, files: hit.length, cmd: r.cmd.replaceAll('{files}', list(hit)).replaceAll('{base}', sq(opts.base)) });
	}
	steps.push({
		label: '충돌 표식 없음',
		files: all.length,
		cmd: `! git diff ${sq(opts.base)}...HEAD | grep -nE '^\\+(<<<<<<<|>>>>>>>)( |$)'`
	});
	const unchecked = all.filter((p) => !covered.has(p));
	const cmd = steps.map((s) => `echo ${sq(`▶ ${s.label}`)} && ( ${s.cmd} )`).join(' && ');
	return { steps, unchecked, cmd };
}
