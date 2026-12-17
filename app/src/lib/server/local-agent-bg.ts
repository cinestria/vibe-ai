import { spawn, type ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { enqueueQueue } from './local-agent-queue';
import { runPaths, type RunPathMeta } from './local-agent-paths';
import type { Ev, Run } from './local-agent';

/**
 * 백그라운드 작업 — 스튜디오 /agent «백그라운드 작업»의 서버 쪽(local-agent.ts 1,366줄이라 한 곳으로 뺐다).
 *
 * [WHY 2026-12-10] 사용자: Qwen 은 잡을 기다리려고 `sleep 200; remote-op-agent jobs …` 를 반복해 턴을 붙잡는다(문맥·호스트 슬롯).
 *   오래 기다리는 일(잡 완료 대기·긴 빌드·긴 스크립트)을 «턴 밖»에 걸어 두고 턴을 끝내면, 그 일이 끝났을 때 «같은 실행(같은 세션)»이
 *   그 결과에서부터 이어 간다. 모델이 부르는 곳 = bin/agent-bg(샌드박스 안 · 스튜디오 서버에 유닉스 소켓 HTTP — 루프백 TCP 는 샌드박스가
 *   막으므로 · bin/remote-op-agent 가 중계 소켓에 붙는 것과 같은 모양). 실행 = 이 서버가 bin/qwen-local-bg 로 띄운 프로세스(그룹째 분리).
 * 🔑 울타리: 실행 명령은 bin/qwen-local-sandbox `--net sockets-only`(네트워크 전부 거부 + 이 작업의 중계 소켓만)에서 돈다 — 기본 모드의
 *   localhost 전체 열람(스튜디오 API·로컬 PG·Basalt 중계)을 오래 도는 일에 열지 않는다. 중계 3종의 기동부는 bin/lib/qwen-relays.sh 한 곳.
 * 🔑 이 실행 전용 소켓: 실행마다 /private/tmp/ql-bg-<id>.sock 를 이 서버가 열고(bin/qwen-local 이 allowUnixSockets 에 싣는다) — 받는 동사는
 *   register·status·log·stop 뿐(스튜디오의 다른 API 로 가는 길은 없다). 토큰(실행마다 발급)이 경로의 첫 조각이라 다른 실행의 작업은 못 건드린다.
 * 🔑 수명: 작업 = {id, runId, label, cmd, pid, status, exitCode, startedAt, endedAt} — RunMeta.bgJobs 에 disks(runs/<id>.json)로 남는다.
 *   출력 = runs/<runId>.bg/<jobId>.log(새·옛 실행 같음 — 실행 폴더 밖 = 모델 쓰기 범위 밖 · local-agent-paths.ts [WHY 2026-12-11]).
 *   중지는 프로세스 그룹 전체 kill(자식 sleep·ssh 까지). 서버 재시작 뒤 pid 가 죽어 있으면 lost
 *   (실행기가 남긴 종료 코드 파일 <jobId>.exit 은 이어 읽는다 — 고아로 살아남은 작업의 결과도 이어 받는다).
 * 🔑 이어 감: 작업이 끝나고 그 실행이 쉬는 중이면 대기열(r.queue · drainQueue)에 «[백그라운드 작업 완료] …» 지시를 넣고 같은 세션(--resume)으로
 *   시작한다. 턴이 도는 중이면 대기열에만 넣는다(턴 끝 drainQueue 가 이어서 감). 거의 동시에 끝난 여러 작업은 1.5초 창으로 한 지시에 묶는다.
 *   연속 실행은 «턴이 끝났을 때 돌고 있는 백그라운드 작업이 있으면» 다음 사이클로 넘어가지 않는다(local-agent-auto.ts shouldAutoNext).
 */

export type BgJobStatus = 'running' | 'done' | 'failed' | 'stopped' | 'lost';
export type BgJob = {
	id: string;
	runId: string;
	label: string;
	cmd: string[];
	pid?: number;
	status: BgJobStatus;
	exitCode?: number;
	startedAt: number;
	endedAt?: number;
};

const BG_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/; // 라벨·작업 id = 경로 조각이 될 수 있는 것만(guard.py 의 BG_NAME_RE 와 같은 규율)
const FLUSH_MS = 1500; // 거의 동시에 끝난 작업을 묶는 창
const KEEP_DONE = 40; // 끝난 작업 기록 상한(돌고 있는 것은 세지 않는다)
const LOG_TAIL = 60; // 완료 지시에 싣는 출력 꼬리 줄 수
const LOG_TAIL_CHARS = 8000; // 꼬리 글자 상한

// local-agent.ts 가 주입한다(실행 중 런타임 순환 import 를 피하려고 — 타입만 ./local-agent 에서 쓴다).
export type BgHost = {
	emit(r: Run, e: Ev): void;
	saveMeta(r: Run): void;
	getRun(id: string): Run;
	allRuns(): Run[];
	/** 도구 자리(bin/qwen-local-bg 가 있는 곳) — 그 실행의 대상이 멀쩡한지도 먼저 본다 */
	repo(r: Run): string;
	/** [WHY 2026-12-12] 그 실행의 대상 경로 env(VIBE_AI_TARGET · _TARGET_CONFIG · _DATA · _HOME) — 한 데몬이 여러 대상을 맡는다 ⇒
	 *  실행기(셸 bin/lib/target.sh)가 프로세스의 기본 대상이 아니라 «이 실행의 대상»을 보게 띄울 때마다 싣는다. */
	env(r: Run): Record<string, string>;
	drain(r: Run): void;
};
let host: BgHost | null = null;
export function initBgHost(h: BgHost) {
	host = h;
}

// [WHY 2026-12-11] 로그·exit 파일 = runs/<id>.bg(runPaths) — 실행 폴더 안이면 모델이 심볼릭 링크로 바꿔치기해 샌드박스 밖 쓰기·읽기가 된다.
const bgDir = (meta: RunPathMeta) => runPaths(meta).bg;
const bgLog = (job: BgJob, meta: RunPathMeta) => path.join(bgDir(meta), `${job.id}.log`);
const bgExitFile = (job: BgJob, meta: RunPathMeta) => path.join(bgDir(meta), `${job.id}.exit`);

// 이 서버 프로세스 메모리 전용 — 디스크에 남는 것은 RunMeta.bgJobs(작업 기록)뿐.
const children = new Map<string, ChildProcess>(); // jobId → 실행기 프로세스
const tokens = new Map<string, string>(); // runId → bgToken(서버 재시작 뒤에는 옛 실행의 토큰은 죽는다 — 새 턴이 다시 발급)
const stopping = new Set<string>(); // 중지 요청을 낸 jobId(끝나면 done/failed 대신 stopped)
const flushTimers = new Map<string, NodeJS.Timeout>(); // runId → 이어 감 묶음 타이머
const pendingDone = new Map<string, string[]>(); // runId → 끝나서 묶음 대기 중인 jobId
const sockets = new Map<string, http.Server>(); // runId → 이 실행 전용 유닉스 소켓 서버

/** 실행마다 발급하는 토큰 — bin/qwen-local 가 QWEN_LOCAL_BG(http://bg/<토큰>)로 싣는다. 이름에 TOKEN 이 든 변수는
 *  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB 이 셸에서 지우므로(실측) 토큰은 주소 경로에 실린다(db-ro 중계와 같은 이유). */
/** [WHY 2026-12-11] 서버가 다시 뜬 뒤 도는 턴에 다시 붙을 때 — 그 턴에 준 토큰을 되살린다(모델의 bin/agent-bg 가 같은 토큰으로 계속 부른다). */
export function seedBgToken(runId: string, tok: string) {
	if (!tokens.has(runId)) tokens.set(runId, tok);
}

export function ensureBgToken(runId: string): string {
	let t = tokens.get(runId);
	if (!t) tokens.set(runId, (t = crypto.randomBytes(8).toString('hex')));
	return t;
}

// ── 순수 함수(시험: local-agent-bg.test.ts) ────────────────────────────────

/** 경과 시간 — «45초» · «12분 30초» · «1시간 5분». */
export function fmtDur(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}초`;
	const m = Math.floor(s / 60);
	if (m < 60) return s % 60 ? `${m}분 ${s % 60}초` : `${m}분`;
	const h = Math.floor(m / 60);
	return m % 60 ? `${h}시간 ${m % 60}분` : `${h}시간`;
}

/** 로그 파일에서 뒤 N줄(글자 상한 초과분은 앞쪽을 자른다). 파일이 없으면 빈 문자열. */
export function tailLines(file: string, n = LOG_TAIL, maxChars = LOG_TAIL_CHARS): string {
	let text = '';
	try {
		text = fs.readFileSync(file, 'utf8');
	} catch {
		return '';
	}
	const out = text.split('\n').filter(Boolean).slice(-n).join('\n');
	return out.length > maxChars ? out.slice(out.length - maxChars) : out;
}

export type BgDoneEntry = { label: string; exitCode?: number; status: BgJobStatus; ms: number; tail: string };

/** «[백그라운드 작업 완료] …» 이어 감 지시 — 끝난 작업마다 라벨·종료 코드·걸린 시간·출력 끝 60줄. 여러 건이면 한 지시에 묶는다. */
export function bgContinuePrompt(entries: BgDoneEntry[]): string {
	const head =
		entries.length === 1
			? '[백그라운드 작업 완료] 1건 — 이 결과에서부터 이어서 진행하라.'
			: `[백그라운드 작업 완료] ${entries.length}건 — 이 결과에서부터 이어서 진행하라.`;
	const body = entries.map((e, i) => {
		const code = e.status === 'done' ? (e.exitCode ?? 0) : e.exitCode;
		const codeStr = code === undefined ? `종료 코드 없음(${e.status})` : `종료 코드 ${code}`;
		return `${i + 1}) ${e.label} · ${codeStr} · 걸린 시간 ${fmtDur(e.ms)}\n${e.tail || '(출력 없음)'}`;
	});
	return `${head}\n\n${body.join('\n\n')}`;
}

/** 등록 본문(bin/agent-bg 가 NUL 로 이어 보낸 것: 라벨\0명령 인자…) → {label, cmd}. 형식이 틀리면 사유 문자열. */
export function parseRegisterBody(raw: string): { label: string; cmd: string[] } | string {
	const parts = raw.split('\0');
	if (parts.length && parts[parts.length - 1] === '') parts.pop();
	const [label, ...cmd] = parts;
	if (!label || !BG_NAME_RE.test(label)) return '라벨이 이상하다 — [A-Za-z0-9._-]{1,40}';
	if (!cmd.length) return '명령이 없다';
	if (cmd.length > 200 || cmd.some((c) => c.length > 8000)) return '명령이 너무 길다(인자 200개·각 8000자 상한)';
	return { label, cmd };
}

const ST_KO: Record<BgJobStatus, string> = { running: '돌는 중', done: '끝남', failed: '실패', stopped: '중지됨', lost: '사라짐(서버 재시작 뒤 pid 없음)' };

/** CLI 의 status 한 줄 — «bg-xxxx · 라벨 · 상태 · 경과 · 명령 앞». */
export function bgStatusLine(j: BgJob, now = Date.now()): string {
	const st =
		j.status === 'running'
			? `${ST_KO.running} · 경과 ${fmtDur(now - j.startedAt)}`
			: `${ST_KO[j.status]} · 종료 코드 ${j.exitCode ?? '-'} · ${fmtDur((j.endedAt ?? now) - j.startedAt)}`;
	return `${j.id} · ${j.label} · ${st} · ${j.cmd.join(' ').slice(0, 80)}`;
}

// ── 등록 · 실행 · 중지 ─────────────────────────────────────────────────────

export function registerBgJob(runId: string, label: string, cmd: string[]): BgJob {
	if (!host) throw new Error('백그라운드 작업 서버가 초기화되지 않았다');
	const r = host.getRun(runId);
	if (r.status === 'discarded') throw new Error('버린 실행이다');
	const job: BgJob = {
		id: `bg-${crypto.randomBytes(4).toString('hex')}`,
		runId,
		label,
		cmd,
		status: 'running',
		startedAt: Date.now()
	};
	r.bgJobs = [...trimDone(r.bgJobs ?? []), job];
	host.saveMeta(r);
	host.emit(r, { t: 'bg_started', id: job.id, label, cmd: cmd.join(' ') });
	spawnBgJob(r, job);
	return job;
}

/** 끝난 작업 기록을 상한까지 자른다 — 돌고 있는 것은 세지 않는다. */
function trimDone(jobs: BgJob[]): BgJob[] {
	const done = jobs.filter((j) => j.status !== 'running');
	if (done.length <= KEEP_DONE) return jobs;
	const drop = new Set(done.slice(0, done.length - KEEP_DONE).map((j) => j.id));
	return jobs.filter((j) => !drop.has(j.id));
}

/** 실행기(bin/qwen-local-bg)를 프로세스 그룹째(detached)로 띄운다 — stdout·stderr 는 로그 파일로, 종료 코드는 exit 파일로도.
 *  exit 이벤트로 끝을 읽고(서버가 사는 동안) · exit 파일은 서버 재시작 뒤 고아 작업의 결과를 이어 읽는 안전판이다. */
function spawnBgJob(r: Run, job: BgJob) {
	if (!host) return;
	fs.mkdirSync(bgDir(r), { recursive: true });
	const logFd = fs.openSync(bgLog(job, r), 'a');
	const child = spawn(path.join(host.repo(r), 'bin/qwen-local-bg'), ['--', ...job.cmd], {
		cwd: host.repo(r),
		detached: true,
		stdio: ['ignore', logFd, logFd],
		env: {
			...process.env,
			...host.env(r),
			QWEN_LOCAL_RUN_ID: r.id,
			QWEN_BG_JOB_ID: job.id,
			QWEN_BG_WT: r.wt,
			QWEN_BG_EXIT: bgExitFile(job, r),
			...(r.pgdb ? { QWEN_LOCAL_PG_DB: r.pgdb } : {})
		}
	});
	fs.closeSync(logFd);
	if (!child.pid) {
		job.status = 'failed';
		job.endedAt = Date.now();
		host.saveMeta(r);
		host.emit(r, { t: 'error', v: `⚠ 백그라운드 작업 ${job.id} 을(를) 띄우지 못했다` });
		return;
	}
	job.pid = child.pid;
	host.saveMeta(r);
	children.set(job.id, child);
	child.on('error', (e) => {
		children.delete(job.id);
		job.status = 'failed';
		job.endedAt = Date.now();
		host?.saveMeta(r);
		host?.emit(r, { t: 'error', v: `⚠ 백그라운드 작업 ${job.id}: ${(e as Error).message}` });
	});
	child.on('exit', (code, signal) => {
		children.delete(job.id);
		stopping.delete(job.id);
		noteBgFinished(r, job, code, signal);
	});
}

/** 실행기가 끝났다 — 기록 + 사건 + (쉬는 중이면) 이어 감 지시. 중지 요청을 냈던 작업은 stopped 로 남기고 이어 가지 않는다.
 *  (시험에서 직접 부른다 — local-agent-bg.test.ts.) */
export function noteBgFinished(r: Run, job: BgJob, code: number | null, signal: NodeJS.Signals | null) {
	if (!host || job.status !== 'running') return; // 띄우기 실패(error 사건)로 이미 끝난 작업은 다시 세지 않는다
	const wasStopping = stopping.delete(job.id);
	job.endedAt = Date.now();
	job.exitCode = code ?? (signal ? 143 : 1);
	job.status = wasStopping ? 'stopped' : code === 0 ? 'done' : 'failed';
	host.saveMeta(r);
	if (!wasStopping)
		host.emit(r, {
			t: 'bg_done',
			id: job.id,
			label: job.label,
			code: job.exitCode,
			ok: job.status === 'done',
			ms: job.endedAt - job.startedAt
		});
	if (job.status === 'stopped') return; // 중지한 작업의 결과는 이어 가지 않는다
	let arr = pendingDone.get(r.id);
	if (!arr) pendingDone.set(r.id, (arr = []));
	arr.push(job.id);
	const old = flushTimers.get(r.id);
	if (old) clearTimeout(old);
	flushTimers.set(
		r.id,
		setTimeout(() => {
			flushTimers.delete(r.id);
			flushBgContinuations(r.id);
		}, FLUSH_MS)
	);
}

/** 묶음 창이 지났을 때 — 끝난 작업들을 «[백그라운드 작업 완료] …» 한 지시로 대기열에 넣고, 실행이 쉬는 중이면 바로 이어 시작한다. */
export function flushBgContinuations(runId: string) {
	if (!host) return;
	const ids = pendingDone.get(runId) ?? [];
	pendingDone.delete(runId);
	let r: Run;
	try {
		r = host.getRun(runId);
	} catch {
		return;
	}
	if (r.status === 'discarded' || !ids.length) return;
	const entries: BgDoneEntry[] = [];
	for (const id of ids) {
		const j = (r.bgJobs ?? []).find((x) => x.id === id);
		if (!j || j.status === 'stopped') continue;
		entries.push({
			label: j.label,
			exitCode: j.exitCode,
			status: j.status,
			ms: (j.endedAt ?? Date.now()) - j.startedAt,
			tail: tailLines(bgLog(j, r))
		});
	}
	if (!entries.length) return;
	const { queue, n } = enqueueQueue(r.queue ?? [], { prompt: bgContinuePrompt(entries), ts: Date.now() });
	r.queue = queue;
	host.saveMeta(r);
	host.emit(r, { t: 'queued', v: `백그라운드 작업 완료 ${entries.length}건 — 이어서 진행`, n });
	if (r.status !== 'running' && !r.draining) host.drain(r);
}

/** 중지 — 프로세스 그룹 전체(SIGTERM · 3초 안에 안 죽으면 SIGKILL): 자식 sleep·ssh 까지 죽는다. 그룹 kill 은 실행기와 중계도 함께 끝낸다. */
export function stopBgJob(runId: string, jobId: string): BgJob {
	if (!host) throw new Error('백그라운드 작업 서버가 초기화되지 않았다');
	const r = host.getRun(runId);
	const j = (r.bgJobs ?? []).find((x) => x.id === jobId);
	if (!j) throw new Error(`없는 작업이다: ${jobId}`);
	if (j.status !== 'running') throw new Error(`이미 끝난 작업이다(${j.status})`);
	stopping.add(jobId);
	const child = children.get(jobId);
	const group = child?.pid ?? j.pid;
	if (group) {
		try {
			process.kill(-group, 'SIGTERM'); // 실행기는 그룹 리더라 -pid = 그룹 전체
		} catch {
			try {
				process.kill(group, 'SIGTERM');
			} catch {
				/* 이미 죽었거나.pid 가 남아있지 않다 */
			}
		}
		setTimeout(() => {
			try {
				process.kill(-group, 'SIGKILL');
			} catch {
				/* 죽었다 */
			}
		}, 3000);
	}
	host.emit(r, { t: 'bg_stopped', id: jobId, label: j.label });
	return j;
}

/** 실행을 버릴 때 — 돌고 있는 작업을 모두 중지하고 이 실행 전용 소켓을 닫는다. */
export function stopRunBgJobs(r: Run) {
	for (const j of [...(r.bgJobs ?? [])]) if (j.status === 'running') {
		try {
			stopBgJob(r.id, j.id);
		} catch {
			/* 지우는 중 이미 끝난 작업 */
		}
	}
	closeBgListener(r.id);
}

// ── 서버 재시작 뒤 확인(lost · 고아 작업의 exit 파일) ────────────────────────

function pidAlive(pid?: number): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** 이 실행의 running 작업 확인 — 이 서버가 띄운 자식이면 살아있는 동안 그대로 둔다. 아니면 exit 파일(고아로 끝난 작업)을 읽고,
 *  그것도 없는데 pid 가 죽어 있으면 lost 로 표시한다(pid 가 살아 있으면 고아 실행기 — 끝날 때 exit 파일을 남긴다). */
export function reconcileRun(r: Run): boolean {
	if (!host || !(r.bgJobs ?? []).some((j) => j.status === 'running')) return false;
	let changed = false;
	for (const j of r.bgJobs ?? []) {
		if (j.status !== 'running' || children.has(j.id)) continue;
		const exitFile = bgExitFile(j, r);
		if (fs.existsSync(exitFile)) {
			const code = Number(fs.readFileSync(exitFile, 'utf8').trim());
			j.endedAt = Date.now();
			j.exitCode = Number.isFinite(code) ? code : 1;
			j.status = j.exitCode === 0 ? 'done' : 'failed';
			changed = true;
			host.emit(r, { t: 'bg_done', id: j.id, label: j.label, code: j.exitCode, ok: j.status === 'done', ms: j.endedAt - j.startedAt });
			let arr = pendingDone.get(r.id);
			if (!arr) pendingDone.set(r.id, (arr = []));
			arr.push(j.id);
			flushBgContinuations(r.id);
			continue;
		}
		if (!pidAlive(j.pid)) {
			j.status = 'lost';
			j.endedAt = Date.now();
			changed = true;
			host.emit(r, { t: 'log', v: `⚠ 백그라운드 작업 ${j.id}(${j.label})의 실행기가 없다 — 서버 재시작 뒤 사라진 작업(lost)` });
		}
	}
	if (changed) host.saveMeta(r);
	return changed;
}

/** 대상 하나의 실행들만 — 그 대상의 기록을 읽은 직후(loadRunsOf) 부른다. */
export function reconcileAllBg(target: string) {
	if (!host) return;
	for (const r of host.allRuns()) {
		if (r.target !== target) continue;
		try {
			reconcileRun(r);
		} catch {
			/* 깨진 실행 기록 하나는 건너뛴다 */
		}
	}
}

// ── 이 실행 전용 유닉스 소켓(bin/agent-bg 가 부르는 곳) ──────────────────────

export function bgSocketPath(runId: string): string {
	return `/private/tmp/ql-bg-${runId}.sock`;
}

/** 실행 시작 때 이 실행 전용 소켓을 연다(幂等 — 같은 실행의 다음 턴은 그대로). 실패하면 null — 백그라운드 작업 없이 진행. */
export function ensureBgListener(runId: string): string | null {
	if (sockets.has(runId)) return bgSocketPath(runId);
	const p = bgSocketPath(runId);
	try {
		fs.rmSync(p, { force: true }); // 죽은 서버의 찌꺼기 소켓
	} catch {
		/* 없거나 지울 수 없으면 listen 이 결정한다 */
	}
	const srv = http.createServer((req, res) => {
		void handleBgHttp(runId, req, res);
	});
	srv.on('error', (e) => {
		sockets.delete(runId);
		try {
			fs.rmSync(p, { force: true });
		} catch {
			/* 이미 없다 */
		}
		console.error(`[agent-bg] 소켓 실패(${runId}):`, (e as Error).message);
	});
	sockets.set(runId, srv);
	try {
		srv.listen(p);
	} catch (e) {
		sockets.delete(runId);
		console.error(`[agent-bg] 소켓 listen 실패(${runId}):`, (e as Error).message);
		return null;
	}
	return p;
}

export function closeBgListener(runId: string) {
	const s = sockets.get(runId);
	if (!s) return;
	sockets.delete(runId);
	s.close();
	try {
		fs.rmSync(bgSocketPath(runId), { force: true });
	} catch {
		/* 이미 없다 */
	}
}

function send(res: http.ServerResponse, status: number, body: string) {
	res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
	res.end(body + '\n');
}

/** 소켓이 받는 것은 register·status·log·stop 뿐 — 경로 = /<토큰>/<동사>…. 토큰이 다르면(다른 실행의 시도가든 서버 재시작 전이든) 403. */
async function handleBgHttp(runId: string, req: http.IncomingMessage, res: http.ServerResponse) {
	if (!host) return send(res, 500, '서버 초기화 전이다');
	const u = new URL(req.url ?? '/', 'http://bg');
	const seg = u.pathname.split('/').filter(Boolean);
	const tok = seg[0] ?? '';
	if (!tokens.get(runId) || tok !== tokens.get(runId)) return send(res, 403, '🔴 토큰이 아니다 — 이 실행의 것이 아니다');
	const verb = seg[1] ?? '';
	let r: Run;
	try {
		r = host.getRun(runId);
	} catch {
		return send(res, 404, '🔴 실행이 없다');
	}
	if (verb === 'register' && req.method === 'POST') {
		let raw = '';
		for await (const chunk of req) {
			raw += chunk;
			if (raw.length > 2_000_000) return send(res, 422, '🔴 본문이 너무 길다');
		}
		const parsed = parseRegisterBody(raw);
		if (typeof parsed === 'string') return send(res, 422, `🔴 ${parsed}`);
		try {
			const j = registerBgJob(runId, parsed.label, parsed.cmd);
			return send(res, 200, `등록: ${j.id} · ${j.label}\n끝나면 이어서 깨어난다 — 턴을 끝내라. 진행: bin/agent-bg status ${j.id} · log ${j.id} · 중지: stop ${j.id}`);
		} catch (e) {
			return send(res, 422, `🔴 ${(e as Error).message}`);
		}
	}
	if (verb === 'status' && req.method === 'GET') {
		reconcileRun(r);
		const jobs = r.bgJobs ?? [];
		if (seg[2]) {
			const j = jobs.find((x) => x.id === seg[2]);
			if (!j) return send(res, 404, `🔴 없는 작업이다: ${seg[2]}`);
			return send(res, 200, bgStatusLine(j));
		}
		return send(res, 200, jobs.length ? jobs.map((j) => bgStatusLine(j)).join('\n') : '(백그라운드 작업이 없다)');
	}
	if (verb === 'log' && req.method === 'GET' && seg[2]) {
		const j = (r.bgJobs ?? []).find((x) => x.id === seg[2]);
		if (!j) return send(res, 404, `🔴 없는 작업이다: ${seg[2]}`);
		const n = Math.min(1000, Math.max(1, Number(u.searchParams.get('tail')) || LOG_TAIL));
		return send(res, 200, tailLines(bgLog(j, r), n) || '(출력이 없다)');
	}
	if (verb === 'stop' && req.method === 'POST' && seg[2]) {
		try {
			const j = stopBgJob(runId, seg[2]);
			return send(res, 200, `중지함: ${j.id} · ${j.label} — 프로세스 그룹째 죽인다(자식 sleep·ssh 까지)`);
		} catch (e) {
			return send(res, 422, `🔴 ${(e as Error).message}`);
		}
	}
	return send(res, 404, `🔴 모르는 동사: ${verb || '(없음)'} — register · status · log · stop`);
}

/** 목록(API 라우트가 쓴다) — 서버 재시작 뒤 확인을 먼저 한다. */
export function listBgJobs(runId: string): BgJob[] {
	if (!host) return [];
	const r = host.getRun(runId);
	reconcileRun(r);
	return r.bgJobs ?? [];
}

export function readBgLog(runId: string, jobId: string, tail: number): string {
	if (!host) return '';
	const r = host.getRun(runId);
	const j = (r.bgJobs ?? []).find((x) => x.id === jobId);
	if (!j) throw new Error(`없는 작업이다: ${jobId}`);
	return tailLines(bgLog(j, r), Math.min(1000, Math.max(1, tail || LOG_TAIL)));
}