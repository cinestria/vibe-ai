import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { Writable } from 'stream';
import { getRun, repoRoot } from './local-agent';
import { targetEnv, toolHome } from './target';

/**
 * 로컬 에이전트 터미널 — 실행 하나의 워크트리에서 사람이 쓰는 대화형 셸(스튜디오 /agent 오른쪽 패널).
 *
 * [WHY 2026-12-07] 사용자 「확인 명령은 터미널 명령인데, 클로드처럼 오른쪽에 터미널 창을」 — 사람이 그 워크트리를 직접 보고 시험하는 셸.
 *   셸도 `bin/qwen-local-sandbox`(병합 전 자동 검사와 같은 Seatbelt 프로필 · 비운 환경 · 런 전용 시험 DB 주소)에서 돈다 —
 *   셸에서 통과한 것이 검사에서 다르게 돌지 않게. (병합 다이얼로그의 «터미널 마지막 명령» 가져오기는 2026-12-09 자동 검사로 바뀌며 지웠다.)
 * 🔑 pty = `bin/lib/pty-bridge.py`(표준 라이브러리) — node-pty 는 네이티브 빌드라 dev 서버의 런타임 판에 묶인다.
 *   fd 0 입력 · fd 1 출력 · fd 3 크기 줄. 출력은 바이트 그대로 base64 로 흘린다(UTF-8 이 덩어리 경계에서 잘려도 화면 쪽 xterm 이 잇는다).
 * 🔑 실행마다 셸 하나 · 서버 메모리에만 산다(HMR 에도 살도록 전역). 다시 붙으면 최근 출력 256KB 를 다시 보낸다.
 * 🔒 화면 출처(Origin) 검사는 라우트가 한다 — 브라우저에서 셸이 열리는 경로라서.
 */

export type TermMsg = { t: 'out'; b: string } | { t: 'exit'; code: number | null } | { t: 'none' };
interface Term {
	proc: ChildProcess;
	buf: Buffer[];
	size: number;
	subs: Set<(m: TermMsg) => void>;
	alive: boolean;
	code?: number | null;
	hist: string;
}

const BUF_MAX = 256 * 1024;
const G = globalThis as unknown as { __agentTerm?: Map<string, Term> };
const T = (G.__agentTerm ??= new Map());

const histPath = (id: string) => `/private/tmp/qwen-term-${id}.hist`; // 샌드박스가 쓰기를 여는 곳(워크트리 안이면 커밋에 섞인다)

function broadcast(t: Term, m: TermMsg) {
	for (const s of t.subs) s(m);
}

export function termStart(id: string, cols: number, rows: number) {
	const r = getRun(id);
	repoRoot(r.target); // 대상·설정 확인(없으면 503)
	const repo = toolHome(); // pty-bridge·샌드박스 실행기 = 도구 자리
	if (r.status === 'discarded' || !fs.existsSync(r.wt)) throw new Error('워크트리가 없다(버린 실행)');
	const old = T.get(id);
	if (old?.alive) return;
	const hist = histPath(id);
	// [WHY] macOS bash 3.2 의 `history -a` 는 없는 파일에 덧붙이지 못한다(실측: 명령을 돌려도 기록 파일이 안 생겼다) — 미리 만든다.
	if (!fs.existsSync(hist)) fs.writeFileSync(hist, '', { mode: 0o600 });
	const env = [
		'TERM=xterm-256color',
		'COLORTERM=truecolor',
		'BASH_SILENCE_DEPRECATION_WARNING=1',
		`HISTFILE=${hist}`,
		'HISTCONTROL=ignorespace:ignoredups',
		// 명령마다 기록(위 화살표 · 셸을 다시 열어도 남는다)
		'PROMPT_COMMAND=history -a',
		`PS1=\\[\\e[2m\\][sandbox]\\[\\e[0m\\] \\[\\e[36m\\]${r.branch}\\[\\e[0m\\] \\W \\$ `,
		...(r.pgurl ? [`LOCAL_PG_URL=${r.pgurl}`] : [])
	];
	const args = [
		'-I',
		path.join(repo, 'bin/lib/pty-bridge.py'),
		String(clamp(rows, 2, 500)),
		String(clamp(cols, 10, 1000)),
		'--',
		path.join(repo, 'bin/qwen-local-sandbox'),
		...env.flatMap((e) => ['--env', e]),
		r.wt,
		'--',
		'/bin/bash',
		'--noprofile',
		'--norc',
		'-i'
	];
	// [WHY 2026-12-12] 대상이 여럿 — 샌드박스 실행기(bin/lib/target.sh)가 «이 실행의 대상»을 보게 경로 env 를 싣는다(안 실으면 프로세스의 기본 대상).
	const proc = spawn('python3', args, { cwd: repo, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], env: { ...process.env, ...targetEnv(r.target) } });
	const t: Term = { proc, buf: old?.buf ?? [], size: old?.size ?? 0, subs: old?.subs ?? new Set(), alive: true, hist };
	T.set(id, t);
	const out = (d: Buffer) => {
		t.buf.push(d);
		t.size += d.length;
		while (t.size > BUF_MAX && t.buf.length > 1) t.size -= t.buf.shift()!.length;
		broadcast(t, { t: 'out', b: d.toString('base64') });
	};
	proc.stdout!.on('data', out);
	proc.stderr!.on('data', out); // 다리·샌드박스 자체의 오류도 화면에 보인다
	proc.on('exit', (code) => {
		t.alive = false;
		t.code = code;
		const note = Buffer.from(`\r\n\x1b[2m[셸 끝남 · 코드 ${code ?? '-'}]\x1b[0m\r\n`);
		out(note);
		broadcast(t, { t: 'exit', code });
	});
}

export function termSubscribe(id: string, cb: (m: TermMsg) => void): () => void {
	const t = T.get(id);
	if (!t) {
		cb({ t: 'none' });
		// 아직 셸이 없으면 시작될 때 붙도록 빈 항목을 만들지 않고, 화면이 start 뒤 다시 구독한다
		return () => {};
	}
	if (t.size) cb({ t: 'out', b: Buffer.concat(t.buf).toString('base64') });
	if (!t.alive) cb({ t: 'exit', code: t.code ?? null });
	t.subs.add(cb);
	return () => t.subs.delete(cb);
}

function live(id: string): Term {
	const t = T.get(id);
	if (!t?.alive) throw new Error('셸이 떠 있지 않다');
	return t;
}

export function termInput(id: string, data: string) {
	if (data.length > 64 * 1024) throw new Error('입력이 너무 길다');
	live(id).proc.stdin!.write(data);
}

export function termResize(id: string, cols: number, rows: number) {
	(live(id).proc.stdio[3] as Writable).write(`${clamp(rows, 2, 500)} ${clamp(cols, 10, 1000)}\n`);
}

/** 셸을 끝낸다 — 입력을 닫으면 다리가 세션에 HUP 을 보낸다. 3초 안에 안 끝나면 죽인다. */
export function termKill(id: string) {
	const t = T.get(id);
	if (!t?.alive) return;
	t.proc.stdin!.end();
	setTimeout(() => t.alive && t.proc.kill('SIGKILL'), 3000);
}

function clamp(v: number, lo: number, hi: number) {
	return Math.max(lo, Math.min(hi, Math.floor(Number.isFinite(v) ? v : lo)));
}
