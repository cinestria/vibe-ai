import path from 'path';
import { targetDataDir } from './target';

/**
 * 실행 폴더 경로 해석 — «실행마다 폴더 하나»(사용자 결정 2026-12-10: 실행이 가진 것을 한 폴더에 모으고, 권한도 그 폴더 하나에).
 *
 * 새 실행(RunMeta.root 있음) = `$VIBE_AI_DATA/qwen-local/sandbox/<id>/`
 *   ├─ <대상 이름>/  작업 폴더(git worktree · 브랜치 local/<id>) — 모델이 고치는 곳(Claude Code 의 cwd)
 *   └─ tmp/         TMPDIR(이 실행 전용)
 * 🔴 [WHY 2026-12-11] 백그라운드 작업 로그·종료 코드(bg)는 실행 폴더 «밖» runs/<id>.bg/ 에 둔다(새·옛 실행 같음). 실행 폴더는 모델의
 *   쓰기 범위다 — 그 안에 두면 모델이 <job>.exit·<job>.log 자리에 심볼릭 링크를 놓고, 샌드박스 밖에서 그 파일을 쓰는 실행기
 *   (bin/qwen-local-bg 의 `echo $code > $QWEN_BG_EXIT`)·읽는 서버(tailLines → log 동사·이어 감 지시)가 링크를 따라가
 *   맥 홈의 아무 파일이나 덮어쓰고(~/.zshrc) 읽기 거부 파일(~/.ssh)을 모델에게 돌려준다(12-11 검토에서 발견 · 실제 사고는 없음).
 * 옛 실행(root 없음 — 이 바뀌기 전에 떠서 도는 실행) = 지금 경로 그대로(wt/<id> 작업 폴더 · tmp 없음) —
 *   옛 실행이 계속 돌아야 하므로(runPaths 가 meta.wt 을 그대로 쓴다).
 * 밖에 남는 것: 대화 기록·실행 정보 runs/<id>.json·.ndjson·.log/(봉인 조각 — agent-log.ts · 보관 탭이 읽는다 — 폴더를 지워도 남아야 함) ·
 *   유닉스 소켓(/private/tmp/ql-… 짧은 경로 그대로 — macOS 소켓 경로 104자 한도).
 *
 * 순수 모듈(파일 손대기 없음) — 시험: local-agent-paths.test.ts. 소비자: local-agent.ts · local-agent-bg.ts.
 * 셸 쪽 같은 해석 = bin/qwen-local-sandbox·bin/qwen-local-bg(경로 검사가 새· 옛 둘 다 받음).
 */

/** 실행 데이터 루트 — local-agent.ts 와 함께 쓴다(runs/ · archive/ · sandbox/ · 옛 wt/).
 *  [WHY 2026-12-11] vibe-ai — 데이터 폴더(VIBE_AI_DATA · 기본 ~/.local/share/vibe-ai) 아래 qwen-local/. 옛 데이터 폴더의 기록을 이어 보려면
 *  VIBE_AI_DATA 로 그 폴더를 가리킨다(안의 모양이 같다). */
/** [WHY 2026-12-12] 대상이 여럿(한 데몬) — 데이터 폴더는 대상마다 따로다(./target 대상 등록부). target = 대상 이름 · null = 기본 대상. */
export const qwenBase = (target: string | null) => path.join(targetDataDir(target), 'qwen-local');

export interface RunPathMeta {
	id: string;
	wt: string;
	root?: string;
	/** 대상 이름 — 없으면(옛 기록 · 시험) 기본 대상의 데이터 폴더. */
	target?: string;
}

export interface RunPaths {
	/** 실행 폴더(sandbox/<id>) — 새 실행만. */
	root?: string;
	/** 작업 폴더(git worktree) — 모델이 고치는 곳(Claude Code 의 cwd). */
	wt: string;
	/** 이 실행 전용 TMPDIR(새 실행만). */
	tmp?: string;
	/** 백그라운드 작업 로그·종료 코드 — 늘 runs/<id>.bg(실행 폴더 밖 · 모델 쓰기 범위 밖). */
	bg: string;
}

/** 실행 폴더 안 작업 폴더 — 모델이 고치는 곳(git worktree · Claude Code 의 cwd). 이름 = 대상 설정 worktree_name(기본 대상 폴더 이름). */
export const runWt = (root: string, name: string) => path.join(root, name);

/** 실행 하나의 실행 폴더 경로. 새 실행 = root 아래 {<작업 폴더>,tmp}(작업 폴더 이름 = meta.wt 의 끝 이름) · 옛 실행(root 없음) = 지금 경로 그대로. bg 는 둘 다 runs/<id>.bg. */
export function runPaths(meta: RunPathMeta): RunPaths {
	const bg = path.join(qwenBase(meta.target ?? null), 'runs', `${meta.id}.bg`); // 🔴 실행 폴더 밖 — 위 머리말 [WHY 2026-12-11]
	if (meta.root) return { root: meta.root, wt: runWt(meta.root, path.basename(meta.wt)), tmp: path.join(meta.root, 'tmp'), bg };
	return { wt: meta.wt, bg };
}

/** 새 실행의 실행 폴더(sandbox/<id>) — 실행 만들 때 생성한다(local-agent.ts startRunWith). */
export function newRunRoot(id: string, target: string | null): string {
	return path.join(qwenBase(target), 'sandbox', id);
}