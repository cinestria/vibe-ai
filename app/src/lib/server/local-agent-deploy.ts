// 로컬 에이전트 배포 허용 목록 — 모델(Qwen)이 ```deploy 로 «제안»할 수 있는 명령. 실행은 사람이 화면 버튼으로(local-agent.ts 머리말).
// [WHY 2026-12-07] 순수 모듈로 뺐다 — 허용 목록·인자 검증은 시험으로 잠가야 하는데 local-agent.ts 는 $app/env·자식 프로세스에 묶여 있다.
// 🔒 목록 자체는 대상 설정 폴더(모델은 쓰기 거부)에 있다 — 이 파일은 검증 기계장치만.

import type { TargetConfig } from './target';

type DeployCfg = NonNullable<TargetConfig['deploy']>;

/** [WHY 2026-12-11] 허용 목록은 대상 설정(vibe-ai.json deploy)이 쥔다 — 여기 없는 스크립트·인자는 카드조차 만들지 않는다.
 *  인자는 정해진 값만(자유 문자열 없음). 대상에 deploy 절이 없으면 배포 제안 자체가 없다. */
const isMoney = (t: DeployCfg['targets'][string], args: string[]) =>
	typeof t.money === 'boolean' ? t.money : !t.money.except_first.includes(args[0] ?? '');

export function deployMenu(cfg: DeployCfg): string {
	return Object.entries(cfg.targets)
		.map(([k, t]) => `${cfg.dir}/${k}${t.first ? ` <${t.first.join('|')}>` : ''}${t.dry ? ' [--dry-run]' : ''}`)
		.join(' · ');
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** ```deploy 블록 한 줄을 허용 목록으로 검증한다. 틀리면 이유 문자열. */
export function parseDeploy(
	line: string,
	cfg: DeployCfg
): { script: string; args: string[]; money: boolean } | string {
	const tok = line.trim().split(/\s+/);
	const m = new RegExp(`^(?:\\./)?${esc(cfg.dir)}/([^/\\s]+)$`).exec(tok[0] ?? '');
	if (!m || !new RegExp(cfg.pattern).test(m[1])) return `${cfg.dir}/ 의 배포 명령이 아니다: ${tok[0] ?? ''}`;
	const t = Object.hasOwn(cfg.targets, m[1]) ? cfg.targets[m[1]] : undefined;
	if (!t) return `허용 목록에 없는 배포 스크립트: ${m[1]}`;
	const args = tok.slice(1);
	let i = 0;
	if (t.first) {
		if (!t.first.includes(args[0] ?? '')) return `${m[1]} 의 첫 인자는 ${t.first.join(' | ')} 중 하나다`;
		i = 1;
	}
	for (const a of args.slice(i)) if (!(t.dry && a === '--dry-run')) return `허용되지 않는 인자: ${a}`;
	return { script: m[1], args, money: isMoney(t, args) };
}

/** 한 답에서 받는 배포 제안 수의 상한 — 순서가 있는 배포(staging → a → b)를 한 번에 제안하게 하되 카드가 끝없이 쌓이지 않게. */
export const MAX_PROPOSALS = 6;

/** 그 스크립트의 «시험 대상» 첫 인자 — `money.except_first` 중 `first` 에 있는 것(예 testnet · staging). 없으면 [](시험 대상이 없는 스크립트). */
export function stagingArgs(t: DeployCfg['targets'][string] | undefined): string[] {
	if (!t || typeof t.money === 'boolean' || !t.first) return [];
	return t.money.except_first.filter((a) => t.first!.includes(a));
}

/** [WHY 2026-12-14] 사용자 «왜 시험 대상에 먼저 배포하자고 제안을 안 했지?» — Qwen 이 운영 쪽 증상을 보고
 *  `deploy-<서비스> <실자금 대상>` 줄만 제안했다. 안내문에도 허용 목록에도 «시험 대상이 먼저»가 없었다.
 *  규칙: 시험 대상이 있는 스크립트의 실자금 줄은, 같은 스크립트의 시험 대상 줄이 «이 답에서 그 앞에» 있거나
 *  «이 실행에서 이미 성공(ok)»했을 때만 카드가 된다. 드라이런 줄은 실제로 올리지 않으므로 요구하지도 채우지도 않는다.
 *  earlier = 그 앞의 줄들 + 이 실행에서 성공한 배포. 돌려주는 것 = 막는 이유(없으면 undefined). */
export function stagingGap(
	p: { script: string; args: string[]; money: boolean },
	cfg: DeployCfg,
	earlier: { script: string; args: string[] }[]
): string | undefined {
	if (!p.money || p.args.includes('--dry-run')) return undefined;
	const st = stagingArgs(Object.hasOwn(cfg.targets, p.script) ? cfg.targets[p.script] : undefined);
	if (!st.length) return undefined;
	const ok = earlier.some((e) => e.script === p.script && st.includes(e.args[0] ?? '') && !e.args.includes('--dry-run'));
	if (ok) return undefined;
	return `실자금 대상 ${cfg.dir}/${p.script} ${p.args.join(' ')} 앞에 시험 대상(${cfg.dir}/${p.script} ${st.join(' | ')}) 줄이 없다 — 시험 대상을 먼저 적은 블록으로 다시 제안받아라`;
}

/** 안내문 한 줄 — 시험 대상이 있는 스크립트마다 «시험 먼저» 규칙(없으면 []). */
export function stagingRuleLines(cfg: DeployCfg): string[] {
	return Object.entries(cfg.targets).flatMap(([k, t]) => {
		const st = stagingArgs(t);
		if (!st.length) return [];
		const money = t.first!.filter((a) => !st.includes(a));
		return [
			`  🔴 ${cfg.dir}/${k} 의 실자금 대상(${money.join(' · ')})은 같은 블록에서 시험 대상(${cfg.dir}/${k} ${st.join(' | ')}) 줄을 먼저 적어야 카드가 된다 — 증상이 실자금 북에서 났어도 시험 대상부터 올린다. 시험 대상보다 앞에 적은 실자금 줄은 그 줄부터 뒤가 전부 거절된다.`
		];
	});
}

/** [WHY 2026-12-12] 답의 ```deploy 블록 «전부»에서 명령 줄을 뽑는다 — 종전엔 첫 블록의 첫 줄만 카드가 됐다
 *  (📐 대상 저장소의 «세 곳 배포» 제안 세 줄 중 첫 줄 하나만 카드). 빈 줄은 버린다. 검증은 parseDeploy 가 한다. */
export function deployLines(text: string): string[] {
	const out: string[] = [];
	for (const m of text.matchAll(/```deploy[^\n]*\n([\s\S]*?)```/g))
		for (const l of m[1].split('\n').map((x) => x.trim())) if (l) out.push(l);
	return out;
}

/** [WHY 2026-12-12] 올릴 sha 의 규칙 한 벌 — «origin/main 위에 있고 이 실행의 커밋을 전부 담은 sha».
 *  종전엔 «이 실행이 병합됐나»로 잠갔다. 병합할 것이 없는 실행은 올릴 sha 가 없어 버튼이 영영 잠겼고, 그 구멍을 대상마다
 *  needs_merge 예외로 메웠다(데몬 판 올리기 · 시험 배포). 잠금이 지키는 것은 둘뿐이다 — 올라가는 것이 main 의 sha 일 것 ·
 *  이 실행이 만든 커밋을 건너뛰지 않을 것. 그 둘을 그대로 묻는다:
 *    own > 0  → 잠김(먼저 병합)            — 유일하게 잠기는 상태
 *    merged   → 병합 sha
 *    그 밖    → pin(제안 때 읽어 둔 origin/main) — 누를 때 main 을 다시 읽지 않는다(그 사이 들어온 남의 커밋을 싣지 않게)
 *  own = «origin/main 에 없는 이 브랜치 커밋 수»(누르는 순간 다시 잰 값). */
export function pickRef(s: { own: number; merged?: string; pin?: string }): { ref: string; kind: 'merged' | 'pin' } | { blocked: string } {
	if (s.own > 0) return { blocked: `이 실행에 main 에 없는 커밋이 ${s.own}개 있다 — 먼저 «main 에 병합·푸시»` };
	if (s.merged) return { ref: s.merged, kind: 'merged' };
	if (s.pin) return { ref: s.pin, kind: 'pin' };
	return { blocked: '올릴 판을 정하지 못했다(제안 때 origin/main 을 읽지 못했다) — 배포를 다시 제안받아라' };
}

/** [WHY 2026-12-14] 사용자 «배포할때 거부 기능이 없네?» — 제안 카드에 «배포»만 있어 원치 않는 제안(실자금 대상 포함)이 열린 채 남았다.
 *  거부할 수 있는 것 = 아직 돌지 않았거나(proposed) 실패·결과 모름으로 다시 누를 수 있는 카드. 도는 중 · 끝난 배포는 거부하지 않는다.
 *  순서가 있는 제안(after)은 앞이 성공해야 열리므로 앞을 거부하면 뒤는 영영 못 연다 ⇒ 뒤에 매달린 카드도 같이 닫는다.
 *  돌려주는 것 = 닫을 id(누른 것이 맨 앞) 또는 거부 못 하는 이유. */
export function rejectChain(
	deploys: { id: string; after?: string; state: string }[],
	id: string
): string[] | string {
	const open = (s: string) => s === 'proposed' || s === 'fail' || s === 'lost';
	const d = deploys.find((x) => x.id === id);
	if (!d) return '없는 배포 제안이다';
	if (!open(d.state)) return d.state === 'rejected' ? '이미 거부했다' : `거부할 수 없다 — 지금 ${d.state}`;
	const out = [id];
	for (let i = 0; i < out.length; i++)
		for (const x of deploys) if (x.after === out[i] && open(x.state) && !out.includes(x.id)) out.push(x.id);
	return out;
}
