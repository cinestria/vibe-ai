import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

/**
 * 모델 한 턴(bin/qwen-local)을 서버와 «떼어» 띄우고, 출력은 파일로 받아 따라 읽는다.
 *
 * [WHY 2026-12-11] 사용자 «studio 프론트엔드와 ai 동작하는 서버를 따로» — 예전엔 턴이 이 서버의 자식이고 출력이 파이프였다
 *   ⇒ 서버를 다시 띄우면(패키지 올리기 · 코드 고치기 · 오류) 도는 턴이 같이 죽었다(12-11 SvelteKit 3 를 못 올리고 기다린 이유).
 *   이제 턴 = 새 세션(setsid)의 /bin/sh 감싸개 → bin/qwen-local. 출력은 runs/<id>.turn/{out,err} 파일, 끝나면 exit 파일.
 *   서버는 파일을 읽은 위치(offset)를 실행 기록에 남긴다 — 서버가 다시 떠도 그 위치부터 이어 읽고, 끝났으면 마무리(커밋·푸시·다음 사이클)를 한다.
 * 🔴 턴 파일은 runs/ 아래(모델 쓰기 범위 밖) — 샌드박스 밖 프로세스(이 서버·sh 감싸개)가 쓰고 읽는 파일은 모델이 바꿔치기할 수 없는 곳에
 *   (원칙 = docs/wiki/digest/safety.md [1r8z3h] · 3282618). 폴더 0700.
 * 🔑 예전 «exit 뒤 close 가 안 온다»(손자가 파이프를 쥠 · 12-07) 문제는 사라진다 — 파이프가 없다. 끝 = exit 파일.
 */

export type TurnFiles = {
	dir: string;
	out: string;
	err: string;
	pid: string;
	exit: string;
};

export function turnFiles(runDir: string, runId: string): TurnFiles {
	const dir = path.join(runDir, `${runId}.turn`);
	return {
		dir,
		out: path.join(dir, 'out'),
		err: path.join(dir, 'err'),
		pid: path.join(dir, 'pid'),
		exit: path.join(dir, 'exit')
	};
}

// sh 감싸개: 인자 $1..$4 = out err pid exit 파일, 나머지 = 명령. 명령의 pid 를 pid 파일에, 끝난 코드를 exit 파일에(둘 다 tmp → mv 로 원자적).
// [WHY 2026-12-11] 멈추기 = 프로세스 그룹 전체에 TERM(killTurn) — 감싸개는 TERM 을 «처리기»로 받아 살아남아(빈 처리기 — 무시(SIG_IGN)는
//   exec 한 자식에게 물려지므로 쓰지 않는다) 명령이 실제로 끝날 때까지 기다린 뒤 exit 파일을 쓴다. 신호로 wait 가 끊기면 명령이 살아 있는 동안 다시 기다린다.
const WRAP =
	'o=$1; e=$2; pf=$3; x=$4; shift 4; trap : TERM INT HUP; ' +
	'"$@" >>"$o" 2>>"$e" </dev/null & p=$!; ' +
	'echo $p >"$pf.tmp" && mv "$pf.tmp" "$pf"; ' +
	'while :; do wait $p; c=$?; kill -0 $p 2>/dev/null || break; done; ' +
	'echo $c >"$x.tmp" && mv "$x.tmp" "$x"';

/** 떼어 띄운다 — 돌려주는 값 = 감싸개(sh)의 pid(새 세션의 리더). 서버가 죽어도 sh·명령은 산다. */
export function spawnDetached(bin: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; files: TurnFiles }): number {
	const f = o.files;
	fs.rmSync(f.dir, { recursive: true, force: true });
	fs.mkdirSync(f.dir, { recursive: true, mode: 0o700 });
	fs.writeFileSync(f.out, '');
	fs.writeFileSync(f.err, '');
	const child = spawn('/bin/sh', ['-c', WRAP, 'qwen-turn', f.out, f.err, f.pid, f.exit, bin, ...args], {
		cwd: o.cwd,
		env: o.env,
		detached: true,
		stdio: 'ignore'
	});
	child.unref();
	if (!child.pid) throw new Error('턴을 띄우지 못했다(pid 없음)');
	return child.pid;
}

export function alive(pid: number | undefined): boolean {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

/** 그룹에 아직 산 프로세스가 있나(감싸개 pid = 그룹 id). */
export function groupAlive(sh: number): boolean {
	try {
		process.kill(-sh, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

/**
 * [WHY 2026-12-11] 턴 멈추기 — bin/qwen-local 하나가 아니라 «그룹 전체»(qwen-local · sandbox-exec · claude · 중계)에 TERM, graceMs 뒤에도
 *   남았으면 KILL. 예전처럼 qwen-local 에만 TERM 을 보내면 bash 는 죽어도 그 아래 claude 가 살아남아 같은 워크트리에서 계속 일했다
 *   (실측 fo6l 12-11 · pid 70095). 감싸개는 TERM 을 처리기로 받아 남고, 명령이 끝나면 exit 파일을 쓴다(KILL 이면 감싸개도 죽는다 — 끝 판정은 «감싸개 사라짐»).
 *   백그라운드 작업(bin/agent-bg)은 서버가 자기 그룹으로 띄우므로 여기 들지 않는다(stopRunBgJobs 가 따로).
 */
export function killTurnGroup(sh: number, graceMs = 5000): void {
	try {
		process.kill(-sh, 'SIGTERM');
	} catch {
		return; // 그룹이 이미 없다
	}
	setTimeout(() => {
		if (groupAlive(sh)) {
			try {
				process.kill(-sh, 'SIGKILL');
			} catch {
				/* 그 사이 끝났다 */
			}
		}
	}, graceMs).unref();
}

/** 끝난 코드 — 아직이면 undefined · 파일이 깨졌으면 null. */
export function exitCode(f: TurnFiles): number | null | undefined {
	if (!fs.existsSync(f.exit)) return undefined;
	const n = Number(fs.readFileSync(f.exit, 'utf8').trim());
	return Number.isFinite(n) ? n : null;
}

/** 명령(bin/qwen-local)의 pid — 멈추기에 쓴다(예전 r.child.kill 과 같은 대상). */
export function commandPid(f: TurnFiles): number | undefined {
	try {
		const n = Number(fs.readFileSync(f.pid, 'utf8').trim());
		return Number.isFinite(n) && n > 0 ? n : undefined;
	} catch {
		return undefined;
	}
}

/**
 * 파일을 offset 부터 읽어 «완성된 줄»만 돌려준다. 새 offset = 마지막 개행 바로 뒤(덜 쓴 줄은 다음에 다시 읽는다).
 * flush=true(턴이 끝난 뒤)면 개행 없는 꼬리도 한 줄로 낸다.
 */
export function readLines(file: string, offset: number, flush = false): { lines: string[]; offset: number } {
	let size: number;
	try {
		size = fs.statSync(file).size;
	} catch {
		return { lines: [], offset };
	}
	if (size <= offset) return { lines: [], offset };
	const fd = fs.openSync(file, 'r');
	try {
		const buf = Buffer.alloc(size - offset);
		fs.readSync(fd, buf, 0, buf.length, offset);
		const last = buf.lastIndexOf(0x0a);
		const end = flush ? buf.length : last + 1;
		if (end <= 0) return { lines: [], offset };
		const lines = buf
			.subarray(0, end)
			.toString('utf8')
			.split('\n')
			.map((l) => l.trimEnd())
			.filter(Boolean);
		return { lines, offset: offset + end };
	} finally {
		fs.closeSync(fd);
	}
}
