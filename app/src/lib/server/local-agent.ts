import { execFile, execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { dev } from '$app/env';
import { MAX_PROPOSALS, deployLines, deployMenu, parseDeploy, pickRef, rejectChain, stagingGap, stagingRuleLines } from './local-agent-deploy';
import { getBlob } from './blob-store';
import { transcriptCtx } from './local-agent-ctx';
import { UPLOAD_REF_RE, UPLOAD_TYPES } from './llm-uploads';
import { planChecks, type ChangedFile, type CheckPlan } from './local-agent-checks';
import {
	shouldAutoNext,
	autoContinuePrompt,
	autoHasNext,
	countIdle,
	lineageBusy,
	lineageKey,
	staleNote,
	type AutoState
} from './local-agent-auto';
import {
	clearQueue,
	dequeueQueue,
	enqueueQueue,
	unqueueQueue,
	type QueuedItem
} from './local-agent-queue';
import { sortArchivedRuns } from './local-agent-archive';
import {
	appendLive,
	carryBefore,
	loadLog,
	logFiles,
	readAll,
	readRange,
	seal,
	SEAL_BYTES,
	windowStart,
	wholeState,
	type CarryEv,
	type LogState
} from './agent-log';
import { qwenBase, newRunRoot, runWt } from './local-agent-paths';
import {
	initBgHost,
	ensureBgToken,
	seedBgToken,
	ensureBgListener,
	closeBgListener,
	stopRunBgJobs,
	reconcileAllBg,
	type BgJob
} from './local-agent-bg';
import { acquireLlm, adoptLlm, hostChoice, type LlmHostChoice } from './llm-backend';
import { createSchedule, deleteSchedule, initScheduler, listSchedules, updateSchedule } from './local-agent-schedule';
import { checkProposal, listForModel, scheduleBlocks, type SchedProposal } from '#lib/sched-proposal.ts';
import { hostCommands, placeHostImages, runHostCmd } from './local-agent-host-cmd';
import { parseHostCmdRequest, prePrompt, type PreResult } from '#lib/agent-schedule.ts';
import { alive, exitCode, groupAlive, killTurnGroup, readLines, spawnDetached, turnFiles } from './local-agent-turn';
import { recordSeen } from './local-agent-skills';
import { controlGate, controlPlaneHits, controlPlaneRe } from './local-agent-control';
import { commentOnlyChange } from './local-agent-comment-only';
import { pickTarget, protectedRe, target, targetConfig, targetConfigDir, targetEnv, targetNames, targetRepo, toolHome } from './target';

/**
 * 로컬 에이전트 — 스튜디오에서 지시하면 gpu1 로컬 모델(Basalt Qwen4)이 Claude Code(`bin/qwen-local`)로
 * 실행마다 새로 만든 git 워크트리에서 작업하고, 끝나면 스튜디오가 커밋·푸시한다.
 *
 * [WHY 2026-12-06] 사용자: 「스튜디오에서 클로드에서 작업하는것 처럼 명령을 내리면 로컬 저장소와 워크트리에서 작업을 진행하고
 *   커밋후 푸쉬 까지」 + 「메모리와 필요할때마다 위키나 문서 참조」. 결정 셋(사용자):
 *   ① 푸시 = 턴이 끝나면 local/<id> 브랜치만 푸시한다. main 병합·푸시는 화면 버튼 → 다이얼로그에서 «병합 전 검사»를 한 번 돌려 통과해야 진행.
 *      [WHY 2026-12-07] 처음엔 `main` 자동 병합 모드(커밋 뒤 병합까지 자동)도 있었는데, 사용자 「자동 main 병합 모드는 빼라 — 병합마다
 *      검사 오버헤드가 크다. 버튼 → 다이얼로그에서 검사 한 번 → 성공하면 병합·푸시」. 자동 병합 모드와 그 보호 경로 멈춤은 지웠다(보호 경로는
 *      다이얼로그가 경고로 보여 준다).
 *   ② 검사기가 «확인»으로 판정한 명령 = 화면 승인 카드(guard.py 가 이 서버에 승인을 청하고 기다린다 · 10분 넘기면 거부)
 *   ③ 메모리 = 읽기만(런처가 색인을 시스템 프롬프트에 싣고 Read 만 허용)
 * 🔑 커밋은 모델이, 푸시·병합은 이 서버가 한다(2026-12-07 사용자 「커밋까지도 qwen에게」). 런처가 `local/*` 워크트리에서만
 *   검사 훅이 경로 지정 add·commit 을 허용하고, 샌드박스는 main ref·태그·config·hooks 쓰기를 거부한다 — push 는 여전히 막혀 있다
 *   (샌드박스가 github 에 닿지 않는다). 모델이 커밋하지 않고 남긴 변경은 서버가 대신 커밋한다: 메시지 = 답 끝 ```commit 블록,
 *   없거나 형식이 틀리면 대체 제목.
 * 🔑 워크트리는 저장소 밖 — 저장소 안(.claude/worktrees)이면 Claude Code 가 상위 폴더의 CLAUDE.md(≈100KB)를
 *   한 번 더 실어 128K 컨텍스트를 깎는다. [WHY 2026-12-10] «실행마다 폴더 하나»(사용자 결정): 새 실행은 실행이 가진 것
 *   (작업 폴더·TMPDIR)을 sandbox/<id>/{<대상 이름>,tmp} 하나에 모은다(local-agent-paths.ts · 백그라운드 로그는 모델 쓰기 범위 밖 runs/<id>.bg) ·
 *   옛 실행(도는 중)은 지금 경로 그대로. 대화 기록·실행 정보는 밖에 남는다(runs/ — 보관 탭이 읽는다).
 * 🔑 main 병합은 사용자의 main 작업 트리를 건드리지 않는다 — origin/main 의 임시 detached 워크트리에서 병합해 `HEAD:main` 으로 푸시.
 * 🔴 dev(로컬 스튜디오) 전용. Vercel 배포본에는 저장소도 claude 도 없다 ⇒ 이유를 담아 실패한다.
 * [WHY 2026-12-07] 사용자 「로컬 에이전트 화면에도 테스트 확인 칸과 런 전용 시험 DB 를 붙여」 — bin/qwen-local-task 와 같은 관문:
 *   ① 검사 = main 병합 직전 한 번(병합 다이얼로그 → checkAndMerge · `bin/qwen-local-check` · Seatbelt · 통과 0개 = 실패 · 모델 보고를 믿지 않는다).
 *      검사 명령은 서버가 바뀐 파일로 고른다(2026-12-09 사용자 «시스템이 자동으로» · `./local-agent-checks`).
 *      [WHY 2026-12-07] 턴마다 도는 «턴 끝 확인 + 실패하면 모델에게 되돌림(재시도 N)»도 있었으나 사용자 「AI 끼리면 몰라도 사람이랑
 *      작업할 땐 거의 못 쓴다 — 삭제」로 지웠다. 사람은 터미널 패널에서 직접 돌려 보고 이어서 지시한다. (CLI bin/qwen-local-task 의
 *      확인·재시도는 Claude 가 지휘하는 경로라 그대로다.)
 *   ② 런 전용 시험 DB: 실행마다 로컬 docker(54322) 안에 DB 하나(`bin/db-local run-db` · 워크트리 db/schemas 템플릿). 모델은
 *      bin/qwen-local 의 소켓 중계로, 병합 전 검사·터미널 셸은 TCP 로 붙는다. 실행을 버릴 때 지운다.
 *   ③ 보호 경로(`<대상 설정>/protected-paths.re` — 운영 코드·실행기·스키마·배포)를 건드린 커밋은 병합 다이얼로그가 경고한다.
 *   ④ node_modules 를 본 저장소에서 APFS 클론(cp -c, 블록 공유) — 없으면 TS 시험을 못 돌린다.
 * [WHY 2026-12-07] 배포 = «준비는 Qwen, 실행은 사람의 버튼»(사용자 「Qwen이 배포도 가능했으면」 → 이 방식 선택):
 *   모델은 답 끝 ```deploy 블록으로 «제안»만 한다(샌드박스에는 배포 비밀값·ssh·호스팅 토큰이 없다). 서버가 허용 목록(DEPLOY_TARGETS)으로
 *   검증해 화면 카드로 띄우고, 사람이 누르면 서버가 샌드박스 밖에서 `bin/deploy-*` 를 `DEPLOY_REF=<올릴 판 — pickRef>` 로
 *   부른다 — 배포기 라운드 sha 재사용 함정을 피하고, 뒤에 main 이 움직였으면 각 스크립트의 되돌림 가드가 거부한다.
 *   🔑 게이트는 배포 스크립트 안의 `bin/predeploy-check --target` 이 진다(여기서 따로 돌리지 않는다 — 두 벌이면 하나가 낡는다).
 *   조건: main 병합됨 · 확인 판정 ≠ fail · 동시에 배포 하나. 🔴 실자금 대상은 화면이 한 번 더 묻는다.
 */

const exec = (args: string[], cwd: string) =>
	new Promise<string>((resolve, reject) =>
		execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) =>
			err
				? reject(
						new Error(
							`git ${args.slice(0, 3).join(' ')}: ${(stderr || err.message).trim().slice(0, 600)}`
						)
					)
				: resolve(stdout)
		)
	);

/** 저장소 밖 명령(bin/*). `out` = stdout+stderr(사람·모델에게 보일 출력) · `stdout` = 값으로 쓸 출력.
 *  [WHY 2026-12-07] 둘을 합쳐 마지막 줄을 DB 주소로 읽었더니 db-local 의 stderr 안내(«✔ 이미 떠 있다 — …»)가 주소가 됐다(실측). */
const run = (
	cmd: string,
	args: string[],
	cwd: string,
	env: Record<string, string> = {},
	timeout = 10 * 60_000
) =>
	new Promise<{ stdout: string; out: string; code: number }>((resolve, reject) =>
		execFile(
			cmd,
			args,
			{ cwd, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, timeout },
			(err, stdout, stderr) => {
				const out = String(stdout) + String(stderr);
				if (!err) return resolve({ stdout: String(stdout), out, code: 0 });
				const e = new Error(
					`${path.basename(cmd)}: ${(String(stderr) || err.message).trim().slice(0, 600)}`
				) as Error & { stdout: string; code: number };
				e.stdout = out; // 실패면 사람이 볼 출력 전체
				e.code = typeof err.code === 'number' ? err.code : 1;
				reject(e);
			}
		)
	);

export type Ev = { t: string; ts?: number; [k: string]: unknown };
type Status = 'running' | 'idle' | 'done' | 'error' | 'discarded';
export interface RunMeta {
	id: string;
	/** [WHY 2026-12-12] 대상 이름(./target 대상 등록부) — 한 데몬이 여러 대상을 맡는다. 저장소·설정·데이터 폴더·정책은 모두 이 이름으로 고른다.
	 *  옛 기록에는 없다 — 읽을 때 «그 기록이 있던 데이터 폴더의 대상»으로 채운다(loadRuns). */
	target: string;
	branch: string;
	wt: string;
	root?: string; // [WHY 2026-12-10] 실행 폴더(sandbox/<id>) — 새 실행만; 옛 실행은 없음(지금 경로: wt/<id> · runs/<id>.bg)
	status: Status;
	title: string;
	created: string;
	sessionId?: string;
	head?: string; // 마지막 커밋
	pushed?: boolean;
	merged?: string; // main 에 들어간 병합 커밋
	unmerged?: number; // [WHY 2026-12-12] 턴 끝에 잰 «main 에 없는 이 브랜치 커밋 수» — 끝난 실행 목록의 «미병합» 경고(병합하면 0)
	check?: string; // 마지막으로 돌린 병합 전 자동 검사 명령(기록용)
	pgdb?: string; // 런 전용 시험 DB 이름
	pgurl?: string; // 그 DB 의 TCP 주소(병합 전 검사·터미널 셸용 · 로컬 컨테이너)
	verdict?: 'pass' | 'fail'; // 마지막 병합 전 검사 판정(새 지시가 오면 지운다)
	protectedHit?: string[]; // 이 실행 커밋이 건드린 보호 경로(병합 다이얼로그 경고)
	controlHit?: string[]; // [WHY 2026-12-11] 울타리 파일(실행기·검사기·중계·정책)을 바꾼 목록 — 병합 관문(local-agent-control.ts)
	reviewedHead?: string; // 사람이 «울타리 검토 완료»를 찍은 커밋 — head 가 이와 같을 때만 울타리 변경 병합이 열린다
	deploys?: Deploy[]; // 모델이 제안한 배포(실행은 사람의 버튼)
	queue?: QueuedItem[]; // [WHY 2026-12-10] 일하는 중에 보낸 이어서 지시 — 거부 대신 여기에 쌓고 턴이 끝나면 맨 앞부터 이어서 시작한다
	auto?: AutoState; // [WHY 2026-12-10] 연속 실행 — 턴이 끝나도 다음 사이클을 새 실행으로 이어 간다(local-agent-auto.ts)
	lastCtx?: number; // 마지막 usage 의 컨텍스트 토큰(입력+캐시 읽기+캐시 생성) — 사이드바 목록 % 표시용
	bgJobs?: BgJob[]; // [WHY 2026-12-10] 백그라운드 작업 기록(bin/agent-bg) — 디스크에 남고 서버 재시작 뒤에도 확인된다(local-agent-bg.ts)
	turn?: TurnState; // [WHY 2026-12-11] 도는 턴(떼어 띄운 bin/qwen-local) — 서버가 다시 떠도 이 값으로 다시 붙는다(local-agent-turn.ts)
	// [WHY 2026-12-17] 예약 작업이 띄운 실행 — 사이드바 «⏰» 표시(local-agent-schedule.ts).
	//   talked = 사람이 이 실행에 이어서 지시를 보냈다(noteTalked) — 사용자 «클로드 처럼 예약 작업에서 추가로 대화한 작업만 작업탭에»: 작업 탭은 talked 인 것만 보인다.
	schedule?: { id: string; title: string; talked?: boolean };
	hostCmds?: number; // [WHY 2026-12-17] 이 실행에서 모델 요청으로 다시 돌린 명령 수(```host-cmd · HOST_CMD_MAX 까지)
	schedProps?: SchedProp[]; // [WHY 2026-12-17] 모델이 제안한 예약 만들기 · 고치기 · 지우기(반영은 사람의 버튼 · proposeSchedules)
}
/** 모델의 예약 제안 하나 — 사람이 «적용»하면 applied(sched = 만든 · 바꾼 예약 id) · «거부»하면 rejected. */
export type SchedProp = { id: string; p: SchedProposal; state: 'proposed' | 'applied' | 'rejected'; sched?: string };
/** [WHY 2026-12-11] 도는 턴 한 개의 상태 — 실행 기록(runs/<id>.json)에 남아 서버 재시작을 건넌다. 턴이 끝나 마무리하면 지운다. */
export interface TurnState {
	sh: number; // 감싸개(sh) pid — 새 세션의 리더
	out: number; // runs/<id>.turn/out 을 읽은 위치(마지막 완성 줄 뒤)
	err: number; // …/err 를 읽은 위치
	host: string; // LLM 임대 호스트(재시작 뒤 다시 센다)
	before: string; // 턴 전 HEAD — 마무리의 커밋 범위(before..HEAD)
	opts: Omit<StartOpts, 'images' | 'autoFrom' | 'autoMax' | 'schedule'>; // 마무리·다음 사이클에 쓰는 지시 옵션
	final: string; // result 이벤트의 최종 글(커밋 메시지 · 배포 제안)
	ok: boolean; // result 가 성공이었나
	bgToken?: string; // 이 턴에 준 백그라운드 토큰(재시작 뒤 되살린다)
	at: string; // 시작 시각
}
export interface Deploy {
	id: string;
	script: string;
	args: string[];
	money: boolean; // 실자금 집행 대상
	/** [WHY 2026-12-12] 제안 때 읽어 둔 origin/main — 병합할 것이 없는 실행이 올릴 판(local-agent-deploy.ts pickRef). */
	pin?: string;
	/** 같은 답에서 앞에 제안된 배포 — 그것이 성공해야 이 버튼이 열린다(staging → a → b). */
	after?: string;
	/** 카드에 보여 주는 «무엇이 실리나» — 제안 때 잰 값(지금 도는 판 → 올릴 판). 대상 설정에 running_ref 가 없으면 없다. */
	ships?: { from: string; to: string; commits: number; guarded: number };
	/** [WHY 2026-12-12] lost = 데몬이 다시 뜰 때 이 배포의 프로세스도 끝난 표시(exit 파일)도 없었다 — 결과를 모른다(북 상태로 확인 · 다시 누를 수 있다). */
	state: 'proposed' | 'running' | 'ok' | 'fail' | 'lost' | 'rejected'; // rejected = 사람이 «거부»(rejectDeploy) — 다시 열지 않는다
	/** [WHY 2026-12-12] 떼어 띄운 배포의 감싸개 pid(새 세션 리더) · 출력 파일을 읽은 위치 · 화면에 낸 줄 수 — 데몬이 다시 떠도 이어 읽는다(followDeploy). */
	sh?: number;
	out?: number;
	err?: number;
	lines?: number;
	ref?: string; // 실제로 배포한 sha
	code?: number;
}
export interface Run extends RunMeta {
	lastStudioCommit?: string; // 이 서버가 대신 만든 마지막 커밋(커밋 표시의 «스튜디오가 대신»)
	draining?: boolean; // [WHY 2026-12-10] 대기열 맨 앞을 쥐고 «다음 턴 시작 중» — 이 사이에 온 지시는 거부·이중 시작 대신 queue 에 쌓인다
	lastOrigin?: string; // [WHY 2026-12-10] 마지막 턴이 시작된 곳(승인 카드 주소) — 백그라운드 작업 완료 이어 감이 이 주소를 쓴다
	// [WHY 2026-12-13] 기록 조각(./agent-log) — events = 산 조각(메모리)만, 봉인 조각은 디스크에(zstd). logBase = events[0] 의 절대 번호 ·
	//   carry = 봉인 조각의 상태 사건 · liveBytes = 산 조각 파일 크기(봉인 판정). 셋 다 메모리 전용(메타 파일에 싣지 않는다).
	events: Ev[];
	logBase?: number;
	carry?: CarryEv[];
	liveBytes?: number;
	subs: Set<(e: Ev) => void>;
}
interface Approval {
	id: string;
	run: string;
	cmd: string;
	reason: string;
	stage: string;
	state: 'pending' | 'allow' | 'deny';
	note?: string;
}

// [WHY 2026-12-10] 실행 데이터 루트·실행 폴더 해석은 ./local-agent-paths(«실행마다 폴더 하나»)가 쥔다.
// [WHY 2026-12-11] vibe-ai — 데이터 폴더(VIBE_AI_DATA)가 설정이라 경로는 읽을 때 정한다(모듈 상수였다).
// [WHY 2026-12-12] 대상이 여럿(한 데몬) — 데이터 폴더가 대상마다 따로다 ⇒ 경로는 «대상 이름»으로 정한다(모듈 상수였다).
//   runs = 실행 기록 · archive = «정리»로 내린 실행의 기록(읽기 전용) · merge = 병합용 임시 워크트리 · owner = 실행 주인 표시.
const dirsOf = (t: string) => {
	const base = qwenBase(t);
	const runs = path.join(base, 'runs');
	return { runs, archive: path.join(runs, 'archive'), merge: path.join(base, 'merge'), owner: path.join(base, '.priv', 'agent-owner') };
};
const runDir = (r: { target: string }) => dirsOf(r.target).runs;
const COMMIT_RE = /^(feat|fix|test|docs|refactor|perf|chore|style)(\([^)]+\))?: \S/;
const RUN_ID_RE = /^[\w-]+$/; // 실행 id = 경로 조각이 될 수 있는 것만(POST 라우트와 같은 규칙)
export const ARCHIVED_ERR = '보관된 실행이다 — 읽기 전용';
const CHECK_TAIL = 60; // 검사 판정에 남기는 출력 꼬리 줄 수
const CHECK_TIMEOUT_MS = 30 * 60_000; // 검사 명령 상한(엔진 첫 빌드가 수 분)

export class AgentUnavailable extends Error {}

/** 대상 저장소(main 체크아웃) — 워크트리·병합·푸시·시험 DB·배포는 여기서.
 *  [WHY 2026-12-11] vibe-ai 로 떼어 냄 — 예전엔 «도구가 있는 저장소 = 일하는 저장소»였다. 이제 실행기·검사기(bin/*)는 도구 자리(`tool()`),
 *  git 은 대상 저장소(VIBE_AI_TARGET · ./target). 설정이 없거나 깨졌으면 이유를 담아 503. */
export function repoRoot(t: string): string {
	if (!dev)
		throw new AgentUnavailable(
			'로컬 에이전트는 로컬 앱(vite dev)에서만 쓸 수 있다 — 빌드본에는 실행기 자리가 고정되지 않는다'
		);
	try {
		target(t);
	} catch (e) {
		throw new AgentUnavailable((e as Error).message);
	}
	const other = foreignOwner(t);
	if (other)
		throw new AgentUnavailable(
			`이 데이터 폴더의 실행은 다른 프로세스(pid ${other})가 맡고 있다 — 실행 데몬(bin/vibe-ai-agentd)과 웹 앱을 함께 쓸 땐 app/.env 에 VIBE_AI_AGENTD_URL 을 준다`
		);
	try {
		toolHome();
		targetConfig(t); // 대상 설정을 미리 읽는다 — 깨졌으면 실행을 만들기 전에 멈춘다(fail-loud)
		return targetRepo(t);
	} catch (e) {
		throw new AgentUnavailable((e as Error).message);
	}
}

/** [WHY 2026-12-12] 요청이 고른 대상 이름 — 화면의 대상 고름(쿠키 vibe_ai_target · lib/server/agentd.ts TARGET_COOKIE)을 등록된 이름으로.
 *  없거나 모르는 이름이면 기본 대상. 실행 하나를 가리키는 요청(/runs/<id>/…)은 이 값을 안 쓴다 — 그 실행의 대상이 진리. */
export function reqTarget(cookie: string | undefined): string {
	try {
		return pickTarget(cookie);
	} catch (e) {
		throw new AgentUnavailable((e as Error).message);
	}
}

/** 도구 자리의 실행기 — 🔒 대상 워크트리의 사본이 아니라 이 저장소의 것(모델은 vibe-ai 를 못 고친다). */
const tool = (rel: string) => path.join(toolHome(), rel);
/** 대상의 main 브랜치 이름(대상 설정 main_branch · 기본 main). */
const M = (r: { target: string }) => targetConfig(r.target).main_branch;

// HMR 로 이 모듈이 다시 읽혀도 실행 중인 자식 프로세스·구독을 잃지 않게 전역에 둔다.
const G = globalThis as unknown as {
	__localAgent?: { runs: Map<string, Run>; approvals: Map<string, Approval> };
};
const S = (G.__localAgent ??= { runs: new Map(), approvals: new Map() }) as {
	runs: Map<string, Run>;
	approvals: Map<string, Approval>;
	loaded?: Set<string>; // 기록을 이미 읽은 대상(이름)
	deploying?: string; // 지금 배포 중인 «실행/제안» — 동시에 하나
	merging?: Set<string>; // 병합 전 검사·병합이 진행 중인 실행
};

// [WHY 2026-12-10] 백그라운드 작업(local-agent-bg.ts)에 이 파일의 함수를 주입한다 — 양쪽 런타임 순환 import 를 피하려고.
initBgHost({
	emit,
	saveMeta,
	getRun,
	allRuns: () => [...S.runs.values()],
	repo: (r) => (repoRoot(r.target), toolHome()), // bin/qwen-local-bg = 도구 자리(대상 확인은 repoRoot 가 먼저)
	env: (r) => targetEnv(r.target),
	drain: (r) => void drainQueue(repoRoot(r.target), r, r.lastOrigin ?? '')
});

// [WHY 2026-12-17] 예약 작업(local-agent-schedule.ts) — 때가 되면 «새 작업»과 같은 길(startRun)로 띄운다. 시계는 실행을 맡는 프로세스에서만 선다.
initScheduler({
	start: ({ schedule, target: t, host, ...o }) =>
		startRun({ ...o, target: t, schedule, ...(host ? { host: hostChoice(host) ?? undefined } : {}) }),
	status: (id) => {
		loadRuns();
		return S.runs.get(id)?.status ?? null;
	},
	owns: (t) => {
		try {
			return dev && foreignOwner(t) === null;
		} catch {
			return false;
		}
	},
	pre: (t, key) => runHostCmd(t, key),
	preKeys: (t) => hostCommands(t).map((c) => c.key)
});

/**
 * [WHY 2026-12-11] 실행 주인 — 한 데이터 폴더의 실행(턴 다시 붙기 · 마무리 · 새 실행)은 한 프로세스만 맡는다.
 *   실행 데몬(agentd)과 «VIBE_AI_AGENTD_URL 없이 뜬 웹 앱»이 함께 돌면 둘 다 같은 턴에 다시 붙어 마무리를 두 번 한다 ⇒ 먼저 잡은 쪽만.
 *   표시 = qwen-local/.priv/agent-owner(pid). 그 pid 가 죽었으면 넘겨받는다. 남의 것이면 그 pid 를 돌려준다(아니면 null).
 */
function foreignOwner(t: string): number | null {
	const OWNER_FILE = dirsOf(t).owner;
	try {
		const pid = Number(fs.readFileSync(OWNER_FILE, 'utf8').trim());
		if (pid && pid !== process.pid && alive(pid)) return pid;
	} catch {
		/* 없다 — 잡는다 */
	}
	fs.mkdirSync(path.dirname(OWNER_FILE), { recursive: true, mode: 0o700 });
	fs.writeFileSync(OWNER_FILE, String(process.pid));
	return null;
}

/** [WHY 2026-12-12] 대상마다 한 번 — 그 대상의 데이터 폴더에서 실행 기록을 읽는다. 대상 하나가 깨져 있어도(저장소 없음 등) 다른 대상은 읽는다. */
function loadRuns() {
	const loaded = (S.loaded ??= new Set());
	let names: string[];
	try {
		names = targetNames();
	} catch (e) {
		throw new AgentUnavailable((e as Error).message);
	}
	for (const t of names) {
		if (loaded.has(t)) continue;
		loaded.add(t);
		try {
			loadRunsOf(t);
		} catch (e) {
			console.error(`[local-agent] 대상 ${t} 의 실행 기록을 못 읽었다:`, (e as Error).message);
		}
	}
}

function loadRunsOf(t: string) {
	const RUN_DIR = dirsOf(t).runs;
	if (!fs.existsSync(RUN_DIR)) return;
	const adopt: string[] = [];
	const other = foreignOwner(t); // 남이 주인이면 기록만 읽고 도는 턴에는 붙지 않는다
	for (const f of fs.readdirSync(RUN_DIR).filter((x) => x.endsWith('.json'))) {
		try {
			const meta = JSON.parse(fs.readFileSync(path.join(RUN_DIR, f), 'utf8')) as RunMeta;
			if (S.runs.has(meta.id)) {
				console.error(`[local-agent] 실행 id 가 겹친다(${meta.id}) — 대상 ${t} 의 것은 건너뛴다`);
				continue;
			}
			// [WHY 2026-12-11] 서버가 다시 떴다 — 떼어 띄운 턴(meta.turn)이 아직 돌거나 끝난 표시(exit)를 남겼으면 다시 붙어 이어 읽고 마무리한다.
			//   그 밖(옛 방식 턴 · 감싸개가 사라짐)은 예전처럼 쉼으로 — 그 프로세스는 이제 없다.
			if (meta.status === 'running') {
				if (other && meta.turn) {
					/* 남의 턴 — 기록 그대로(running) 둔다 */
				} else if (meta.turn && (groupAlive(meta.turn.sh) || exitCode(turnFiles(RUN_DIR, meta.id)) !== undefined)) adopt.push(meta.id);
				else meta.status = 'idle';
			}
			// [WHY 2026-12-13] 산 조각만 메모리로 — 봉인 조각은 읽을 때 푼다(./agent-log)
			const log = loadLog(RUN_DIR, meta.id);
			// 대상 = 이 기록이 있던 데이터 폴더의 대상(기록에 적힌 값보다 자리가 진리 — 옛 기록에는 값이 없다)
			S.runs.set(meta.id, {
				...meta,
				target: t,
				events: log.events as Ev[],
				logBase: log.base,
				carry: log.carry,
				liveBytes: log.liveBytes,
				subs: new Set()
			});
		} catch {
			/* 깨진 기록 하나는 건너뛴다 — 목록 전체를 죽이지 않는다(데이터 값의 폴백) */
		}
	}
	if (!other) reconcileAllBg(t); // [WHY 2026-12-10] 서버 재시작 뒤 — 백그라운드 작업의 pid 가 죽어 있으면 lost, exit 파일이 있으면 결과 이어 받기
	for (const id of adopt) adoptTurn(S.runs.get(id)!);
	if (!other) for (const r of S.runs.values()) if (r.target === t) reconcileDeploys(r);
}

/** [WHY 2026-12-11] 서버 재시작 뒤 도는 턴에 다시 붙는다 — 백그라운드 토큰·소켓을 되살리고, LLM 임대를 다시 세고, 파일을 이어 읽는다. */
function adoptTurn(r: Run) {
	const t = r.turn!;
	let repo: string;
	try {
		repo = repoRoot(r.target);
	} catch (e) {
		r.status = 'idle';
		saveMeta(r);
		console.error(`[local-agent] ${r.id} 턴에 다시 붙지 못했다:`, (e as Error).message);
		return;
	}
	if (t.bgToken) {
		seedBgToken(r.id, t.bgToken);
		ensureBgListener(r.id);
	}
	emit(r, { t: 'log', v: `🔁 서버가 다시 떴다 — 도는 턴(${t.host})에 다시 붙어 이어 읽는다` });
	followTurn(repo, r, adoptLlm(t.host));
}

function saveMeta(r: Run) {
	const RUN_DIR = runDir(r);
	fs.mkdirSync(RUN_DIR, { recursive: true });
	// draining 은 메모리 전용(서버 재시작 뒤 남으면 stale 띠가 된다) — 기록에 싣지 않는다
	const { events: _e, subs: _s, draining: _d, logBase: _b, carry: _c, liveBytes: _l, ...meta } = r;
	fs.writeFileSync(path.join(RUN_DIR, `${r.id}.json.tmp`), JSON.stringify(meta, null, 1));
	fs.renameSync(path.join(RUN_DIR, `${r.id}.json.tmp`), path.join(RUN_DIR, `${r.id}.json`));
}

// 실행의 기록 상태(./agent-log 모양) — Run 의 필드를 그대로 가리킨다. 봉인 뒤에는 putLog 로 되돌려 쓴다.
const logOf = (r: Run): LogState => ({ base: r.logBase ?? 0, events: r.events, carry: (r.carry ??= []), liveBytes: r.liveBytes ?? 0 });
function putLog(r: Run, st: LogState) {
	r.events = st.events as Ev[];
	r.logBase = st.base;
	r.carry = st.carry;
	r.liveBytes = st.liveBytes;
}

function emit(r: Run, e: Ev) {
	const ev = { ...e, ts: Date.now() };
	r.events.push(ev);
	const st = logOf(r);
	try {
		appendLive(runDir(r), r.id, st, ev);
	} catch {
		/* 기록 실패는 화면 흐름을 막지 않는다 */
	}
	r.liveBytes = st.liveBytes;
	for (const s of r.subs) s(ev);
	// [WHY 2026-12-13] 턴이 끝나 쉴 때 산 조각이 크면 봉인(zstd) — 도는 턴 중간에는 자르지 않는다
	if (e.t === 'status' && e.v !== 'running' && st.liveBytes > SEAL_BYTES)
		try {
			seal(runDir(r), r.id, st);
			putLog(r, st);
		} catch (x) {
			console.error(`[local-agent] ${r.id} 기록 봉인 실패:`, (x as Error).message);
		}
}

function setStatus(r: Run, st: Status) {
	r.status = st;
	saveMeta(r);
	emit(r, { t: 'status', v: st });
}

/** [WHY 2026-12-12] 사용자 «미병합 뜨는건 왜지» — «미병합 N»은 턴 끝에만 재고 앱의 병합 버튼만 0 으로 돌렸다 ⇒ 터미널(git)로
 *  main 에 넣으면 끝난 실행에 경고가 그대로 남았다. 목록을 읽을 때 뒤에서 다시 잰다(다음 목록 갱신에 반영) — 30초에 한 번만,
 *  미병합이 남은 «쉬는» 실행만(일하는 중·병합 중이면 턴 끝/병합이 잰다). 숫자만 고친다 — r.merged(앱이 병합한 표시)는 건드리지 않는다. */
let unmergedAt = 0;
async function refreshUnmerged() {
	if (Date.now() - unmergedAt < 30_000) return;
	const todo = [...S.runs.values()].filter((r) => (r.unmerged ?? 0) > 0 && r.status !== 'running' && !S.merging?.has(r.id));
	if (!todo.length) return;
	unmergedAt = Date.now();
	const fetched = new Set<string>();
	for (const r of todo) {
		let repo: string;
		try {
			repo = repoRoot(r.target);
		} catch {
			continue; // 그 대상이 지금 깨져 있다 — 다음에
		}
		if (!fetched.has(r.target)) {
			fetched.add(r.target);
			await exec(['fetch', '-q', 'origin', M(r)], repo).catch(() => {});
		}
		const own = await exec(['rev-list', '--count', `origin/${M(r)}..${r.branch}`], repo).then(
			(o) => Number(o.trim()) || 0,
			() => undefined
		);
		if (own === undefined || own === r.unmerged) continue;
		r.unmerged = own;
		saveMeta(r);
	}
}

/** [WHY 2026-12-10] 사용자 «병합은 됐는데 사이드바에 오류로 남는다» — 마지막 턴이 병합 커밋 단계에서 실패(오류)했더라도, 그 «뒤에»
 *  main 병합이 성공했으면 그 오류는 해소된 것이다 ⇒ 끝남으로 되돌린다. 순서로만 판정한다(병합 뒤에 새 턴이 또 실패했으면 그 오류는 남긴다). */
function healMergedError(r: Run) {
	if (r.status !== 'error' || !r.merged) return;
	let lastErr = -1;
	let lastMerged = -1;
	// 봉인 조각 쪽은 상태 사건(carry)으로 본다 — status · merged 가 거기 남는다
	const seen = [...(r.carry ?? []), ...r.events.map((e, k) => ({ n: (r.logBase ?? 0) + k, e }))];
	for (const { n, e } of seen) {
		if (e.t === 'status' && e.v === 'error') lastErr = n;
		else if (e.t === 'merged') lastMerged = n;
	}
	if (lastMerged > lastErr) setStatus(r, 'done');
}

/** 한 대상의 실행 목록(t = 대상 이름). */
export function listRuns(t: string): RunMeta[] {
	repoRoot(t);
	loadRuns();
	for (const r of S.runs.values()) healMergedError(r);
	void refreshUnmerged();
	return [...S.runs.values()]
		.filter((r) => r.target === t)
		.map(summarize)
		.sort((a, b) => b.created.localeCompare(a.created));
}

function summarize({ events, subs: _s, draining: _d, logBase, carry: _c, liveBytes: _l, ...m }: Run): RunMeta {
	// [WHY 2026-12-10] usage 사건이 없는 실행(이 기능 전 · 옛 처리기로 도는 중) = Claude Code 세션 기록에서 컨텍스트를 읽는다(local-agent-ctx.ts).
	//   봉인된 기록(logBase > 0)은 usage 시대의 것이다.
	return (logBase ?? 0) > 0 || events.some((e) => e.t === 'usage') ? m : { ...m, lastCtx: transcriptCtx(m.wt, m.sessionId) ?? m.lastCtx };
}

/** 실행 하나의 메타(대상 포함) — 목록과 같은 모양. 보관된 실행이면 archived: true. 없으면 null.
 *  [WHY 2026-12-12] 사용자 «vibe-ai 세션을 열어놓고 다른 대상으로 이동이 가능 … 헤더에 이게 vibe-ai 세션이라는 걸 표시» · «/ 를 입력하면
 *  다른 대상 스킬들이 뜸» — 목록은 고른 대상(쿠키)의 것뿐이라 다른 대상 실행을 열면 화면이 그 실행을 몰랐다(헤더 · «/» 목록이 쿠키를 따랐다).
 *  실행은 id 로 어느 대상에서든 열리므로 화면이 이것으로 그 실행의 대상을 안다. */
export function runSummary(id: string): (RunMeta & { archived?: boolean }) | null {
	loadRuns();
	const r = S.runs.get(id);
	if (r) return summarize(r);
	const a = readArchivedRun(id);
	return a ? { ...a.meta, archived: true } : null;
}

/** [WHY 2026-12-10] 보관 목록 — «정리»로 내린 실행(runs/archive/*.json)을 같은 RunMeta 모양으로(최근 것 먼저 · 상한 200).
 *  사용자는 사이드바 «보관됨» 탭으로 대화 기록만 본다 — 워크트리는 이미 지워졌고 조작은 모두 거부한다(읽기 전용). */
export function listArchivedRuns(t: string): RunMeta[] {
	repoRoot(t);
	const ARCHIVE_DIR = dirsOf(t).archive;
	if (!fs.existsSync(ARCHIVE_DIR)) return [];
	const metas: RunMeta[] = [];
	for (const f of fs.readdirSync(ARCHIVE_DIR).filter((x) => x.endsWith('.json'))) {
		try {
			metas.push({ ...(JSON.parse(fs.readFileSync(path.join(ARCHIVE_DIR, f), 'utf8')) as RunMeta), target: t });
		} catch {
			/* 깨진 기록 하나는 건너뛴다 — 목록 전체를 죽이지 않는다(loadRuns 와 같은 태도) */
		}
	}
	return sortArchivedRuns(metas);
}

/** 보관된 실행인가 — 정리로 기록만 runs/archive/ 로 옮겨진 실행. id 는 경로 조각으로 쓸 수 있는 것만 받는다. */
export function isArchivedRun(id: string): boolean {
	return archiveOf(id) !== null;
}

/** 그 id 의 보관 기록이 있는 폴더 · 대상 — 요청은 id 만 준다 ⇒ 대상들을 차례로 찾는다(대상이 깨져 있으면 건너뛴다). */
function archiveOf(id: string): { dir: string; target: string } | null {
	if (!RUN_ID_RE.test(id)) return null;
	let names: string[];
	try {
		names = targetNames();
	} catch {
		return null;
	}
	for (const t of names) {
		const dir = dirsOf(t).archive;
		if (fs.existsSync(path.join(dir, `${id}.json`))) return { dir, target: t };
	}
	return null;
}

/** 보관 실행의 기록 한 건 — 메타 + 사건 전부(stream 이 한 번 내보내는 읽기 경로). 없거나 깨졌으면 null. */
export function readArchivedRun(id: string): { meta: RunMeta; events: Ev[] } | null {
	const a = archiveOf(id);
	if (!a) return null;
	const ARCHIVE_DIR = a.dir;
	try {
		const meta = {
			...(JSON.parse(fs.readFileSync(path.join(ARCHIVE_DIR, `${id}.json`), 'utf8')) as RunMeta),
			target: a.target
		};
		return { meta, events: readAll(ARCHIVE_DIR, id) as Ev[] };
	} catch {
		return null;
	}
}

export function getRun(id: string): Run {
	loadRuns();
	const r = S.runs.get(id);
	if (!r) throw new Error(`실행 ${id} 가 없다`);
	return r;
}

/** [WHY 2026-12-17] 사람이 예약이 띄운 실행에 이어서 지시를 보냈다 — 그 실행을 작업 탭에 올린다(RunMeta.schedule.talked).
 *  화면의 «이어서 지시»(POST /api/agent/runs + runId)만 부른다 — 서버가 스스로 잇는 턴(백그라운드 완료 · 충돌 해결 · 다시 돌리기)은 대화가 아니다. */
export function noteTalked(id: string) {
	const r = S.runs.get(id);
	if (!r?.schedule || r.schedule.talked) return;
	r.schedule = { ...r.schedule, talked: true };
	saveMeta(r); // 화면은 보낸 뒤 목록을 다시 받는다(loadRuns) — 사건은 남기지 않는다
}

/** 사건 흐름 구독 — from 번째(절대 번호)부터 다시 보내고 이어서 실시간.
 *  [WHY 2026-12-13] tail 을 주고 from=0 이면 «창»만: {t:'window', base, total} → 창 앞 상태 사건 {t:'carry', n, e} → base 부터의 사건(./agent-log). */
export function subscribe(id: string, from: number, cb: (e: Ev) => void, tail?: number): () => void {
	const r = getRun(id);
	const dir = runDir(r);
	const st = logOf(r);
	const total = st.base + st.events.length;
	if (tail && from === 0) {
		from = windowStart(total, tail, (a, b) => readRange(dir, r.id, st, a, b));
		cb({ t: 'window', base: from, total });
		for (const c of carryBefore(st, from)) cb({ t: 'carry', n: c.n, e: c.e });
	}
	for (const e of readRange(dir, r.id, st, from, total)) cb(e as Ev);
	r.subs.add(cb);
	return () => r.subs.delete(cb);
}

/** 보관된 실행의 흐름 — 메모리에 다 올린 기록으로 같은 창 규칙(산 실행과 같은 모양의 사건 줄). */
export function archivedStream(events: Ev[], from: number, tail?: number): Ev[] {
	const st = wholeState(events);
	const out: Ev[] = [];
	if (tail && from === 0) {
		from = windowStart(events.length, tail, (a, b) => events.slice(a, b));
		out.push({ t: 'window', base: from, total: events.length });
		for (const c of carryBefore(st, from)) out.push({ t: 'carry', n: c.n, e: c.e });
	}
	return out.concat(events.slice(from));
}

/** [WHY 2026-12-13] 이전 기록 — 절대 번호 before 앞의 limit 건(화면이 위로 올리면 부른다). 보관된 실행도. */
export function readOlder(id: string, before: number, limit: number): { from: number; events: Ev[] } {
	const from = Math.max(0, before - limit);
	if (isArchivedRun(id)) return { from, events: (readArchivedRun(id)?.events ?? []).slice(from, before) };
	const r = getRun(id);
	return { from, events: readRange(runDir(r), r.id, logOf(r), from, before) as Ev[] };
}

// [WHY 2026-12-18] 출처 꼬리말 = 실제로 돈 모델 · 호스트(미스트랄 5 나노가 생겼다 — 예전엔 «qwen4 · gpu1» 고정이라 나노 실행 커밋의 출처가 틀렸다).
export function generatedBy(model?: string, host?: string): string {
	if (model === 'mistral-5-nano') return 'qwen-local (mistral-5-nano · gpu2 Basalt)';
	return `qwen-local (${model || 'qwen4-35b-a3b'} · ${host === 'mac' ? 'mac oMLX' : `${host || 'gpu1'} Basalt`})`;
}

const STUDIO_PROMPT = (r: Run, pg?: boolean, by = generatedBy()) =>
	[
		'# 스튜디오 로컬 에이전트 규칙',
		`- 너는 이 작업만을 위해 만든 git 워크트리(브랜치 ${r.branch}, origin/${M(r)} 에서 갈라짐)에서 일한다. 다른 세션은 이 폴더를 쓰지 않는다.`,
		'- 작업 단위가 끝나면 네가 직접 커밋한다: `git add -- <경로…> && git commit -m "<type>: <한국어 제목>" -m "<한국어 본문>" -- <경로…>`.',
		'  type 은 feat · fix · test · docs · refactor · perf · chore · style 중 하나(commit-msg 훅이 형식을 검사한다). 메시지는 -m 을 여러 번 쓴다 — $(…)·heredoc 은 막힌다.',
		`  마지막 -m 은 \`-m "Generated-By: ${by}"\` 로 출처를 남긴다. Co-Authored-By 트레일러는 붙이지 않는다.`,
		'  git add -A · git add . · --amend · --no-verify · 다른 브랜치 만들기 · push · merge 는 막혀 있다. 푸시는 턴이 끝난 뒤 스튜디오가 한다.',
		// [WHY 2026-12-12] 사용자 «이거 git commit 은 왜 걸리는 거지» — 커밋 앞에 확인용 반복문(for · $(…) · | · ||)을 이어 붙이자
		//   «워크트리 커밋» 확정 허용(guard.py git_commit_chain)을 못 타고 검사 모델 → «git 이력 변경» 확정 확인으로 승인 카드가 떴다.
		//   울타리는 그대로 두고 모양만 안내한다 — 확인은 먼저 따로 돌리고, 커밋 줄에는 cd · git add · git commit · git status/log · echo 만.
		'  커밋 명령에는 다른 명령을 앞뒤로 잇지 않는다 — 반복문(for) · $(…) · 파이프(|) · || · grep 같은 확인은 먼저 따로 실행하고, 커밋 줄은',
		'  `cd` · `git add -- <경로…>` · `git commit …` · `git status`/`git log` · `echo` 만 && 로 잇는다. 그래야 승인 없이 바로 통과한다(섞으면 사람 승인 카드가 뜬다).',
		// [WHY 2026-12-11] 대상 전용 줄(데이터 폴더 유무 · 가이드·위키 자리)은 대상 설정 prompt.studio 가 쥔다.
		...targetConfig(r.target).prompt.studio,
		...(pg
			? [
					'- PG 통합 시험용 이 실행 전용 로컬 DB 가 LOCAL_PG_URL 에 있다(쓰기 가능 · 프로덕션 아님).'
				]
			: []),
		'- 명령이 «확인»으로 막히면 사용자가 화면에서 승인할 때까지 기다린다. 거부되면 우회하지 말고 이유를 보고한다.',
		...hostCmdPrompt(r),
		...deployPrompt(r),
		...schedPrompt(r),
		'- 커밋하지 못하고 남긴 변경이 있으면 마지막 답의 맨 끝에 그 메시지를 아래 형식으로 적는다 — 스튜디오가 대신 커밋한다:',
		'```commit',
		'<type>: <한국어 제목>',
		'',
		'<한국어 본문 몇 줄>',
		'```'
	].join('\n');

/** [WHY 2026-12-17] 다시 돌리기 — 한 실행에서 모델이 요청할 수 있는 횟수. 출력에 섞인 바깥 글자가 요청을 부추겨도 끝없이 돌지 않게. */
const HOST_CMD_MAX = 5;

/** 다시 돌리기 안내 — 대상 설정 host_commands 에 model 이 켜진 명령이 있을 때만. */
function hostCmdPrompt(r: Run): string[] {
	const cs = hostCommands(r.target).filter((c) => c.model);
	if (!cs.length) return [];
	return [
		'- 샌드박스 밖에서만 도는 명령(운영 DB · ssh 가 필요한 것)은 네가 직접 돌리지 않는다. 출력이 더 필요하면 마지막 답의 맨 끝에 아래 블록',
		'  하나로 «다시 돌리기»를 요청한다 — 턴이 끝난 뒤 실행 데몬이 대상 저장소 main 체크아웃(병합된 코드)에서 돌려 출력을 다음 턴에 넣는다.',
		`  한 턴에 한 줄(블록의 첫 줄만 돈다) · 이 실행에서 모두 ${HOST_CMD_MAX}번까지 · 고친 코드는 사람이 main 에 병합하기 전엔 반영되지 않는다. 쓸 수 있는 명령:`,
		...cs.map((c) => `  - \`${c.key}\` — ${c.label}${c.args_re ? ` · 덧붙일 인자 모양 \`${c.args_re}\`` : ' · 인자 없음'}`),
		'  명령이 그림을 남기면 출력 끝에 그림 경로(작업 폴더 기준)가 붙는다 — Read 도구로 필요한 것만 열어 본다.',
		'```host-cmd',
		`${cs[0].key}`,
		'```'
	];
}

/** 받은 출력 뒤에 붙일 한 줄 — 더 요청할 수 있나. */
function hostCmdHint(r: Run): string[] {
	const left = HOST_CMD_MAX - (r.hostCmds ?? 0);
	if (left > 0 && hostCommands(r.target).some((c) => c.model))
		return [`- 출력이 더 필요하면 답 끝 \`\`\`host-cmd 블록으로 다시 돌리기를 요청할 수 있다(이 실행에서 남은 횟수 ${left}) — 아니면 이 출력만으로 판정한다.`];
	return ['- 판정은 이 출력만으로 한다.'];
}

/** [WHY 2026-12-17] 턴 끝 — 답 끝 ```host-cmd 요청을 검사해 샌드박스 밖에서 돌리고, 출력을 대기열 맨 앞(같은 세션 이어 감)에 넣는다.
 *  턴의 status 가 running 인 동안 돈다 ⇒ 그 사이 온 사람 지시는 대기열 뒤에 쌓인다. 거절 · 실패는 화면에만 남기고 이어 가지 않는다. */
async function hostCmdAfterTurn(r: Run, finalText: string, opts: StartOpts) {
	const cmds = Object.fromEntries(hostCommands(r.target).map((c) => [c.key, c]));
	const req = parseHostCmdRequest(finalText, cmds);
	if (!req) return;
	if ('error' in req) {
		emit(r, { t: 'error', v: `⚠ 다시 돌리기 요청을 거절했다 — ${req.error}` });
		return;
	}
	if ((r.hostCmds ?? 0) >= HOST_CMD_MAX) {
		emit(r, { t: 'error', v: `⚠ 다시 돌리기는 한 실행에 ${HOST_CMD_MAX}번까지다 — 더 돌리지 않는다` });
		return;
	}
	r.hostCmds = (r.hostCmds ?? 0) + 1;
	saveMeta(r);
	if (req.extra) emit(r, { t: 'log', v: `🖥 다시 돌리기 요청 ${req.extra + 1}줄 중 첫 줄만 돈다` });
	emit(r, { t: 'log', v: `🖥 다시 돌리기 — ${[req.key, ...req.args].join(' ')} (샌드박스 밖 · ${r.hostCmds}/${HOST_CMD_MAX})` });
	let pre: PreResult;
	try {
		pre = await runHostCmd(r.target, req.key, req.args, 'rerun');
	} catch (e) {
		emit(r, { t: 'error', v: `⚠ 다시 돌리기 실패 — ${(e as Error).message}` });
		return;
	}
	r.queue = [
		{
			prompt: '[다시 돌린 명령] 지난 턴 끝에 요청한 명령의 출력이다 — 이 출력에서부터 이어서 진행하라.',
			pre,
			model: opts.model,
			think: opts.think,
			compact: opts.compact,
			web: opts.web,
			korean: opts.korean,
			host: opts.host,
			ts: Date.now()
		},
		...(r.queue ?? [])
	];
	saveMeta(r);
}

// ── 예약 제안(제안 = 모델 · 반영 = 사람의 버튼) ─────────────────────────
// [WHY 2026-12-17] 사용자 «모델이 스스로 예약 수정도 가능하지?» → «만들어 주고 코드도 같은 방식으로» — Chat(도구 schedule_chat · schedule_change)과
//   같은 규칙(#lib/sched-proposal)으로, Code 는 배포 제안처럼 답 끝 ```schedule 블록 → 서버 검사 → 화면 카드 → 사람이 «적용». 예약은 사람이 없는 동안
//   계속 도는 무인 실행이라 모델이 직접 바꾸지 못한다(명령 출력 · 웹 글에 섞인 지시로 예약이 몰래 생기거나 바뀌지 않게).
//   예약이 띄우고 아직 사람이 말을 걸지 않은 무인 실행에는 안내하지 않고 블록도 받지 않는다(누를 사람이 없고, 무인 출력이 예약을 부추기지 않게).
const SCHED_PROPOSALS_MAX = 5;
const unattended = (r: Run) => !!r.schedule && !r.schedule.talked;

function schedPrompt(r: Run): string[] {
	if (unattended(r)) return [];
	let list: ReturnType<typeof listSchedules> = [];
	try {
		list = listSchedules(r.target);
	} catch {
		/* 예약 파일을 못 읽어도 턴은 돈다 */
	}
	const keys = hostCommands(r.target).map((c) => c.key);
	return [
		'- 예약 작업(정해진 때에 지시 하나로 새 작업을 띄우는 것)은 네가 직접 만들거나 바꾸지 않는다. 사람이 예약을 만들거나 고치거나 끄거나 지우라고 하면',
		'  마지막 답의 맨 끝에 아래 블록으로 «제안»한다 — 사람이 화면 카드를 눌러야 반영된다(블록 안에 JSON 하나 · 여럿이면 줄마다 하나 · 이미 반영됐다고 말하지 않는다).',
		'  만들기 {"op":"create","title":"…","prompt":"…(그때 혼자 읽어도 되는 완결된 지시)","when":{"kind":"daily","time":"09:00"}}',
		'  when.kind = daily · weekdays(time HH:MM) · weekly(time · days 0=일…6=토) · once(at YYYY-MM-DDTHH:MM) · cron(expr 5칸) — 시각은 이 맥의 지역 시간',
		'  고치기 {"op":"update","id":"<아래 id>", 바꿀 칸만(title · prompt · when · enabled · pre)} · 끄기 = "enabled":false · 지우기 {"op":"delete","id":"<id>"}',
		...(keys.length ? [`  pre(먼저 돌릴 명령) = 허용 목록 키만: ${keys.join(' · ')} · 없애기 = null`] : []),
		`  이 대상의 지금 예약(${list.length}개):`,
		...listForModel(list, new Date(), 150)
			.split('\n')
			.map((l) => `  ${l}`),
		'```schedule',
		'{"op":"update","id":"<id>","enabled":false}',
		'```'
	];
}

/** 턴 끝 — 답 끝 ```schedule 블록을 검사해 카드(sched_proposal)로 띄운다. 틀린 것은 «받지 않았다»(hold)로만 남긴다. */
function proposeSchedules(r: Run, finalText: string) {
	const raws = scheduleBlocks(finalText);
	if (!raws.length) return;
	if (unattended(r)) {
		emit(r, { t: 'hold', v: '예약 제안을 받지 않았다 — 예약이 띄운 무인 실행이다(사람이 이어서 지시한 뒤의 제안만 받는다)' });
		return;
	}
	if (raws.length > SCHED_PROPOSALS_MAX) emit(r, { t: 'hold', v: `예약 제안이 ${raws.length}개다 — 앞의 ${SCHED_PROPOSALS_MAX}개만 받는다` });
	const keys = hostCommands(r.target).map((c) => c.key);
	for (const raw of raws.slice(0, SCHED_PROPOSALS_MAX)) {
		const p = checkProposal(raw, listSchedules(r.target), { preKeys: keys });
		if ('error' in p) {
			emit(r, { t: 'hold', v: `예약 제안을 받지 않았다 — ${p.error}` });
			continue;
		}
		const sp: SchedProp = { id: Math.random().toString(36).slice(2, 10), p, state: 'proposed' };
		(r.schedProps ??= []).push(sp);
		saveMeta(r);
		emit(r, { t: 'sched_proposal', id: sp.id, p });
	}
}

/** 사람이 누른 예약 제안 — 만들기(실행 설정 = 누른 화면의 헤더 값) · 고치기 · 지우기. 반영은 저장된 제안 그대로(화면이 보낸 내용은 받지 않는다). */
export function applySchedProposal(id: string, pid: string, prefs: unknown, origin: string): string {
	const r = getRun(id);
	const sp = r.schedProps?.find((x) => x.id === pid);
	if (!sp) throw new Error('없는 예약 제안이다');
	if (sp.state !== 'proposed') throw new Error(`이미 ${sp.state === 'applied' ? '반영한' : '거부한'} 제안이다`);
	const p = sp.p;
	let sched: string;
	if (p.op === 'create') sched = createSchedule(r.target, { title: p.title, prompt: p.prompt, when: p.when, enabled: true, prefs, pre: p.pre }, origin).id;
	else if (p.op === 'update') sched = updateSchedule(p.id, { ...p.patch, ...(p.patch.pre === null ? { pre: '' } : {}) }, origin).id;
	else {
		deleteSchedule(p.id);
		sched = p.id;
	}
	sp.state = 'applied';
	sp.sched = sched;
	saveMeta(r);
	emit(r, { t: 'sched_proposal_done', id: pid, state: 'applied', sched });
	return sched;
}

export function rejectSchedProposal(id: string, pid: string) {
	const r = getRun(id);
	const sp = r.schedProps?.find((x) => x.id === pid);
	if (!sp) throw new Error('없는 예약 제안이다');
	if (sp.state !== 'proposed') throw new Error('이미 처리한 제안이다');
	sp.state = 'rejected';
	saveMeta(r);
	emit(r, { t: 'sched_proposal_done', id: pid, state: 'rejected' });
}

/** 배포 제안 안내 — 대상 설정에 deploy 절이 있을 때만(없으면 «배포는 사람이 한다» 한 줄). */
function deployPrompt(r: Run): string[] {
	const d = targetConfig(r.target).deploy;
	if (!d) return ['- 배포는 네가 하지 않는다 — 필요하면 마지막 답에 사람에게 그렇게 적는다.'];
	return [
		'- 배포는 네가 하지 않는다(이 환경엔 배포 비밀값이 없다). 배포가 필요하면 마지막 답 끝에 명령 한 줄을 아래 형식으로 «제안»한다 —',
		'  사람이 화면에서 검토하고 버튼으로 실행한다. 쓸 수 있는 명령:',
		`  ${deployMenu(d)}`,
		// [WHY 2026-12-12] 사용자 «시험 서버 배포 해줘 하면 똑같이 제안» — 배포만 시킨 지시에 스크립트를 직접 돌리거나(검사 훅이 막는다)
		//   코드를 고치러 가지 않게. 고칠 것이 없으면 커밋 없이 제안만 하면 버튼이 바로 눌린다(올릴 판 = 제안 때의 origin/main · pickRef).
		// [WHY 2026-12-12] 여러 대상은 한 블록에 한 줄씩 — 카드가 줄마다 생기고 위에서부터 차례로 열린다. 올릴 판은 서버가 정하므로
		//   DEPLOY_REF 를 붙이면 허용 목록이 거절한다(📐 세 곳 배포 제안이 그렇게 한 번 통째로 거절됐다).
		'  사람이 «…배포해 줘»처럼 배포만 시키면: 스크립트를 직접 돌리지 말고, 고칠 코드가 없으면 아무것도 커밋하지 말고, 아래 블록 하나로 답한다. 여러 대상을 차례로 올리려면 블록 안에 한 줄씩 순서대로 적는다(앞 줄이 성공해야 다음 줄이 열린다). 명령 앞뒤에 DEPLOY_REF 같은 변수나 다른 인자를 붙이지 않는다 — 올릴 판은 서버가 정한다.',
		// [WHY 2026-12-14] 사용자 «왜 시험 대상에 먼저 배포하자고 제안을 안 했지?» — 순서 규칙이 안내문에 없어 실자금 대상만 제안됐다(서버 검사 = stagingGap).
		...stagingRuleLines(d),
		'```deploy',
		d.example,
		'```'
	];
}

function newId(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

// [WHY 2026-12-09] model·think·web·korean = Code(/agent) 헤더의 공용 설정(사용자 «Chat 헤더처럼 동일하게») —
//   bin/qwen-local 환경변수(QWEN_LOCAL_MODEL/THINK/WEB/KOREAN)로 넘긴다. 없으면 런처 기본값(예전 행동) 그대로.
type StartOpts = {
	prompt: string;
	images?: string[];
	runId?: string;
	/** 새 실행의 대상 이름(등록된 이름) — 이어서 지시(runId)는 그 실행의 대상을 쓴다(이 값은 보지 않는다). */
	target?: string;
	origin: string;
	model?: string;
	think?: string;
	compact?: number; // [WHY 2026-12-10] 자동 압축 기준(토큰) — bin/qwen-local QWEN_LOCAL_COMPACT
	web?: boolean;
	korean?: boolean;
	host?: LlmHostChoice;
	schedule?: { id: string; title: string }; // [WHY 2026-12-17] 예약 작업이 띄운 새 실행(local-agent-schedule.ts) — 이어서 지시에는 쓰지 않는다
	/** [WHY 2026-12-17] 예약의 «먼저 돌린 명령» 결과 — 화면엔 지시(user)와 따로 «pre» 사건(접힌 출력 블록), 모델엔 지시 끝에 붙인 글(prePrompt). 새 실행만. */
	pre?: PreResult;
	autoMax?: number; // 0 = 무한 · [WHY 2026-12-10] 연속 실행 — 새 실행을 사이클 1 로 시작하고 최대 사이클 수만큼 이어간다(서버 내부에서도 씀)
	autoFrom?: {
		// 연속 실행 «다음 사이클» 시작 전용(서버가 이어 갈 때만) — 직전 실행의 원본 지시·사슬 id 를 새 실행에 싣는다
		chainId: string;
		cycle: number;
		max: number;
		prevId: string;
		prompt: string;
	};
};

/** 첨부 그림을 실행 워크트리 `.cache/agent-attach/` 에 쓰고 워크트리 기준 경로를 돌려준다.
 * [WHY 2026-12-09] Code 탭 그림 붙여넣기(Chat 과 같은 공용 첨부). Claude Code `-p` 는 글만 받는다 ⇒ 그림은 파일로 두고 지시 끝에 경로를
 *   붙이면 모델이 Read 도구로 본다(실측: Basalt Qwen4 가 포스터 제목을 읽었다). 자리 = 작업 폴더 안(샌드박스가 읽기 허용) · `.cache/` 는
 *   .gitignore 라 서버의 대신 커밋(changedPaths)에도 안 실린다. 받는 꼴 = `upload:<name>`(저장소) 또는 data URL(올리기 실패 대비). */
async function saveAttachments(wt: string, refs: string[]): Promise<string[]> {
	const dir = path.join(wt, '.cache', 'agent-attach');
	fs.mkdirSync(dir, { recursive: true });
	const out: string[] = [];
	for (const ref of refs) {
		const m = UPLOAD_REF_RE.exec(ref);
		let name: string;
		let buf: Buffer | null;
		if (m) {
			name = m[1];
			buf = await getBlob('uploads', name);
		} else {
			const d = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(ref);
			if (!d) throw new Error('첨부 그림 형식이 이상하다');
			name = `${Date.now().toString(36)}-${out.length}.${UPLOAD_TYPES[d[1]]}`;
			buf = Buffer.from(d[2], 'base64');
		}
		if (!buf) throw new Error(`첨부 그림을 저장소에서 못 찾았다: ${name}`);
		fs.writeFileSync(path.join(dir, name), buf);
		out.push(`.cache/agent-attach/${name}`);
	}
	return out;
}

export async function startRun(opts: StartOpts): Promise<string> {
	loadRuns();
	// [WHY 2026-12-10] 보관된 실행은 읽기 전용 — 이어서 지시 거부(워크트리는 이미 없다; getRun 이 «없다» 로 던지기 전에 보관 사유를 먼저 답한다).
	if (opts.runId && isArchivedRun(opts.runId)) throw new Error(ARCHIVED_ERR);
	// [WHY 2026-12-12] 대상 = 이어서 지시면 그 실행의 것 · 새 실행이면 요청이 고른 것(화면의 대상 고름)
	const t = opts.runId ? getRun(opts.runId).target : opts.target;
	if (!t) throw new Error('새 실행의 대상이 없다(target)');
	const repo = repoRoot(t);
	if (opts.runId) {
		const prev = getRun(opts.runId);
		if (prev.status === 'discarded') throw new Error('버린 실행이다');
		// [WHY 2026-12-10] 사용자 «일하는 중에 보낸 이어서 지시가 거부돼서 화면에 안 보인다» — 거부 대신 RunMeta.queue 에 쌓고
		//   이벤트(queued)로 화면 «대기 중인 지시» 카드를 띄운다. 턴이 끝난 지점(drainQueue)이 맨 앞부터 같은 실행으로 이어서 시작한다.
		if (prev.status === 'running' || prev.draining) {
			const { queue, n } = enqueueQueue(prev.queue ?? [], {
				prompt: opts.prompt,
				...(opts.images?.length ? { images: opts.images } : {}),
				...(opts.model ? { model: opts.model } : {}),
				...(opts.think ? { think: opts.think } : {}),
				...(opts.compact ? { compact: opts.compact } : {}),
				...(opts.web !== undefined ? { web: opts.web } : {}),
				...(opts.korean !== undefined ? { korean: opts.korean } : {}),
				...(opts.host ? { host: opts.host } : {}),
				ts: Date.now()
			});
			prev.queue = queue;
			saveMeta(prev);
			emit(prev, { t: 'queued', v: opts.prompt, n });
			return prev.id;
		}
		if (S.merging?.has(prev.id)) throw new Error('병합 전 검사·병합이 진행 중이다 — 끝난 뒤에');
	}
	// [WHY 2026-12-09] LLM 이 여러 호스트(gpu1 · gpu2 …)다 — 턴마다 스튜디오 배분기(`acquireLlm`)가 고르고 bin/qwen-local 에 QWEN_LOCAL_HOST 로 넘긴다.
	//   턴이 끝날 때까지 그 호스트를 «바쁨» 으로 쥔다(도구를 도는 동안 Basalt 는 놀고 있는 것처럼 보여 다음 실행이 같은 곳으로 몰린다).
	//   사용자가 헤더에서 호스트를 정하면(gpu1 · gpu2) 그곳만 — 자리가 없으면 다른 곳으로 넘기지 않고 사유로 거절한다.
	//   워크트리를 만들기 «전에» 잡는다 — 거절된 지시가 빈 실행을 사이드바에 남기지 않게.
	//   같은 실행의 다음 지시는 지난 턴의 호스트로 붙인다(자동일 때 — 접두 캐시 · `acquireLlm` 의 세션 고정).
	const lease = await acquireLlm(opts.host ?? 'auto', opts.runId, opts.model);
	try {
		return await startRunWith(repo, t, opts, lease);
	} catch (e) {
		lease.release();
		throw e;
	}
}

async function startRunWith(
	repo: string,
	t: string,
	opts: StartOpts,
	lease: { host: string; release: () => void; bind: (s: string) => void }
): Promise<string> {
	let r: Run;
	if (opts.runId) {
		r = getRun(opts.runId);
		if (!/^postgresql:\/\/\S+$/.test(r.pgurl ?? '')) await makeRunDb(repo, r); // 없거나 깨진 주소면 다시 만든다(run-db 는 있으면 그대로)
	} else {
		// [WHY 2026-12-12] 같은 계보(원래 지시 첫 줄)로 일하는 연속 실행이 이미 있으면 두 번째 사슬은 시작하지 않는다 — 같은 기록 문서 끝에 «사이클 N» 을 둘이 쓴다.
		if (opts.autoMax !== undefined && !opts.autoFrom) {
			loadRuns();
			const dup = lineageBusy([...S.runs.values()].filter((x) => x.target === t), { id: '' }, lineageKey(opts.prompt)); // 계보는 대상 안에서만
			if (dup) throw new Error(`같은 계보의 연속 실행이 이미 일하는 중이다(${dup}) — 그쪽을 멈춘 뒤 시작하라`);
		}
		const id = newId();
		const branch = `local/${id}`;
		// [WHY 2026-12-10] «실행마다 폴더 하나»(사용자 결정) — sandbox/<id>/{<대상 이름>,tmp}. tmp 는 여기서 만든다
		//   (bg 는 실행 폴더 밖 runs/<id>.bg — local-agent-paths.ts 머리말 [WHY 2026-12-11]; spawnBgJob 이 만든다).
		const root = newRunRoot(id, t);
		const wt = runWt(root, targetConfig(t).worktree_name);
		fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
		r = {
			id,
			target: t,
			branch,
			wt,
			root,
			status: 'idle',
			title: (opts.prompt || '(그림 첨부)').split('\n')[0].slice(0, 80),
			created: new Date().toISOString(),
			...(opts.schedule ? { schedule: opts.schedule } : {}),
			events: [],
			subs: new Set()
		};
		// [WHY 2026-12-10] 연속 실행 — 새 실행에 사슬 상태를 싣는다. autoFrom = 직전 사이클이 이어 보낸 것(prevId·원본 지시 그대로),
		//   autoMax = 사람이 «연속 실행»으로 보낸 첫 지시(사이클 1, 원본 지시 = 지금 받은 것).
		if (opts.autoFrom)
			r.auto = {
				on: true,
				prompt: opts.autoFrom.prompt,
				cycle: opts.autoFrom.cycle,
				max: opts.autoFrom.max,
				chainId: opts.autoFrom.chainId,
				prevId: opts.autoFrom.prevId
			};
		else if (opts.autoMax !== undefined) // 0 = 무한
			r.auto = { on: true, prompt: opts.prompt, cycle: 1, max: opts.autoMax, chainId: id };
		S.runs.set(id, r);
		lease.bind(id); // 새 실행 — 다음 지시가 이 호스트에 붙게
		saveMeta(r);
		emit(r, { t: 'status', v: 'created', branch, wt, root });
		if (opts.autoFrom)
			emit(r, {
				t: 'auto_from',
				id: opts.autoFrom.prevId,
				cycle: r.auto!.cycle,
				max: r.auto!.max
			});
		// [WHY 2026-12-12] 사용자 «새 작업에서 엔터를 치면 입력창에 잠시 머물다 대화창으로 간다 — 비동기로». 실측: 큰 대상 저장소의 새 실행은
		//   fetch·워크트리(~2초) + node_modules 클론·시험 DB(~20초)를 다 마친 뒤에야 id 를 돌려줬다 ⇒ 실행 기록·지시(user)를 먼저 남기고
		//   id 를 바로 돌려준다. 준비는 뒤에서 — 그동안 status=running(화면 «일하는 중» · 중지 버튼) + draining=true(이 사이에 온 지시는
		//   startRun 의 대기열 갈래로). 중지(stopRun)는 draining 을 끈다 ⇒ 준비가 끝나도 턴을 시작하지 않는다.
		r.draining = true;
		setStatus(r, 'running');
		if (opts.schedule) emit(r, { t: 'log', v: `⏰ 예약 작업 «${opts.schedule.title}» 이(가) 띄운 실행이다` });
		emit(r, { t: 'user', v: opts.prompt, ...(opts.images?.length ? { images: opts.images } : {}) });
		if (opts.pre) emit(r, preEvent(opts.pre));
		emit(r, { t: 'log', v: '📁 작업 공간 준비 중… (워크트리 · 패키지 · 시험 DB)' });
		const nr = r;
		void (async () => {
			try {
				await exec(['fetch', '-q', 'origin', M(nr)], repo);
				await exec(['worktree', 'add', '-q', '-b', branch, wt, `origin/${M(nr)}`], repo);
				cloneNodeModules(t, repo, wt);
				await makeRunDb(repo, nr);
				if (!nr.draining) {
					lease.release();
					emit(nr, { t: 'log', v: '⏹ 준비 중에 멈췄다 — 턴을 시작하지 않았다' });
					setStatus(nr, 'error');
					return;
				}
				nr.draining = false;
				await beginTurn(repo, nr, opts, lease, true);
			} catch (e) {
				nr.draining = false;
				lease.release();
				emit(nr, { t: 'error', v: `작업 공간을 못 만들었다: ${(e as Error).message}` });
				setStatus(nr, 'error');
			}
		})();
		return id;
	}
	return beginTurn(repo, r, opts, lease, false);
}

/** 화면용 «먼저 돌린 명령» 사건 — 본문(v) = 모델이 받은 것과 같은 자른 출력 · 나머지는 머리 줄 재료. */
function preEvent(p: PreResult): Ev {
	return { t: 'pre', v: p.text, key: p.key, cmd: p.cmd, code: p.code, ms: p.ms, timedOut: p.timedOut, bytes: p.bytes, ...(p.log ? { log: p.log } : {}), ...(p.why ? { why: p.why } : {}), ...(p.images?.length ? { imgNames: p.images.map((f) => path.basename(f)) } : {}), ...(p.imagesDropped?.length ? { dropped: p.imagesDropped } : {}) };
}

/** 지시 한 번의 시작 — 첨부 저장 · 지시 기록 · 호스트 기록 · running · 턴. 새 실행은 준비가 끝난 뒤 뒤에서 부른다(userShown = 지시는 이미 남겼다). */
async function beginTurn(
	repo: string,
	r: Run,
	opts: StartOpts,
	lease: { host: string; release: () => void; bind: (s: string) => void },
	userShown: boolean
): Promise<string> {
	r.verdict = undefined; // 새 커밋이 생길 수 있다 — 지난 검사 판정은 낡는다
	r.lastOrigin = opts.origin; // [WHY 2026-12-10] 백그라운드 작업 완료 이어 감(drainQueue)이 쓰는 승인 주소
	const files = opts.images?.length ? await saveAttachments(r.wt, opts.images) : [];
	if (!userShown) {
		emit(r, { t: 'user', v: opts.prompt, ...(opts.images?.length ? { images: opts.images } : {}) });
		if (opts.pre) emit(r, preEvent(opts.pre));
	}
	// 모델에게는 지시 + 먼저 돌린 명령의 출력(«데이터» 울타리) — 화면의 user 사건은 지시만이다(위 · startRun)
	if (opts.pre) opts = { ...opts, prompt: prePrompt(opts.prompt, opts.pre, hostCmdHint(r), placeHostImages(r.target, r.wt, opts.pre.images)), pre: undefined };
	if (files.length) {
		const ask = opts.prompt || '첨부한 그림을 보고 무엇이 필요한지 판단해라.';
		opts = {
			...opts,
			prompt: `${ask}\n\n[첨부 그림 ${files.length}장 — Read 도구로 열어 본다(작업 폴더 기준 경로)]\n${files.map((f) => `- ${f}`).join('\n')}`
		};
	}
	emit(r, {
		t: 'log',
		v: `🖥 LLM 호스트: ${lease.host}${(opts.host ?? 'auto') === 'auto' ? ' (자동)' : ' (지정)'}`
	});
	setStatus(r, 'running');
	let before: string;
	try {
		before = (await exec(['rev-parse', 'HEAD'], r.wt)).trim(); // 이 지시로 생긴 커밋 = before..HEAD
	} catch (e) {
		setStatus(r, 'error');
		throw e;
	}
	runTurn(repo, r, opts, before, lease);
	return r.id;
}

/** 본 저장소의 node_modules 를 APFS 클론(cp -c: 블록 공유라 디스크를 거의 안 쓴다). 실패해도 진행 — TS 시험만 못 돈다. */
function cloneNodeModules(t: string, repo: string, wt: string) {
	// [WHY 2026-12-11] 어느 node_modules 를 클론할지 = 대상 설정 node_modules(끝의 `dir/*/rest` 하나는 펼친다).
	const rels = targetConfig(t).node_modules.flatMap((rel) => {
		const m = /^(.*?)\/\*\/(.*)$/.exec(rel);
		if (!m) return [rel];
		const dir = path.join(repo, m[1]);
		return fs.existsSync(dir) ? fs.readdirSync(dir).map((a) => `${m[1]}/${a}/${m[2]}`) : [];
	});
	for (const rel of rels) {
		const src = path.join(repo, rel);
		const dst = path.join(wt, rel);
		if (!fs.existsSync(src) || !fs.existsSync(path.dirname(dst)) || fs.existsSync(dst)) continue;
		try {
			execFileSync('cp', ['-cR', src, dst]);
		} catch {
			/* 클론 하나 실패는 진행을 막지 않는다 */
		}
	}
}

/** 대상 설정 run_db 의 명령 한 벌({name}·{wt} 채움) — 🔒 대상 저장소 main 체크아웃 기준(워크트리 사본은 모델이 고칠 수 있다). */
function runDbCmd(t: string, kind: 'create' | 'drop', name: string, wt: string) {
	const d = targetConfig(t).run_db;
	if (!d) return null;
	const fill = (x: string) => x.replaceAll('{name}', name).replaceAll('{wt}', wt);
	const [cmd, ...args] = d[kind].map(fill);
	const env = Object.fromEntries(Object.entries(d.env ?? {}).map(([k, v]) => [k, fill(v)]));
	return { cmd: path.isAbsolute(cmd) ? cmd : path.join(targetRepo(t), cmd), args, env, urlRe: new RegExp(d.url_re) };
}

/** 런 전용 시험 DB — 대상 설정 run_db.create(예 대상 저장소의 bin/db-local run-db). 대상에 run_db 가 없으면 만들지 않는다. */
async function makeRunDb(repo: string, r: Run) {
	const name = `qa_${r.id.replace(/-/g, '_')}`;
	const c = runDbCmd(r.target, 'create', name, r.wt);
	if (!c) return;
	try {
		const out = await run(c.cmd, c.args, repo, c.env);
		const url = out.stdout.trim().split('\n').pop() ?? '';
		if (!c.urlRe.test(url))
			throw new Error(`시험 DB 명령이 주소가 아닌 것을 돌려줬다: ${url.slice(0, 200)}`);
		r.pgdb = name;
		r.pgurl = url;
		saveMeta(r);
		emit(r, { t: 'log', v: `🐘 시험 DB ${name}` });
	} catch (e) {
		emit(r, {
			t: 'log',
			v: `⚠ 시험 DB 를 못 만들었다(docker?) — PG 시험 없이 진행: ${(e as Error).message.slice(0, 300)}`
		});
	}
}

/** 모델 한 턴. 끝나면 커밋 정리 → 브랜치 푸시 → 배포 제안 카드. main 병합은 다이얼로그(checkAndMerge). */
function runTurn(
	repo: string,
	r: Run,
	opts: StartOpts,
	before: string,
	lease: { host: string; release: () => void }
) {
	const args = ['-p', opts.prompt, '--output-format', 'stream-json', '--verbose'];
	if (r.sessionId) args.push('--resume', r.sessionId);
	// [WHY 2026-12-10] 백그라운드 작업(bin/agent-bg) — 이 실행 전용 유닉스 소켓 + 토큰을 싣는다(샌드박스는 루프백 TCP 를 막으므로
	//   서버 주소도 소켓이다). bin/qwen-local 이 소켓을 allowUnixSockets 에 싣고 QWEN_LOCAL_BG(http://bg/<토큰>)로 모델에 넘긴다.
	const bgSock = ensureBgListener(r.id);
	const bgToken = bgSock ? ensureBgToken(r.id) : undefined;
	const env: NodeJS.ProcessEnv = {
		...process.env,
		...targetEnv(r.target), // [WHY 2026-12-11] 앱과 실행기가 같은 대상·설정·데이터 폴더를 보게
		QWEN_LOCAL_HOST: lease.host,
		QWEN_LOCAL_WORKDIR: r.wt,
		// [WHY 2026-12-10] 실행 폴더 — bin/qwen-local 이 TMPDIR·샌드박스 쓰기·다른 실행 읽기 거부를 이 폴더에 건다(새 실행만; 옛 실행은 예전 동작).
		...(r.root ? { QWEN_LOCAL_RUN_ROOT: r.root } : {}),
		QWEN_LOCAL_RUN_ID: r.id,
		// [WHY 2026-12-10] 사용자 «그 세션에서 허용했던 건 기억해 놨다가 자동으로 허용» — 기억 범위 = 연속 실행 사슬 전체(사이클마다 새 실행이라)
		//   · 아니면 이 실행. 판정·기록은 검사 훅(guard/guard.py remembered_*)이 한다.
		QWEN_LOCAL_APPROVAL_SCOPE: (r as { auto?: { chainId?: string } | null }).auto?.chainId || r.id,
		QWEN_LOCAL_APPROVAL_URL: `${opts.origin}/api/agent/approval`,
		QWEN_LOCAL_APPEND: STUDIO_PROMPT(r, !!r.pgdb, generatedBy(opts.model, lease.host)),
		...(bgSock && bgToken ? { QWEN_LOCAL_BG_TOKEN: bgToken, QWEN_LOCAL_BG_SOCK: bgSock } : {}),
		...(opts.model ? { QWEN_LOCAL_MODEL: opts.model } : {}),
		...(opts.think ? { QWEN_LOCAL_THINK: opts.think } : {}),
		...(opts.compact ? { QWEN_LOCAL_COMPACT: String(opts.compact) } : {}),
		...(opts.web ? { QWEN_LOCAL_WEB: '1' } : {}),
		...(opts.korean === false ? { QWEN_LOCAL_KOREAN: '0' } : {}),
		...(r.pgdb ? { QWEN_LOCAL_PG_DB: r.pgdb } : {})
	};
	// [WHY 2026-12-11] 떼어 띄운다(local-agent-turn.ts) — 서버가 다시 떠도 턴은 산다. 출력 = runs/<id>.turn/{out,err} · 끝 = exit 파일.
	const files = turnFiles(runDir(r), r.id);
	let sh: number;
	try {
		sh = spawnDetached(tool('bin/qwen-local'), args, { cwd: repo, env, files });
	} catch (e) {
		lease.release();
		emit(r, { t: 'error', v: `qwen-local 을 띄우지 못했다: ${(e as Error).message}` });
		setStatus(r, 'error');
		return;
	}
	const { images: _i, autoFrom: _f, autoMax: _m, schedule: _s, ...keep } = opts;
	r.turn = { sh, out: 0, err: 0, host: lease.host, before, opts: keep, final: '', ok: false, bgToken, at: new Date().toISOString() };
	saveMeta(r);
	followTurn(repo, r, lease.release);
}

/** [WHY 2026-12-11] 도는 턴의 출력 파일을 따라 읽는다(새 턴 · 서버 재시작 뒤 다시 붙기 공용). 끝(exit 파일 · 감싸개 사라짐)을 보면 마무리한다. */
function followTurn(repo: string, r: Run, release: () => void) {
	const t = r.turn!;
	const files = turnFiles(runDir(r), r.id);
	let lastUsage = ''; // usage 이벤트 접기 키(ctx:out) — 같은 값이 반복되면 생략한다(붙을 때마다 새로 센다)
	const onOut = (line: string) => {
		let m: Record<string, any>;
		try {
			m = JSON.parse(line);
		} catch {
			emit(r, { t: 'log', v: line });
			return;
		}
		if (m.type === 'system' && m.subtype === 'init') {
			r.sessionId = m.session_id;
			saveMeta(r);
			recordSeen(m.slash_commands); // 입력창 «/» 목록의 내장 명령 재료(local-agent-skills.ts)
			emit(r, { t: 'init', model: m.model, session: m.session_id });
		} else if (m.type === 'assistant') {
			for (const c of m.message?.content ?? []) {
				if (c.type === 'text' && c.text) emit(r, { t: 'text', v: c.text });
				else if (c.type === 'thinking' && c.thinking) emit(r, { t: 'think', v: c.thinking });
				else if (c.type === 'tool_use')
					emit(r, { t: 'tool', id: c.id, name: c.name, input: c.input });
			}
			// [WHY 2026-12-10] 사용자 «각 작업마다 컨텍스트가 얼마나 찼는지 보여 줘» — 입력+캐시 읽기+캐시 생성 = 이번 요청이 실은 쓴
			//   컨텍스트(output_tokens 는 별도). 값이 없으면 내지 않고, 같은 값 반복은 접는다. r.lastCtx = 사이드바 목록 % 표시용.
			const u = m.message?.usage;
			const ctx =
				(u?.input_tokens ?? 0) +
				(u?.cache_read_input_tokens ?? 0) +
				(u?.cache_creation_input_tokens ?? 0);
			if (ctx > 0) {
				const key = `${ctx}:${u?.output_tokens ?? 0}`;
				if (key !== lastUsage) {
					lastUsage = key;
					r.lastCtx = ctx;
					saveMeta(r);
					emit(r, { t: 'usage', ctx, out: u?.output_tokens ?? 0 });
				}
			}
		} else if (m.type === 'user') {
			for (const c of Array.isArray(m.message?.content) ? m.message.content : []) {
				if (c.type !== 'tool_result') continue;
				const out =
					typeof c.content === 'string'
						? c.content
						: (c.content ?? []).map((x: any) => x.text ?? '').join('\n');
				emit(r, {
					t: 'tool_result',
					id: c.tool_use_id,
					ok: !c.is_error,
					out: String(out).slice(0, 6000)
				});
			}
		} else if (m.type === 'result') {
			t.final = String(m.result ?? '');
			t.ok = m.subtype === 'success' && !m.is_error;
			emit(r, { t: 'result', ok: t.ok, turns: m.num_turns, ms: m.duration_ms });
		}
	};
	let finished = false;
	let busy = false;
	let reaping = false;
	const tick = () => {
		if (busy || finished) return;
		busy = true;
		try {
			// 끝 판정 — exit 파일이 먼저. 감싸개가 사라졌는데 exit 가 없으면(강제 종료) 끝으로 본다(그 사이 exit 가 생겼을 수 있어 한 번 더 읽는다).
			// [WHY 2026-12-11] 그리고 «그룹이 다 사라졌을 때»만 끝 — qwen-local 이 끝나도 그 아래 claude 가 남으면 같은 워크트리에서 계속 일한다
			//   (실측 fo6l). 남은 것이 있으면 그룹을 멈추고(한 번) 사라질 때까지 마무리를 미룬다.
			let code = exitCode(files);
			let done = code !== undefined || !alive(t.sh);
			if (done && groupAlive(t.sh)) {
				if (!reaping) {
					reaping = true;
					emit(r, { t: 'log', v: '⏹ 실행기는 끝났는데 그 아래 프로세스가 남았다 — 그룹을 멈춘다' });
					killTurnGroup(t.sh);
				}
				done = false;
			}
			if (done && code === undefined) code = exitCode(files);
			const o = readLines(files.out, t.out, done);
			const e = readLines(files.err, t.err, done);
			for (const l of o.lines) onOut(l);
			for (const l of e.lines) emit(r, { t: 'log', v: l });
			if (o.offset !== t.out || e.offset !== t.err) {
				t.out = o.offset;
				t.err = e.offset;
				saveMeta(r);
			}
			if (done) {
				clearInterval(timer);
				void finish(code ?? null, code === undefined ? 'SIGKILL' : null);
			}
		} catch (e) {
			console.error(`[local-agent] ${r.id} 턴 출력 읽기 실패:`, (e as Error).message);
		} finally {
			busy = false;
		}
	};
	const timer = setInterval(tick, 300);
	const finish = async (code: number | null, signal: NodeJS.Signals | null) => {
		if (finished) return;
		finished = true;
		release();
		for (const a of S.approvals.values())
			if (a.run === r.id && a.state === 'pending') decide(a.id, 'deny', '실행이 끝남');
		const { final: finalText, ok, opts, before } = t;
		if (code !== 0 && !ok)
			emit(r, { t: 'error', v: `qwen-local 이 코드 ${code ?? signal} 로 끝났다` });
		// 턴 상태를 먼저 지운다 — 마무리 중에 서버가 죽으면 다시 붙지 않고 쉼으로 남는다(마무리 두 번보다 안전)
		r.turn = undefined;
		saveMeta(r);
		fs.rmSync(files.dir, { recursive: true, force: true });
		try {
			await commitPending(r, finalText, opts.prompt, generatedBy(opts.model, t.host));
			await publish(repo, r, before);
			await proposeDeploy(r, finalText);
			proposeSchedules(r, finalText);
			if (ok) await hostCmdAfterTurn(r, finalText, opts);
			setStatus(r, ok ? 'done' : 'error');
		} catch (e) {
			emit(r, { t: 'error', v: (e as Error).message });
			setStatus(r, 'error');
		}
		// [WHY 2026-12-10] 연속 실행 — done · 대기열 빔 · 켜짐 · 사이클 남음이면 다음 사이클을 «같은 실행»의 이어서 지시로 넣는다
		//   (사용자 «클로드처럼 한 세션에서 계속» · 아래 drainQueue 가 --resume 으로 시작한다). 예전엔 사이클마다 새 실행이었다(128K 시절 —
		//   지금은 Basalt 1M + Claude Code 자동 압축). 실패(error)로 끝났으면 이어 가지 않고 멈춤 사유를 남긴다.
		// [WHY 2026-12-12] 턴 끝마다 브랜치와 main 의 사이를 잰다 — «미병합» 경고 · 다음 사이클의 낡음 안내 · 병합된 사슬 멈춤.
		const turnCommitted = !!r.head && r.head !== before; // 자동 병합의 빨리감기가 head 를 바꾸기 전에 잰다
		const mergeNote = await autoMergeAfterTurn(repo, r, opts.origin).catch(() => '');
		const autoMergeOn = !!targetConfig(r.target).auto_merge?.on;
		const st = await branchState(repo, r);
		if (st && r.unmerged !== st.own) {
			r.unmerged = st.own;
			saveMeta(r);
		}
		const idleStop = r.auto && !r.auto.stoppedReason && r.status === 'done' ? countIdle(r.auto, turnCommitted) : undefined;
		if (r.auto && !r.auto.stoppedReason) {
			const dup = shouldAutoNext(r) ? lineageBusyOf(r) : undefined;
			if (idleStop) {
				r.auto.on = false;
				r.auto.stoppedReason = idleStop;
				saveMeta(r);
				emit(r, { t: 'auto_stopped' });
			} else if (dup) {
				r.auto.on = false;
				r.auto.stoppedReason = `같은 계보의 연속 실행이 이미 일하는 중이다(${dup}) — 이 사슬은 멈췄다`;
				saveMeta(r);
				emit(r, { t: 'auto_stopped' });
			} else if (shouldAutoNext(r) && st && r.merged && st.own === 0 && !autoMergeOn) {
				r.auto.on = false;
				r.auto.stoppedReason = 'main 에 병합된 실행이다(그 뒤 새 커밋 없음) — 사슬을 멈췄다';
				saveMeta(r);
				emit(r, { t: 'auto_stopped' });
			} else if (shouldAutoNext(r)) {
				const a = r.auto;
				a.cycle += 1;
				r.queue = [
					...(r.queue ?? []),
					{ prompt: mergeNote + (st ? staleNote(st, await syncRunWithMain(r, st)) : '') + autoContinuePrompt(a.prompt, a.cycle, a.max), model: opts.model, think: opts.think, compact: opts.compact, web: opts.web, korean: opts.korean, host: opts.host, ts: Date.now() }
				];
				saveMeta(r);
				emit(r, { t: 'auto_cycle', cycle: a.cycle, max: a.max });
			}
			else if (r.status !== 'done') {
				r.auto.stoppedReason = '마지막 턴이 실패했다(오류 · 중지)';
				saveMeta(r);
			}
		}
		// [WHY 2026-12-10] status 가 running 을 떠난 이 지점에서 대기열 맨 앞을 이어서 시작한다(사용자 «이어서 지시 대기열»).
		void drainQueue(repo, r, opts.origin);
	};
}

/** [WHY 2026-12-11] 도는 턴 멈추기 = 그 그룹 전체(qwen-local · claude · 중계)에 TERM → 5초 뒤 남았으면 KILL(local-agent-turn killTurnGroup).
 *  qwen-local 에만 보내면 그 아래 claude 가 살아남아 같은 워크트리에서 계속 일한다(실측 fo6l 12-11). */
function killTurn(r: Run) {
	if (!r.turn) return;
	killTurnGroup(r.turn.sh);
}

/** 같은 사슬(chainId)의 모든 실행에서 연속 실행을 끈다 — 멈춤 버튼(stopRun)·「연속 실행 멈춤」(stopAuto)이 부른다.
 *  이번 턴은 죽이지 않는다(지금 도는 턴은 끝까지 · 다음 사이클부터 막힌다). */
function stopAutoChain(r: Run) {
	const chain = r.auto?.chainId;
	if (!chain) return;
	for (const x of S.runs.values())
		if (x.auto?.chainId === chain && x.auto.on) {
			x.auto.on = false;
			saveMeta(x);
		}
}

/** [WHY 2026-12-10] 대기열 소진 — 턴이 끝난 뒤 맨 앞 지시를 같은 실행으로 이어서 시작한다(기존 이어서 시작 경로 재사용).
 *  draining 플래그는 동기 구간에서 선점한다: 호스트 대기(acquireLlm) 사이에 온 새 지시는 거부·이중 시작 대신 queue 에 쌓이게.
 *  시작 실패면 지시를 맨 앞에 되돌리고 error 이벤트로 알린다(유저 지시를 흘려보내지 않는다). */
async function drainQueue(repo: string, r: Run, origin: string) {
	const { queue, item } = dequeueQueue(r.queue ?? []);
	if (!item) return;
	r.queue = queue;
	r.draining = true;
	saveMeta(r);
	let lease: { host: string; release: () => void; bind: (s: string) => void };
	try {
		lease = await acquireLlm(item.host ?? 'auto', r.id, item.model);
	} catch (e) {
		r.draining = false;
		r.queue = [item, ...(r.queue ?? [])];
		saveMeta(r);
		emit(r, {
			t: 'error',
			v: `⚠ 대기열 지시를 시작하지 못했다 — queue 맨 앞에 되돌렸다: ${(e as Error).message}`
		});
		return;
	}
	if (!r.draining || r.status === 'discarded') {
		lease.release(); // 기다리는 사이 stop/discard 로 대기열을 비웠다
		return;
	}
	try {
		await startRunWith(
			repo,
			r.target,
			{
				prompt: item.prompt,
				images: item.images,
				...(item.pre ? { pre: item.pre } : {}),
				runId: r.id,
				origin,
				model: item.model,
				think: item.think,
				compact: item.compact,
				web: item.web,
				korean: item.korean,
				host: item.host
			},
			lease
		);
		r.draining = false; // startRunWith 가 status=running 으로 세운 뒤라 새 지시는 일반 경로로 간다
	} catch (e) {
		lease.release();
		r.draining = false;
		r.queue = [item, ...(r.queue ?? [])];
		saveMeta(r);
		emit(r, {
			t: 'error',
			v: `⚠ 이어서 지시를 시작하지 못했다 — queue 맨 앞에 되돌렸다: ${(e as Error).message}`
		});
	}
}

/** 🔒 bin/qwen-local-check(본 저장소 것 — 워크트리 사본은 모델이 고칠 수 있다)로 워크트리에서 검사 명령을 돌린다. */
async function runCheck(repo: string, r: Run, cmd: string): Promise<{ ok: boolean; tail: string }> {
	emit(r, { t: 'check_start', cmd });
	const t0 = Date.now();
	// [WHY 2026-12-07] 줄 단위로 흘린다(check_log) — 병합 다이얼로그·터미널 패널 «검사 출력» 탭이 실시간으로 보인다.
	//   그전엔 끝날 때까지 버퍼링해 엔진 첫 빌드(수 분) 동안 화면이 비어 있었다. 기록은 배포 로그와 같은 상한(4000줄).
	const child = spawn(tool('bin/qwen-local-check'), [r.wt, cmd], {
		cwd: repo,
		env: { ...process.env, ...targetEnv(r.target), ...(r.pgurl ? { LOCAL_PG_URL: r.pgurl } : {}) },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const keep: string[] = [];
	let n = 0;
	const onLine = (v: string) => {
		keep.push(v);
		if (keep.length > CHECK_TAIL * 4) keep.shift();
		if (++n <= 4000) emit(r, { t: 'check_log', v });
		else if (n === 4001)
			emit(r, { t: 'check_log', v: '… (출력이 길어 화면에는 여기까지 — 판정은 끝까지 본다)' });
	};
	lines(child.stdout!, onLine);
	lines(child.stderr!, onLine);
	const timer = setTimeout(() => child.kill('SIGTERM'), CHECK_TIMEOUT_MS);
	const code = await new Promise<number>((resolve) => {
		let done = false;
		const fin = (c: number | null, sig: NodeJS.Signals | null) => {
			if (done) return;
			done = true;
			resolve(c ?? (sig ? 124 : 1));
		};
		child.on('close', fin);
		// 검사 명령이 띄운 손자가 파이프를 쥐어도 멈추지 않는다(runTurn 과 같은 이유)
		child.on('exit', (c, sig) => setTimeout(() => fin(c, sig), 5000));
	});
	clearTimeout(timer);
	const tail = keep.slice(-CHECK_TAIL).join('\n');
	const ok = code === 0;
	emit(r, { t: 'check', ok, code, ms: Date.now() - t0, tail: tail.slice(-8000) });
	return { ok, tail };
}

function lines(stream: NodeJS.ReadableStream, cb: (l: string) => void) {
	let buf = '';
	stream.on('data', (d: Buffer) => {
		buf += d.toString('utf8');
		let i: number;
		while ((i = buf.indexOf('\n')) >= 0) {
			const l = buf.slice(0, i).trimEnd();
			buf = buf.slice(i + 1);
			if (l) cb(l);
		}
	});
	stream.on('end', () => buf.trim() && cb(buf.trim()));
}

/** 바뀐 경로(-z 형식: 이름 바꾸기는 새 이름·옛 이름 두 칸). */
async function changedPaths(wt: string): Promise<string[]> {
	const raw = await exec(['status', '--porcelain=v1', '-z', '-uall'], wt);
	const parts = raw.split('\0').filter(Boolean);
	const out: string[] = [];
	for (let i = 0; i < parts.length; i++) {
		const x = parts[i];
		out.push(x.slice(3));
		if (x[0] === 'R' || x[0] === 'C') out.push(parts[++i]);
	}
	return [...new Set(out)];
}

function commitMessage(finalText: string, prompt: string, id: string, by = generatedBy()): string {
	const m = finalText.match(/```commit\s*\n([\s\S]*?)```/);
	let msg = m?.[1].trim() ?? '';
	if (!COMMIT_RE.test(msg.split('\n')[0] ?? ''))
		msg = `chore(local): ${prompt.split('\n')[0].slice(0, 60)}`;
	return `${msg}\n\nGenerated-By: ${by}\nLocal-Run: ${id}\n`;
}

/** 모델이 커밋하지 않고 남긴 변경 — 서버가 대신 커밋한다(확인 명령 전에: 판정 대상 = 커밋된 트리). */
async function commitPending(r: Run, finalText: string, prompt: string, by?: string) {
	const files = await changedPaths(r.wt);
	if (!files.length) return;
	const msgFile = path.join(os.tmpdir(), `qwen-local-msg-${r.id}.txt`);
	fs.writeFileSync(msgFile, commitMessage(finalText, prompt, r.id, by));
	try {
		await exec(['add', '--', ...files], r.wt);
		// [WHY 2026-12-10] 충돌 해결 턴(mergeToMain → resolveConflictWithQwen)은 병합 진행 중이라 경로 지정 커밋이 거부된다
		//   («cannot do a partial commit during a merge») — 그때만 색인 전체로 병합 커밋을 마친다. 충돌 표시가 남았으면 커밋하지 않는다.
		const merging = fs.existsSync(path.join((await exec(['rev-parse', '--git-dir'], r.wt)).trim(), 'MERGE_HEAD'));
		if (merging) {
			// [WHY 2026-12-10] 예전 판정(`diff --cached -S<<<<<<<`)은 «그 글자가 들어간 줄이 바뀐 파일»이라, 지시문에 그 글자를 담은
			//   이 파일(local-agent.ts)이 main 에서 들어오기만 해도 «충돌 표시가 남았다»로 오판했다(실측 po97). 이제 색인의 바뀐 파일에서
			//   «줄 머리»의 표시(<<<<<<< · >>>>>>>)만 찾고, 아직 풀리지 않은(U) 경로도 남은 것으로 센다.
			const staged = (await exec(['diff', '--cached', '--name-only'], r.wt)).trim().split('\n').filter(Boolean);
			const unmerged = (await exec(['diff', '--cached', '--name-only', '--diff-filter=U'], r.wt)).trim();
			const marked = staged.length
				? (
						await exec(['grep', '--cached', '-l', '-E', '-e', '^<{7}( |$)', '-e', '^>{7}( |$)', '--', ...staged], r.wt).catch(
							() => '' // 일치 없음 = git grep 종료 코드 1
						)
					).trim()
				: '';
			const left = [unmerged, marked].filter(Boolean).join('\n');
			if (left) throw new Error(`충돌 표시가 남아 병합 커밋을 하지 않았다: ${left.split('\n').join(' · ')}`);
			await exec(['commit', '-q', '-F', msgFile], r.wt);
		} else await exec(['commit', '-q', '-F', msgFile, '--', ...files], r.wt);
	} finally {
		fs.rmSync(msgFile, { force: true });
	}
	r.lastStudioCommit = (await exec(['rev-parse', 'HEAD'], r.wt)).trim();
}

/** 이 지시로 생긴 커밋(before..HEAD)을 알리고 브랜치를 푸시한다. main 모드면 관문(확인 통과 · 보호 경로 없음)을 넘을 때만 병합. */
async function publish(repo: string, r: Run, before: string) {
	const after = (await exec(['rev-parse', 'HEAD'], r.wt)).trim();
	if (after === before) {
		emit(r, { t: 'status', v: 'no-change' });
		return;
	}
	const log = (await exec(['log', '--reverse', '--format=%H%x09%s', `${before}..${after}`], r.wt))
		.trim()
		.split('\n');
	const touched = new Set<string>();
	for (const l of log) {
		const [sha, subject] = l.split('\t');
		const changed = (await exec(['show', '--name-only', '--format=', sha], r.wt))
			.trim()
			.split('\n')
			.filter(Boolean);
		changed.forEach((f) => touched.add(f));
		emit(r, {
			t: 'commit',
			sha,
			subject,
			files: changed,
			by: sha === r.lastStudioCommit ? 'studio' : 'model'
		});
	}
	r.head = after;
	saveMeta(r);
	await pushBranch(r);
	// 보호 경로 기록 — 병합 다이얼로그가 경고로 보여 준다(자동 병합은 없다)
	const re = protectedRe(r.target); // [WHY 2026-12-11] 대상 설정 protected-paths.re — 없으면 경고 없음
	const hit = re ? [...touched].filter((f) => re.test(f)) : [];
	if (hit.length) r.protectedHit = [...new Set([...(r.protectedHit ?? []), ...hit])];
	saveMeta(r);
}

export async function pushBranch(r: Run) {
	await exec(['push', '-q', '-u', 'origin', r.branch], r.wt);
	r.pushed = true;
	saveMeta(r);
	emit(r, { t: 'push', ref: r.branch });
}

/** [WHY 2026-12-10] 병합 충돌 → 실행 워크트리에서 origin/main 을 병합해 충돌 표시를 남기고(서버가 한다 — 모델 샌드박스는 fetch 를 못 한다),
 *  Qwen 에게 «양쪽 기능을 모두 살려 풀어라» 를 이어서 지시로 보낸다. 턴이 끝나면 commitPending 이 병합 커밋을 마치고 푸시한다.
 *  main 푸시(= 병행 세션 배포 경로)는 여전히 사람이 «다시 검사 후 병합»으로 한다. */
async function resolveConflictWithQwen(r: Run, _conflicted: string[], origin: string): Promise<string> {
	if (!origin) return '스튜디오 주소를 몰라 맡기지 않았다';
	if (r.status === 'running' || r.draining) return '실행이 아직 일하는 중이라 맡기지 않았다';
	await exec(['merge', '--no-ff', '--no-commit', `origin/${M(r)}`], r.wt).catch(() => {}); // 충돌이면 비영 종료 — 표시가 남은 상태가 목적
	const left = (await exec(['diff', '--name-only', '--diff-filter=U'], r.wt)).trim();
	if (!left) {
		await exec(['merge', '--abort'], r.wt).catch(() => {});
		return '실행 워크트리에서는 충돌이 재현되지 않았다';
	}
	return startConflictTurn(r, left.split('\n'), origin);
}

/** 충돌 표시가 남은 워크트리(MERGE_HEAD 있음)를 같은 세션의 Qwen 턴에 맡긴다 — 병합은 이미 진행 중이어야 한다. */
async function startConflictTurn(r: Run, files: string[], origin: string): Promise<string> {
	if (!origin) return '스튜디오 주소를 몰라 맡기지 않았다';
	// [WHY 2026-12-10] 이 함수는 checkAndMerge 의 병합 잠금(S.merging) 안에서 불린다 — 그대로 startRun 하면 «병합 전 검사·병합이 진행 중»
	//   으로 거부돼 워크트리만 충돌 상태로 남았다(실측 po97). 여기서 잠금을 먼저 푼다(checkAndMerge finally 의 delete 는 중복이라 무해).
	S.merging?.delete(r.id);
	await startRun({
		runId: r.id,
		origin,
		prompt: [
			`[병합 충돌 해결] 서버가 이 워크트리에서 \`git merge --no-commit origin/${M(r)}\` 을 해 두었다. 충돌 파일:`,
			...files.map((f) => `- ${f}`),
			'각 파일의 <<<<<<< ======= >>>>>>> 구간을 «양쪽 기능을 모두 살리는» 쪽으로 풀어라(한쪽을 버리지 말 것 — main 쪽은 다른 세션의 작업이다).',
			'풀고 나면 해당 시험(vitest·svelte-check 등)을 돌려 통과를 확인하라. 커밋은 하지 말 것 — 턴이 끝나면 서버가 병합 커밋을 만든다.',
			'git merge --abort · reset · checkout 으로 병합을 버리지 말 것.'
		].join('\n')
	});
	return 'ok';
}

/** 바뀐 파일 중 울타리 파일 — 주석만 바뀐 것은 따로 뺀다(commentOnly · 사람 검토 없이 지나간다).
 *  [WHY 2026-12-12] 사용자 «주석만 바뀐 울타리 파일 자동 통과는 진행하고» — 판정 규칙은 local-agent-comment-only.ts.
 *  내용 수정(M)이고 실행 권한이 그대로인 파일만 본다 — 추가 · 삭제 · 이름 바꿈 · 권한 바뀜은 늘 사람 검토. 비교는 병합 기준(merge-base) ↔ 브랜치 끝. */
async function fenceHits(repo: string, r: Run, changed: string[]): Promise<{ hits: string[]; commentOnly: string[] }> {
	const all = controlPlaneHits(changed, controlPlaneRe(targetConfigDir(r.target)));
	if (!all.length) return { hits: [], commentOnly: [] };
	const tip = (await exec(['rev-parse', `${r.branch}^{commit}`], repo)).trim();
	const base = (await exec(['merge-base', `origin/${M(r)}`, tip], repo)).trim();
	const raw = (await exec(['diff', '--raw', '--no-renames', '-z', base, tip, '--', ...all], repo)).split('\0');
	const plainEdit = new Set<string>();
	for (let i = 0; i + 1 < raw.length; i += 2) {
		const m = /^:(\d+) (\d+) \S+ \S+ M$/.exec(raw[i]);
		if (m && m[1] === m[2]) plainEdit.add(raw[i + 1]);
	}
	const commentOnly: string[] = [];
	for (const f of all) {
		if (!plainEdit.has(f)) continue;
		const [before, after] = await Promise.all([exec(['show', `${base}:${f}`], repo), exec(['show', `${tip}:${f}`], repo)]);
		if (await commentOnlyChange(f, before, after).catch(() => false)) commentOnly.push(f);
	}
	return { hits: all.filter((f) => !commentOnly.includes(f)), commentOnly };
}

/** origin/main 의 임시 워크트리에서 병합하고 HEAD:main 으로 푸시한다 — 사용자의 main 작업 트리는 그대로 둔다. */
/** «울타리 검토 완료» — 사람이 지금 head 를 검토했다고 찍는다(스튜디오 API 만 · Qwen 은 TCP 가 막혀 못 부른다). */
export function markControlReviewed(id: string) {
	const r = getRun(id);
	if (!r.head) throw new Error('커밋이 없다');
	r.reviewedHead = r.head;
	saveMeta(r);
	emit(r, { t: 'log', v: `🔏 울타리 검토 완료 — ${r.head.slice(0, 9)} (이 커밋에서만 유효 · 커밋이 바뀌면 다시 막힌다)` });
}

export async function mergeToMain(id: string, origin = '') {
	const r = getRun(id);
	const repo = repoRoot(r.target);
	if (!r.head) throw new Error('커밋이 없다 — 병합할 것이 없다');
	if (!r.pushed) await pushBranch(r);
	// [WHY 2026-12-11] 울타리 관문 — Qwen 이 자기 실행기·검사기·중계·정책을 바꾼 커밋은 사람이 그 head 에 검토 완료를 찍어야 병합된다.
	await exec(['fetch', '-q', 'origin', M(r)], repo);
	const changed = (await exec(['diff', '--name-only', `origin/${M(r)}...${r.branch}`], repo)).trim().split('\n').filter(Boolean);
	const { hits, commentOnly } = await fenceHits(repo, r, changed);
	r.controlHit = hits.length ? hits : undefined;
	saveMeta(r);
	if (commentOnly.length) emit(r, { t: 'log', v: `💬 울타리 파일이지만 주석만 바뀌었다 — 검토 없이 지나간다: ${commentOnly.join(' · ')}` });
	const gate = controlGate(hits, r.head, r.reviewedHead);
	if (!gate.ok) throw new Error(gate.reason);
	const subject = (await exec(['log', '-1', '--format=%s', r.branch], repo)).trim();
	for (let attempt = 1; attempt <= 2; attempt++) {
		await exec(['fetch', '-q', 'origin', M(r)], repo);
		const MERGE_DIR = dirsOf(r.target).merge;
		const tmp = path.join(MERGE_DIR, `${id}-${Date.now()}`);
		fs.mkdirSync(MERGE_DIR, { recursive: true });
		await exec(['worktree', 'add', '-q', '--detach', tmp, `origin/${M(r)}`], repo);
		try {
			try {
				await exec(
					['merge', '--no-ff', '-q', r.branch, '-m', `chore(merge): ${r.branch} — ${subject}`],
					tmp
				);
			} catch (e) {
				const conflicted = (await exec(['diff', '--name-only', '--diff-filter=U'], tmp).catch(() => '')).trim().split('\n').filter(Boolean);
				await exec(['merge', '--abort'], tmp).catch(() => {});
				// [WHY 2026-12-10] 사용자 «손으로 병합하라는데 자동으로 하는 방법은 없나» — 충돌이면 Qwen 에게 같은 실행의 이어서 지시로 맡긴다.
				const handed = conflicted.length ? await resolveConflictWithQwen(r, conflicted, origin).catch((x) => `맡기지 못했다: ${(x as Error).message}`) : '';
				throw new Error(
					handed === 'ok'
						? `main 과 충돌 — 파일 ${conflicted.length}개(${conflicted.join(' · ')})를 Qwen 에게 풀라고 맡겼다. 그 턴이 끝나면 «다시 검사 후 병합»을 누른다.`
						: `main 과 충돌해 병합하지 못했다 — 브랜치 ${r.branch} 는 푸시돼 있다. 손으로 병합하라. ${handed} (${(e as Error).message})`
				);
			}
			try {
				await exec(['push', '-q', 'origin', `HEAD:${M(r)}`], tmp);
			} catch (e) {
				if (attempt === 2) throw e;
				emit(r, { t: 'log', v: 'main 이 그사이 움직였다 — 다시 받아 한 번 더 병합한다' });
				continue;
			}
			r.merged = (await exec(['rev-parse', 'HEAD'], tmp)).trim();
			r.unmerged = 0;
			saveMeta(r);
			emit(r, { t: 'merged', sha: r.merged });
			healMergedError(r); // 병합 커밋 단계 오류로 끝났던 턴이면 이제 끝남
			return;
		} finally {
			await exec(['worktree', 'remove', '--force', tmp], repo).catch(() => {});
		}
	}
}

/** 병합 버튼 → 다이얼로그: 병합 전 검사를 워크트리에서 한 번 돌리고(bin/qwen-local-check · 터미널 패널 셸과 같은 울타리),
 *  통과하면 main 병합·푸시. 바로 돌아오고 진행은 사건으로 흐른다(merge_check → check_* → merged | merge_done).
 *  [WHY 2026-12-07] 사용자 「main 자동 병합 대신 버튼 → 다이얼로그에서 검사 한 번 → 성공하면 병합 푸시」. */
/** 병합 전 자동 검사 계획 — origin/main 과 갈라진 곳(merge-base)부터 이 브랜치가 바꾼 파일로 검사를 고른다(`./local-agent-checks`).
 * [WHY 2026-12-09] 사용자 «병합 전 검사 명령 UI 는 삭제하고 시스템이 자동으로» — 명령은 사람도 모델도 아니라 서버가 정한다. */
export async function checkPlan(
	id: string
): Promise<CheckPlan & { base: string; files: ChangedFile[] }> {
	const r = getRun(id);
	const repo = repoRoot(r.target);
	await exec(['fetch', '-q', 'origin', M(r)], repo);
	const base = (await exec(['merge-base', `origin/${M(r)}`, 'HEAD'], r.wt)).trim();
	const out = await exec(['diff', '--no-renames', '--name-status', `${base}...HEAD`], r.wt);
	const files: ChangedFile[] = out
		.split('\n')
		.filter(Boolean)
		.map((l) => {
			const [st, ...rest] = l.split('\t');
			return { path: rest.join('\t'), deleted: st.startsWith('D') };
		});
	return { ...planChecks(targetConfig(r.target).checks, files, { base, pg: !!r.pgurl }), base, files };
}

export function checkAndMerge(id: string, origin = '') {
	void startCheckAndMerge(id, origin);
}

type MergeResult = { ok: boolean; checkFailed?: boolean; v?: string };

/** 검사·병합을 시작하고 끝나기를 기다릴 약속을 돌려준다 — 거부 조건(보관 · 커밋 없음 · 일하는 중 · 이미 병합 중)은 바로 던진다.
 *  [WHY 2026-12-12] 연속 실행의 사이클 병합(autoMergeAfterTurn)이 결과를 기다려야 해서 버튼 쪽과 나눴다. */
function startCheckAndMerge(id: string, origin = ''): Promise<MergeResult> {
	// [WHY 2026-12-10] 보관된 실행은 읽기 전용 — 병합(검사 포함) 거부.
	if (isArchivedRun(id)) throw new Error(ARCHIVED_ERR);
	const r = getRun(id);
	const repo = repoRoot(r.target);
	if (!r.head) throw new Error('커밋이 없다 — 병합할 것이 없다');
	if (r.status === 'running') throw new Error('모델이 아직 일하는 중이다');
	if (S.merging?.has(id)) throw new Error('이미 검사·병합 중이다');
	(S.merging ??= new Set()).add(id);
	emit(r, { t: 'merge_check', cmd: '(자동 검사)' });
	return (async (): Promise<MergeResult> => {
		try {
			// [WHY 2026-12-10] 사용자 «여기서도 이런데»(9maj) — 서버가 충돌 해결용으로 시작해 둔 병합(MERGE_HEAD)이 남아 있으면 «커밋 안 된
			//   변경»으로 멈추지 말고 이어서 처리한다: 아직 풀리지 않은 파일이 있으면 같은 세션 Qwen 에게 맡기고, 다 풀렸으면 병합 커밋을 만든다.
			if (fs.existsSync(path.join((await exec(['rev-parse', '--git-dir'], r.wt)).trim(), 'MERGE_HEAD'))) {
				const unresolved = (await exec(['diff', '--name-only', '--diff-filter=U'], r.wt)).trim().split('\n').filter(Boolean);
				if (unresolved.length) {
					S.merging?.delete(id);
					const handed = await startConflictTurn(r, unresolved, origin).catch((x) => `맡기지 못했다: ${(x as Error).message}`);
					throw new Error(
						handed === 'ok'
							? `main 과의 병합이 진행 중이고 충돌 파일 ${unresolved.length}개(${unresolved.join(' · ')})가 남아 Qwen 에게 풀라고 맡겼다. 그 턴이 끝나면 «다시 검사 후 병합».`
							: `main 과의 병합이 진행 중인데 충돌이 남았다 — ${handed}`
					);
				}
				await exec(['commit', '-q', '-m', `chore(merge): origin/${M(r)} → ${r.branch} — 충돌 해결`], r.wt); // 기본 «Merge …» 는 커밋 훅이 거부
				r.head = (await exec(['rev-parse', 'HEAD'], r.wt)).trim();
				r.pushed = false;
				saveMeta(r);
				emit(r, { t: 'log', v: `병합 진행 중이던 충돌이 다 풀려 있어 병합 커밋을 만들었다 — ${r.head.slice(0, 9)}` });
			}
			// 터미널에서 고친 채 커밋 안 한 변경이 있으면, 검사는 그 상태를 보지만 병합엔 안 들어간다 — 어긋나므로 멈춘다
			const dirty = (await exec(['status', '--porcelain'], r.wt)).trim();
			if (dirty)
				throw new Error(
					`워크트리에 커밋 안 된 변경이 있다(터미널에서 고쳤나?) — 커밋하거나 되돌린 뒤 다시:\n${dirty.split('\n').slice(0, 8).join('\n')}`
				);
			// [WHY 2026-12-12] 사용자 «니가 진행해»(rz08) — 검사는 실행 브랜치 끝에서 돈다. main 이 그사이 앞서 갔으면(시험 고침 등) 브랜치엔 옛 코드가
			//   남아 «다시 검사 후 병합»을 아무리 눌러도 같은 실패가 났다. 병합될 모양(브랜치 + 지금 main)을 검사하도록 먼저 main 을 브랜치에 합친다.
			//   충돌이면 위 MERGE_HEAD 길과 같이 Qwen 에게 맡긴다. head 가 바뀌므로 «울타리 검토 완료»는 다시 받아야 한다(관문은 그대로).
			const st = await branchState(repo, r);
			if (st?.behind) {
				const sync = await syncRunWithMain(r, st, '검사 전 서버 병합');
				if (sync.conflicts?.length) {
					S.merging?.delete(id);
					const handed = await startConflictTurn(r, sync.conflicts, origin).catch((x) => `맡기지 못했다: ${(x as Error).message}`);
					throw new Error(
						handed === 'ok'
							? `main 과 충돌 — 파일 ${sync.conflicts.length}개(${sync.conflicts.join(' · ')})를 Qwen 에게 풀라고 맡겼다. 그 턴이 끝나면 «다시 검사 후 병합».`
							: `main 을 실행 브랜치에 합치다 충돌이 났다 — ${handed}`
					);
				}
			}
			const plan = await checkPlan(id);
			const cmd = plan.cmd;
			emit(r, {
				t: 'merge_plan',
				steps: plan.steps.map(({ label, files }) => ({ label, files })),
				unchecked: plan.unchecked
			});
			const chk = await runCheck(repo, r, cmd);
			r.verdict = chk.ok ? 'pass' : 'fail';
			r.check = cmd; // 기록(마지막으로 돌린 자동 검사)
			saveMeta(r);
			if (!chk.ok) {
				const v = '병합 전 검사가 실패해 병합하지 않았다 — 브랜치는 푸시돼 있다';
				emit(r, { t: 'merge_done', ok: false, v });
				return { ok: false, checkFailed: true, v };
			}
			await mergeToMain(id, origin);
			emit(r, { t: 'merge_done', ok: true, sha: r.merged });
			return { ok: true };
		} catch (e) {
			emit(r, { t: 'merge_done', ok: false, v: (e as Error).message });
			return { ok: false, v: (e as Error).message };
		} finally {
			S.merging?.delete(id);
		}
	})();
}

/** [WHY 2026-12-12] 연속 실행의 사이클 병합 — 지휘 세션 요청 · 사용자 승인(«가능하면 그렇게 진행해»).
 *  대상 설정 auto_merge.on 일 때만, 연속 실행 턴이 done 으로 끝나면 «main 에 병합» 버튼과 같은 검사·병합을 서버가 돈다.
 *  - 울타리(control_plane_re) · auto_merge.hold_re(운영·배포·데이터·공용 코어…)를 건드린 변경 = 자동 병합 안 함(사람 검토 · 버튼).
 *  - 충돌 = 기존 길(resolveConflictWithQwen)로 같은 세션 Qwen 에게 풀라고 맡긴다 → 그 턴이 끝나면 여기서 다시 검사·병합.
 *  - 병합되면 실행 워크트리를 origin/main 으로 빨리감기 — 다음 사이클이 새 main 위에서 돈다(옛 HEAD 에서 끝난 일을 또 하지 않게).
 *  돌려주는 것 = 다음 사이클 지시 앞에 붙일 안내(검사 실패 때만 · 없으면 ''). */
async function autoMergeAfterTurn(repo: string, r: Run, origin: string): Promise<string> {
	const am = targetConfig(r.target).auto_merge;
	if (!am?.on || !r.auto || r.status !== 'done' || !r.head || !origin) return '';
	await exec(['fetch', '-q', 'origin', M(r)], repo).catch(() => {});
	const own = Number((await exec(['rev-list', '--count', `origin/${M(r)}..${r.branch}`], repo)).trim()) || 0;
	if (!own) return '';
	const changed = (await exec(['diff', '--name-only', `origin/${M(r)}...${r.branch}`], repo)).trim().split('\n').filter(Boolean);
	const hold = am.hold_re ? new RegExp(am.hold_re) : null;
	const held = [...new Set([...(await fenceHits(repo, r, changed)).hits, ...(hold ? changed.filter((f) => hold.test(f)) : [])])];
	if (held.length) {
		emit(r, {
			t: 'log',
			v: `🛑 자동 병합 안 함 — 사람 검토 경로 ${held.length}개(${held.slice(0, 5).join(' · ')}${held.length > 5 ? ' …' : ''}) · «main 에 병합» 버튼으로`
		});
		return '';
	}
	emit(r, { t: 'log', v: `🔀 자동 병합 — 커밋 ${own}개 · 병합 전 검사 → main 병합·푸시(대상 설정 auto_merge)` });
	let res: MergeResult;
	try {
		res = await startCheckAndMerge(r.id, origin);
	} catch (e) {
		emit(r, { t: 'log', v: `자동 병합을 시작하지 못했다 — ${(e as Error).message}` });
		return '';
	}
	if (res.ok) {
		await ffToMain(repo, r);
		return '';
	}
	if (res.checkFailed)
		return '[자동 병합 실패] 직전 사이클의 변경이 병합 전 검사에서 실패해 main 에 들어가지 못했다(화면 «검사 출력»). 먼저 그 실패를 고쳐 커밋하고, 그다음 사이클을 이어 가라.\n\n';
	return '';
}

/** [WHY 2026-12-12] 사이클 사이에 서버가 origin/main 을 실행 브랜치에 병합한다 — 모델의 `git merge` 는 검사 훅의 사람 승인으로 가 멈춘다
 *  (9w34 실측 600초). 깨끗하지 않거나 이미 병합 중이면 손대지 않는다. 충돌이면 표시를 남기고 그 파일들을 돌려준다(다음 턴 Qwen 이 풀고,
 *  턴 끝 commitPending 이 병합 커밋을 마친다 — resolveConflictWithQwen 과 같은 길). */
async function syncRunWithMain(r: Run, st: { behind: number }, why = '사이클 사이 서버 병합'): Promise<{ merged?: boolean; conflicts?: string[] }> {
	if (!st.behind) return {};
	try {
		const gitDir = (await exec(['rev-parse', '--git-dir'], r.wt)).trim();
		if (fs.existsSync(path.join(gitDir, 'MERGE_HEAD')) || (await exec(['status', '--porcelain'], r.wt)).trim()) return {};
		try {
			await exec(['merge', '--no-ff', '-q', '-m', `chore(merge): origin/${M(r)} → ${r.branch} — ${why}`, `origin/${M(r)}`], r.wt);
		} catch {
			const conflicts = (await exec(['diff', '--name-only', '--diff-filter=U'], r.wt)).trim().split('\n').filter(Boolean);
			if (!conflicts.length) {
				await exec(['merge', '--abort'], r.wt).catch(() => {});
				return {};
			}
			emit(r, { t: 'log', v: `⚠ main 병합 충돌 ${conflicts.length}개 — 다음 사이클 Qwen 에게 풀라고 맡긴다(${conflicts.slice(0, 5).join(' · ')})` });
			return { conflicts };
		}
		r.head = (await exec(['rev-parse', 'HEAD'], r.wt)).trim();
		r.pushed = false;
		saveMeta(r);
		emit(r, { t: 'log', v: `⤵ main(${st.behind}커밋)을 실행 브랜치에 병합했다 — ${r.head.slice(0, 9)}` });
		return { merged: true };
	} catch (e) {
		emit(r, { t: 'log', v: `main 병합 못 함 — ${(e as Error).message.split('\n')[0]}` });
		return {};
	}
}

/** 병합된 실행 워크트리를 origin/main 으로 빨리감기(병합 커밋은 이 브랜치를 부모로 가진다). 깨끗하지 않거나 갈라졌으면 그대로 둔다. */
async function ffToMain(repo: string, r: Run) {
	try {
		await exec(['fetch', '-q', 'origin', M(r)], repo).catch(() => {});
		await exec(['merge', '--ff-only', '-q', `origin/${M(r)}`], r.wt);
		r.head = (await exec(['rev-parse', 'HEAD'], r.wt)).trim();
		r.unmerged = 0;
		saveMeta(r);
		emit(r, { t: 'log', v: `⏩ 실행 브랜치를 main(${r.head.slice(0, 9)})으로 빨리감기 — 다음 사이클은 새 main 위에서` });
	} catch (e) {
		emit(r, { t: 'log', v: `main 으로 빨리감기 못 함 — ${(e as Error).message.split('\n')[0]}` });
	}
}

export function stopRun(id: string) {
	const r = getRun(id);
	killTurn(r);
	// [WHY 2026-12-10] 연속 실행 — 중지는 같은 사슬의 연속 실행도 끈다(끝난 뒤 다음 사이클로 이어가지 않는다)
	stopAutoChain(r);
	// [WHY 2026-12-10] 사용자 «stop/discard 하면 대기열을 비운다» — 시작 대기 중인 지시(맨 앞 소진 포함)를 취소한다
	r.draining = false;
	const { queue, had } = clearQueue(r.queue);
	if (had) {
		r.queue = queue;
		saveMeta(r);
		emit(r, { t: 'queue_cleared' });
	}
}

/** [WHY 2026-12-10] «연속 실행 멈춤» 버튼 — 지금 턴은 죽이지 않고(끝까지 돌고 «다음 사이클»만 막는다) 같은 사슬 전체의
 *  연속 실행을 끈다 + auto_stopped 사건. stopRun 과 달리 워크트리·대기열은 건드리지 않는다. */
/** [WHY 2026-12-12] 도는 사슬의 최대 사이클 바꾸기(«무한으로» 버튼 · max 0 = 무한) — 이미 지난 사이클보다 작게는 못 줄인다. */
export function setAutoMax(id: string, max: number) {
	const r = getRun(id);
	if (!r.auto) throw new Error('연속 실행이 아니다');
	if (!Number.isInteger(max) || max < 0 || max > 50) throw new Error('max 는 0(무한) 또는 1~50 정수');
	if (max !== 0 && max < r.auto.cycle) throw new Error(`이미 사이클 ${r.auto.cycle} 이다 — 그보다 작게 못 줄인다`);
	r.auto.max = max;
	r.auto.idle = 0;
	saveMeta(r);
	emit(r, { t: 'log', v: `🔁 연속 실행 최대 사이클 → ${max === 0 ? '∞(무한 · 커밋 없는 턴 연속 3번이면 스스로 멈춤)' : max}` });
}

export function stopAuto(id: string) {
	const r = getRun(id);
	if (!r.auto) throw new Error('연속 실행이 아니다');
	stopAutoChain(r);
	emit(r, { t: 'auto_stopped' });
}

/** [WHY 2026-12-12] 이 실행 브랜치와 origin/main 의 사이 — own = main 에 없는 브랜치 커밋 수 · behind = 브랜치에 없는 main 커밋 수 ·
 *  titles = 그 main 커밋 제목(병합 커밋 빼고 · 12개까지). 실패하면 null(판단 보류 — 막지 않는다). */
async function branchState(repo: string, r: Run): Promise<{ own: number; behind: number; titles: string[] } | null> {
	try {
		await exec(['fetch', '-q', 'origin', M(r)], repo).catch(() => {});
		const om = `origin/${M(r)}`;
		const n = async (range: string) => Number((await exec(['rev-list', '--count', range], repo)).trim()) || 0;
		const own = await n(`${om}..${r.branch}`);
		const behind = await n(`${r.branch}..${om}`);
		const titles = behind
			? (await exec(['log', '--no-merges', '--format=%s', '-n', '12', `${r.branch}..${om}`], repo)).split('\n').filter(Boolean)
			: [];
		return { own, behind, titles };
	} catch {
		return null;
	}
}

/** [WHY 2026-12-12] 같은 계보로 일하는 다른 사슬(lineageBusy) — 이 실행 말고. */
function lineageBusyOf(r: Run, prompt?: string): string | undefined {
	loadRuns();
	const key = lineageKey(prompt ?? r.auto?.prompt ?? '');
	return lineageBusy([...S.runs.values()].filter((x) => x.target === r.target), { id: r.id, chainId: r.auto?.chainId }, key); // 계보는 대상 안에서만
}

/** [WHY 2026-12-10] «연속 실행 재개» — 멈춘 사슬을 «이 실행»에서 다시 켠다(새 실행을 만들지 않는다 · 사용자 «오토모드는 안 쪼갰으면»).
 *  턴이 도는 중이면 거부한다: 그 턴의 종료 처리(클로저)가 다음 사이클을 넣으므로, 여기서 또 넣으면 두 번 이어진다.
 *  쉬는 중이면 다음 사이클 지시를 대기열에 넣고 바로 이어서 시작한다(--resume = 같은 Claude Code 세션).
 *  ⚠ 쓰임새 하나: dev 서버를 띄운 뒤 코드가 바뀌면, 이미 돌던 턴의 종료 처리는 «옛 모듈»의 것이라 옛 동작(사이클마다 새 실행)을
 *  물려준다 — 멈춤 → 턴 끝 → 재개 로 새 모듈의 종료 처리로 옮겨 탄다. */
export async function resumeAuto(id: string, origin: string, prefs: Omit<QueuedItem, 'prompt' | 'ts' | 'images'> = {}) {
	const r = getRun(id);
	const a = r.auto;
	if (!a) throw new Error('연속 실행이 아니다');
	if (r.status === 'running' || r.draining) throw new Error('턴이 도는 중이다 — 끝난 뒤 재개하라(지금 턴이 끝나면 «연속 실행 멈춤»을 먼저)');
	if (r.status === 'discarded') throw new Error('버린 실행이다');
	if (!autoHasNext(a)) throw new Error(`사이클을 다 썼다(${a.cycle}/${a.max})`);
	// [WHY 2026-12-12] 연속 실행 실측 — 병합 끝난 fo6l 을 재개해 옛 HEAD 에서 이미 기각·병합된 사이클을 또 돌렸다(gpu2 64GB 잡).
	const dup = lineageBusyOf(r);
	if (dup) throw new Error(`같은 계보의 연속 실행이 이미 일하는 중이다(${dup}) — 그쪽을 멈춘 뒤 재개하라`);
	let st = await branchState(repoRoot(r.target), r);
	if (st && r.merged && st.own === 0) {
		// 자동 병합 대상은 사이클마다 병합되므로 거부하지 않고 새 main 으로 빨리감아 이어 간다
		if (!targetConfig(r.target).auto_merge?.on)
			throw new Error('main 에 병합된 실행이다(그 뒤 새 커밋 없음) — 이어 갈 일은 새 작업으로 시작하라');
		await ffToMain(repoRoot(r.target), r);
		st = await branchState(repoRoot(r.target), r);
	}
	a.on = true;
	delete a.stoppedReason;
	a.idle = 0;
	a.cycle += 1;
	r.queue = [
		...(r.queue ?? []),
		{ ...prefs, prompt: (st ? staleNote(st, await syncRunWithMain(r, st)) : '') + autoContinuePrompt(a.prompt, a.cycle, a.max), ts: Date.now() } // 헤더 설정(모델·생각·압축·호스트…)은 화면이 보낸 값
	];
	saveMeta(r);
	emit(r, { t: 'auto_cycle', cycle: a.cycle, max: a.max });
	void drainQueue(repoRoot(r.target), r, origin);
}

/** 대기열에서 지시 하나 취소(화면 «취소» 버튼 → action 'unqueue' + 번호). n = 대기 번호(자리, 1부터). */
export function unqueueRun(id: string, n: number) {
	const r = getRun(id);
	const { queue, removed } = unqueueQueue(r.queue ?? [], n);
	if (!removed) throw new Error(`대기열에 ${n}번 지시가 없다`);
	r.queue = queue;
	saveMeta(r);
	emit(r, { t: 'unqueued', n });
}

/** 실행을 버린다: 워크트리 삭제 + 로컬 브랜치 삭제(이 서버가 만든 local/ 브랜치만). 원격에 푸시한 브랜치는 남긴다. */
export async function discardRun(id: string) {
	// [WHY 2026-12-10] 보관된 실행은 읽기 전용 — 버리기(다시 지우기) 거부. 기록은 archive 에 남는다.
	if (isArchivedRun(id)) throw new Error(ARCHIVED_ERR);
	const r = getRun(id);
	const repo = repoRoot(r.target);
	if (!r.branch.startsWith('local/')) throw new Error('local/ 브랜치가 아니다');
	killTurn(r);
	// [WHY 2026-12-10] 워크트리를 지우므로 돌고 있는 백그라운드 작업도 중지한다(그룹 kill) + 이 실행 전용 소켓을 닫는다
	stopRunBgJobs(r);
	// [WHY 2026-12-10] stopRun 과 동일 — 대기열을 비우고 맨 앞 소진(draining)도 멈춘다
	r.draining = false;
	const { queue, had } = clearQueue(r.queue);
	if (had) {
		r.queue = queue;
		saveMeta(r);
		emit(r, { t: 'queue_cleared' });
	}
	if (fs.existsSync(r.wt)) await exec(['worktree', 'remove', '--force', r.wt], repo);
	// [WHY 2026-12-10] 새 실행 — 워크트리 제거 뒤 실행 폴더(root)째 삭제(tmp 같이 감; 대화 기록·bg 로그는 runs/ 에 남으므로 안전)
	if (r.root) fs.rmSync(r.root, { recursive: true, force: true });
	await exec(['branch', '-D', r.branch], repo).catch(() => {});
	const drop = r.pgdb ? runDbCmd(r.target, 'drop', r.pgdb, r.wt) : null;
	if (drop) await run(drop.cmd, drop.args, repo, drop.env).catch(() => {});
	setStatus(r, 'discarded');
}

/** 정리 대상 하나 — why = 남기는 사유(정리 가능이면 없음). */
export type CleanItem = {
	id: string;
	title: string;
	created: string;
	status: string;
	merged: boolean;
	why?: string;
};

/** 이 실행을 정리해도 잃는 것이 없나 — 없으면 null, 있으면 남기는 사유.
 *  [WHY 2026-12-09] 사용자 «워크트리 정리나 세션 정리 버튼». 기준 = «main 에 없는 것이 하나도 없다»: 버린 실행이거나,
 *  워크트리에 커밋 안 된 변경이 없고 브랜치가 origin/main 의 조상(병합됐거나 커밋이 아예 없음)이다. 날짜·상태 이름으로 고르지 않는다 —
 *  «끝남» 이어도 병합 전 커밋이 있으면 지우는 순간 그 일이 사라진다. 호출 전에 origin/main 을 받아 둔다. */
async function keepReason(repo: string, r: Run): Promise<string | null> {
	if (r.status === 'running') return '일하는 중';
	if (S.merging?.has(r.id)) return '병합 검사 중';
	if (r.status === 'discarded') return null;
	// [WHY 2026-12-10] 워크트리를 지우면 돌던 백그라운드 작업이 날아간다 — 중지하고 정리하거나 먼저 끝내라
	if ((r.bgJobs ?? []).some((j) => j.status === 'running')) return '백그라운드 작업이 도는 중';
	if (fs.existsSync(r.wt)) {
		const dirty = (await exec(['status', '--porcelain'], r.wt)).trim();
		if (dirty) return `커밋 안 된 변경 ${dirty.split('\n').length}개`;
	}
	const has = await exec(['rev-parse', '--verify', '-q', r.branch], repo).then(
		() => true,
		() => false
	);
	if (has) {
		const inMain = await exec(['merge-base', '--is-ancestor', r.branch, `origin/${M(r)}`], repo).then(
			() => true,
			() => false
		);
		if (!inMain) return 'main 에 없는 커밋이 있다(병합 전)';
	}
	return null;
}

/** 한 대상(t)의 정리 계획. */
export async function cleanupPlan(t: string): Promise<CleanItem[]> {
	const repo = repoRoot(t);
	loadRuns();
	await exec(['fetch', '-q', 'origin', M({ target: t })], repo);
	const out: CleanItem[] = [];
	for (const r of S.runs.values()) {
		if (r.target !== t) continue;
		const why = await keepReason(repo, r);
		out.push({
			id: r.id,
			title: r.title,
			created: r.created,
			status: r.status,
			merged: !!r.merged,
			...(why ? { why } : {})
		});
	}
	return out.sort((a, b) => b.created.localeCompare(a.created));
}

/** 고른 실행을 정리한다: 워크트리 · 로컬 브랜치 · 원격 브랜치(푸시했으면) · 시험 DB 삭제, 목록에서 내린다.
 *  기록(runs/<id>.json · .ndjson)은 지우지 않고 runs/archive/ 로 옮긴다. 지우기 직전에 keepReason 을 다시 본다(그사이 바뀌었을 수 있다).
 *  beforeRemove = 지우기로 정한 실행마다 워크트리를 지우기 직전에 부른다(라우트가 그 안 터미널 셸을 닫는다 — 남기는 실행의 셸은 그대로). */
export async function cleanupRuns(
	t: string,
	ids: string[],
	beforeRemove: (id: string) => void = () => {}
): Promise<{ done: string[]; kept: { id: string; why: string }[] }> {
	const repo = repoRoot(t);
	loadRuns();
	await exec(['fetch', '-q', 'origin', M({ target: t })], repo);
	const { runs: RUN_DIR, archive: ARCHIVE_DIR, merge: MERGE_DIR } = dirsOf(t);
	const done: string[] = [];
	const kept: { id: string; why: string }[] = [];
	for (const id of ids) {
		const r = S.runs.get(id);
		if (!r) continue;
		if (r.target !== t) {
			kept.push({ id, why: `다른 대상(${r.target})의 실행이다` }); // 저장소·데이터 폴더가 다르다 — 그 대상을 고르고 정리한다
			continue;
		}
		if (!r.branch.startsWith('local/')) {
			kept.push({ id, why: 'local/ 브랜치가 아니다' });
			continue;
		}
		const why = await keepReason(repo, r);
		if (why) {
			kept.push({ id, why });
			continue;
		}
		// [WHY 2026-12-10] 시험 DB 를 **맨 먼저** 지우고, 못 지우면 이 실행을 통째로 남긴다(사유를 화면에). 예전엔 맨 끝에서
		//   실패를 삼켰다 — docker 가 멈추면 그 한 줄이 «정리 중…» 을 붙잡았고(실측 9분+), 끝내 실패해도 기록이 archive 로
		//   가 버려 DB 이름을 잃었다(고아 DB). 남겨 두면 docker 를 되살린 뒤 같은 버튼으로 다시 정리된다. db-local 은 docker 가
		//   15초 안에 안 답하면 스스로 실패하고, 여기 60초 상한은 그 위의 안전판이다.
		const drop = r.pgdb ? runDbCmd(r.target, 'drop', r.pgdb, r.wt) : null;
		if (drop) {
			const dropped = await run(
				drop.cmd,
				drop.args,
				repo,
				drop.env,
				60_000
			).then(
				() => null,
				(e: Error) => e.message
			);
			if (dropped) {
				kept.push({ id, why: `시험 DB(${r.pgdb}) 삭제 실패 — ${dropped.slice(0, 200)}` });
				continue;
			}
		}
		try {
			beforeRemove(id);
			closeBgListener(id); // [WHY 2026-12-10] 실행 전용 소켓은 정리될 때 닫는다(작업은 keepReason 이 돌는 중이면 정리를 막는다)
			if (fs.existsSync(r.wt)) await exec(['worktree', 'remove', '--force', r.wt], repo);
			if (r.root) fs.rmSync(r.root, { recursive: true, force: true }); // [WHY 2026-12-10] 새 실행 — 실행 폴더(root)째 삭제(기록은 archive 로 옮겨진다)
			await exec(['branch', '-D', r.branch], repo).catch(() => {}); // 버린 실행은 이미 없다
			// 원격 브랜치는 main 에 다 들어간 것만 지운다 — 버린 실행의 푸시분은 main 에 없는 커밋이라 남긴다(버리기와 같은 규칙).
			if (r.pushed && r.status !== 'discarded')
				await exec(['push', '-q', 'origin', '--delete', r.branch], repo).catch(() => {}); // 이미 지워졌으면 그대로
			fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
			for (const f of logFiles(id)) // 메타 · 산 조각 · 봉인 조각 폴더(./agent-log)
				if (fs.existsSync(path.join(RUN_DIR, f)))
					fs.renameSync(path.join(RUN_DIR, f), path.join(ARCHIVE_DIR, f));
			S.runs.delete(id);
			done.push(id);
		} catch (e) {
			kept.push({ id, why: `정리 실패: ${(e as Error).message.slice(0, 200)}` });
		}
	}
	// 병합용 임시 워크트리 찌꺼기(서버가 병합 중 죽은 경우) — 병합이 하나도 안 돌 때만
	if (!S.merging?.size && fs.existsSync(MERGE_DIR))
		for (const d of fs.readdirSync(MERGE_DIR))
			await exec(['worktree', 'remove', '--force', path.join(MERGE_DIR, d)], repo).catch(() =>
				fs.rmSync(path.join(MERGE_DIR, d), { recursive: true, force: true })
			);
	await exec(['worktree', 'prune'], repo).catch(() => {});
	return { done, kept };
}

export async function runDiff(
	id: string
): Promise<{ stat: string; diff: string; pending: string }> {
	const r = getRun(id);
	const repo = repoRoot(r.target);
	if (!fs.existsSync(r.wt)) return { stat: '', diff: '', pending: '(워크트리 없음)' };
	const base = (await exec(['merge-base', `origin/${M(r)}`, r.branch], repo)).trim();
	const stat = await exec(['diff', '--stat', base, r.branch], repo);
	let diff = await exec(['diff', base, r.branch], repo);
	if (diff.length > 300_000) diff = diff.slice(0, 300_000) + '\n… (잘림)';
	const pending = await exec(['status', '--short'], r.wt);
	return { stat, diff, pending };
}

// ── 배포(제안 = 모델 · 실행 = 사람의 버튼) ─────────────────────────────
async function proposeDeploy(r: Run, finalText: string) {
	const found = deployLines(finalText);
	if (!found.length) return;
	const dc = targetConfig(r.target).deploy;
	if (!dc) {
		emit(r, { t: 'hold', v: '배포 제안을 받지 않았다 — 이 대상 설정에는 배포 목록(deploy)이 없다' });
		return;
	}
	if (found.length > MAX_PROPOSALS)
		emit(r, { t: 'hold', v: `배포 제안이 ${found.length}줄이다 — 앞의 ${MAX_PROPOSALS}줄만 받는다` });
	const repo = repoRoot(r.target);
	// 올릴 판(pin)은 제안 때 한 번 읽는다 — 누를 때 다시 읽으면 그 사이 main 에 들어온 남의 커밋이 실린다.
	await exec(['fetch', '-q', 'origin', M(r)], repo).catch(() => {});
	const pin = (await exec(['rev-parse', `origin/${M(r)}`], repo).catch(() => '')).trim() || undefined;
	const own = Number((await exec(['rev-list', '--count', `origin/${M(r)}..${r.branch}`], repo).catch(() => '0')).trim()) || 0;
	const to = pickRef({ own, merged: r.merged, pin });
	let prev: string | undefined;
	// [WHY 2026-12-14] 실자금 줄의 «시험 대상 먼저» 근거 = 이 답의 앞 줄 + 이 실행에서 이미 성공한 배포(local-agent-deploy.ts stagingGap).
	const earlier: { script: string; args: string[] }[] = (r.deploys ?? []).filter((x) => x.state === 'ok');
	for (const line of found.slice(0, MAX_PROPOSALS)) {
		const parsed = parseDeploy(line, dc);
		const p = typeof parsed === 'string' ? parsed : (stagingGap(parsed, dc, earlier) ?? parsed);
		if (typeof p === 'string') {
			// 한 줄이 틀리면 그 뒤 줄도 받지 않는다 — 순서가 있는 제안에서 가운데가 빠진 채 뒤가 열리면 안 된다.
			emit(r, { t: 'hold', v: `배포 제안을 받지 않았다 — ${p}` });
			break;
		}
		earlier.push(p);
		const d: Deploy = { id: Math.random().toString(36).slice(2, 10), ...p, state: 'proposed', pin, after: prev };
		if ('ref' in to) d.ships = await shipsOf(r.target, repo, dc, d, to.ref);
		(r.deploys ??= []).push(d);
		saveMeta(r);
		emit(r, { t: 'deploy_proposal', ...d });
		prev = d.id;
	}
}

/** «지금 도는 판 → 올릴 판» 사이에 무엇이 실리나 — 대상 설정의 running_ref 명령이 도는 판을 말해 줄 때만. 실패 = 그 줄 없음. */
async function shipsOf(t: string, repo: string, dc: NonNullable<ReturnType<typeof targetConfig>['deploy']>, d: Deploy, to: string): Promise<Deploy['ships']> {
	if (!dc.running_ref) return undefined;
	try {
		const out = await new Promise<string>((res, rej) => {
			const c = spawn(path.join(repo, dc.running_ref!), [d.script, ...d.args.filter((a) => a !== '--dry-run')], { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] });
			let buf = '';
			const timer = setTimeout(() => (c.kill('SIGKILL'), rej(new Error('timeout'))), 20_000);
			c.stdout!.on('data', (x) => (buf += x));
			c.on('error', (e) => (clearTimeout(timer), rej(e)));
			c.on('close', (code) => (clearTimeout(timer), code === 0 ? res(buf) : rej(new Error(`exit ${code}`))));
		});
		const from = out.trim().split(/\s+/)[0] ?? '';
		if (!/^[0-9a-f]{7,40}$/.test(from)) return undefined;
		const range = `${from}..${to}`;
		const commits = Number((await exec(['rev-list', '--count', range], repo)).trim());
		const re = protectedRe(t);
		let guarded = 0;
		if (re && commits > 0) {
			// 커밋마다 바뀐 파일을 보고, 보호 경로를 하나라도 건드린 커밋을 센다.
			const log = await exec(['log', '--format=%x00', '--name-only', range], repo);
			for (const chunk of log.split('\0')) if (chunk.split('\n').some((f) => f && re.test(f))) guarded++;
		}
		return { from, to, commits, guarded };
	} catch {
		return undefined;
	}
}

/** 사람이 누른 배포 — 샌드박스 밖에서 bin/deploy-* 를 DEPLOY_REF=<올릴 판> 으로 돌리고 출력을 흘려보낸다. */
export async function runDeploy(id: string, deployId: string) {
	const r = getRun(id);
	const repo = repoRoot(r.target);
	const d = r.deploys?.find((x) => x.id === deployId);
	if (!d) throw new Error('없는 배포 제안이다');
	if (d.state === 'running' || d.state === 'ok')
		throw new Error(`이미 ${d.state === 'ok' ? '배포했다' : '배포 중이다'}`);
	if (d.state === 'rejected') throw new Error('거부한 배포 제안이다 — 다시 하려면 배포를 다시 제안받아라');
	if (r.verdict === 'fail') throw new Error('병합 전 검사가 실패한 실행은 배포하지 않는다');
	if (S.deploying) throw new Error(`다른 배포가 진행 중이다(${S.deploying}) — 끝난 뒤에`);
	const dc = targetConfig(r.target).deploy;
	if (!dc) throw new Error('이 대상 설정에는 배포 목록(deploy)이 없다');
	const p = parseDeploy([`${dc.dir}/${d.script}`, ...d.args].join(' '), dc); // 저장된 값도 다시 검증(기록 파일은 손댈 수 있다)
	if (typeof p === 'string') throw new Error(p);
	// 순서가 있는 제안 — 앞 배포가 성공해야 한다(기록 파일의 after 를 그대로 따른다 · 없는 id 면 순서 없음으로 본다).
	const before = d.after ? r.deploys?.find((x) => x.id === d.after) : undefined;
	if (before && before.state !== 'ok')
		throw new Error(`앞 배포(${dc.dir}/${before.script} ${before.args.join(' ')})가 끝난 뒤에 — 지금 ${before.state}`);
	S.deploying = `${r.id}/${d.id}`; // 아래 await 동안 두 번 눌러도 하나만(잠금을 먼저 잡는다)
	// [WHY 2026-12-12] 올릴 판 = 규칙 한 벌(local-agent-deploy.ts pickRef) — own 은 누르는 순간 다시 잰다(제안 뒤에 커밋이 생겼을 수 있다).
	let ref: string;
	try {
		await exec(['fetch', '-q', 'origin', M(r)], repo).catch(() => {});
		const own = Number((await exec(['rev-list', '--count', `origin/${M(r)}..${r.branch}`], repo).catch(() => '0')).trim()) || 0;
		const picked = pickRef({ own, merged: r.merged, pin: d.pin });
		if ('blocked' in picked) throw new Error(picked.blocked);
		ref = picked.ref;
		// pin 은 기록 파일에서 온다 — origin/main 의 조상인지 다시 본다(main 에 없는 sha 를 올리지 않는다).
		await exec(['merge-base', '--is-ancestor', ref, `origin/${M(r)}`], repo).catch(() => {
			throw new Error(`올릴 판 ${ref.slice(0, 9)} 이 origin/${M(r)} 에 없다 — 배포를 다시 제안받아라`);
		});
	} catch (e) {
		S.deploying = undefined;
		throw e;
	}
	d.state = 'running';
	d.ref = ref;
	saveMeta(r);
	emit(r, {
		t: 'deploy_start',
		id: d.id,
		cmd: `DEPLOY_REF=${ref} ${dc.dir}/${d.script} ${d.args.join(' ')}`.trim()
	});
	// [WHY 2026-12-12] 사용자 «고쳐» — 배포를 데몬의 자식으로 띄우면 데몬이 다시 뜰 때(판 올리기 · 한 시간에 여섯 번 실측) 배포 스크립트가
	//   같이 죽고 카드는 «배포 중»에 멈췄다(📐 시험 배포 두 번: 한 번은 데몬 판정 대기 중, 한 번은 predeploy-check 중).
	//   이제 모델 턴과 같은 길(local-agent-turn.ts spawnDetached) — 새 세션 · 출력은 파일 · 끝은 exit 파일. 데몬이 다시 뜨면 이어 읽는다.
	const files = deployFiles(r, d.id);
	let sh: number;
	try {
		sh = spawnDetached(path.join(repo, dc.dir, d.script), d.args, {
			cwd: repo,
			env: { ...process.env, DEPLOY_REF: ref },
			files
		});
	} catch (e) {
		S.deploying = undefined;
		d.state = 'fail';
		saveMeta(r);
		emit(r, { t: 'deploy_done', id: d.id, ok: false, code: null });
		throw e;
	}
	Object.assign(d, { sh, out: 0, err: 0, lines: 0 });
	saveMeta(r);
	followDeploy(r, d);
}

/** [WHY 2026-12-14] 사용자 «배포할때 거부 기능이 없네?» — 사람이 누른 «거부». 규칙(무엇을 · 뒤에 매달린 카드까지)은 rejectChain 한 곳. */
export function rejectDeploy(id: string, deployId: string) {
	const r = getRun(id);
	const ids = rejectChain(r.deploys ?? [], deployId);
	if (typeof ids === 'string') throw new Error(ids);
	for (const d of r.deploys ?? []) if (ids.includes(d.id)) d.state = 'rejected';
	saveMeta(r);
	emit(r, { t: 'deploy_reject', ids });
}

/** 배포 출력 파일 자리 — runs/<실행>.deploy-<제안>.turn/(모델 쓰기 범위 밖 · 턴 파일과 같은 규약). */
const deployFiles = (r: Run, deployId: string) => turnFiles(runDir(r), `${r.id}.deploy-${deployId}`);

const DEPLOY_LOG_MAX = 4000;

/** [WHY 2026-12-12] 떼어 띄운 배포를 따라 읽는다(새 배포 · 데몬 재시작 뒤 다시 붙기 공용). 끝 = exit 파일 또는 감싸개가 사라짐. */
function followDeploy(r: Run, d: Deploy) {
	S.deploying = `${r.id}/${d.id}`;
	const files = deployFiles(r, d.id);
	const sh = d.sh!;
	let busy = false;
	const show = (v: string) => {
		const n = (d.lines = (d.lines ?? 0) + 1);
		if (n <= DEPLOY_LOG_MAX) emit(r, { t: 'deploy_log', id: d.id, v });
		else if (n === DEPLOY_LOG_MAX + 1) emit(r, { t: 'deploy_log', id: d.id, v: '… (로그가 길어 화면에는 여기까지)' });
	};
	const tick = () => {
		if (busy) return;
		busy = true;
		try {
			let code = exitCode(files);
			const done = code !== undefined || !alive(sh);
			if (done && code === undefined) code = exitCode(files); // 그 사이 exit 가 생겼을 수 있다
			const o = readLines(files.out, d.out ?? 0, done);
			const e = readLines(files.err, d.err ?? 0, done);
			for (const l of o.lines) show(l);
			for (const l of e.lines) show(l);
			if (o.offset !== d.out || e.offset !== d.err) {
				d.out = o.offset;
				d.err = e.offset;
				saveMeta(r);
			}
			if (!done) return;
			clearInterval(timer);
			if (S.deploying === `${r.id}/${d.id}`) S.deploying = undefined;
			// exit 파일 없이 감싸개가 사라졌다 = 강제 종료(KILL) — 결과를 모른다.
			d.state = code === 0 ? 'ok' : code === undefined ? 'lost' : 'fail';
			d.code = code ?? -1;
			saveMeta(r);
			emit(r, { t: 'deploy_done', id: d.id, ok: code === 0, code: code ?? null, ...(code === undefined ? { lost: true } : {}) });
		} catch (err) {
			console.error(`[local-agent] ${r.id}/${d.id} 배포 출력 읽기 실패:`, (err as Error).message);
		} finally {
			busy = false;
		}
	};
	const timer = setInterval(tick, 500);
}

/** [WHY 2026-12-12] 데몬이 다시 떴다 — «배포 중»으로 남은 카드: 떼어 띄운 배포가 살아 있거나 끝 표시가 있으면 다시 붙고, 없으면 «결과 모름»으로 닫는다
 *  (예전 판은 배포를 데몬의 자식으로 띄워 데몬과 같이 죽었다 — 그 카드가 영영 «배포 중»으로 남아 다음 카드까지 막았다). */
function reconcileDeploys(r: Run) {
	for (const d of r.deploys ?? []) {
		if (d.state !== 'running') continue;
		if (d.sh && (alive(d.sh) || exitCode(deployFiles(r, d.id)) !== undefined)) {
			emit(r, { t: 'log', v: `🔁 데몬이 다시 떴다 — 도는 배포(${d.args.join(' ') || d.script})에 다시 붙어 이어 읽는다` });
			followDeploy(r, d);
			continue;
		}
		d.state = 'lost';
		saveMeta(r);
		emit(r, { t: 'deploy_done', id: d.id, ok: false, code: null, lost: true });
	}
}

// ── 승인(guard.py ↔ 화면) ─────────────────────────────────────────────
/** again = 검사 훅이 «다시 뜬 데몬이 모르는» 승인을 같은 id 로 다시 건다(guard.py wait_approval).
 *  [WHY 2026-12-12] 승인은 데몬 메모리에만 있다 — 데몬 판을 올리면 기다리던 승인이 사라져 거부로 끝났다. 같은 id 로 다시 걸면
 *  사건 기록의 카드(approval 사건)가 그대로 살아난다 ⇒ 카드를 새로 내지 않는다(이미 결정된 id 면 그 결정을 그대로 둔다). */
export function requestApproval(a: {
	run: string;
	cmd: string;
	reason: string;
	stage: string;
	again?: string;
}): string {
	const r = getRun(a.run);
	const { again, ...rest } = a;
	if (again !== undefined) {
		if (!/^[a-z0-9]{4,16}$/.test(again)) throw new Error('승인 id 모양이 아니다');
		if (!S.approvals.has(again)) S.approvals.set(again, { id: again, ...rest, state: 'pending' });
		return again;
	}
	const id = Math.random().toString(36).slice(2, 10);
	S.approvals.set(id, { id, ...rest, state: 'pending' });
	emit(r, { t: 'approval', id, cmd: a.cmd, reason: a.reason, stage: a.stage });
	return id;
}

/** v2 = 새 검사 훅 — 모르는 id 는 «unknown»(훅이 같은 id 로 다시 건다). 옛 훅(도는 턴이 옛 판)에는 예전대로 거부. */
export function approvalState(id: string, v2 = false): { state: string; note?: string } {
	const a = S.approvals.get(id);
	if (a) return { state: a.state, note: a.note };
	return v2 ? { state: 'unknown' } : { state: 'deny', note: '없는 승인 요청(서버 재시작?)' };
}

/** false = 이 데몬이 모르는 승인(다시 뜬 직후 — 검사 훅이 1~2초 안에 같은 id 로 다시 건다) · 이미 결정된 것은 true(그대로 둔다). */
export function decide(id: string, decision: 'allow' | 'deny', note?: string): boolean {
	const a = S.approvals.get(id);
	if (!a) return false;
	if (a.state !== 'pending') return true;
	a.state = decision;
	a.note = note;
	const r = S.runs.get(a.run);
	if (r) emit(r, { t: 'approval_done', id, decision, note });
	return true;
}
