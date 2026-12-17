import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { capText, type PreResult } from '#lib/agent-schedule.ts';
import { qwenBase } from './local-agent-paths';
import { targetConfig, targetRepo, type HostCommand } from './target';

/**
 * 샌드박스 밖 명령 — 실행 데몬이 허용 목록의 명령 하나를 돌리고 출력을 돌려준다(왜 = #lib/agent-schedule.ts PreResult 머리말).
 *   부르는 곳 둘: 예약의 «먼저 돌릴 명령»(인자 없음 · local-agent-schedule.ts) · 모델의 «다시 돌리기»(답 끝 ```host-cmd → 턴이 끝난 뒤
 *   local-agent.ts finish · 인자는 parseHostCmdRequest 가 args_re 로 검사한 것만).
 *
 * [WHY 2026-12-17] 사용자 «무인 예약은 모델이 누구든 단단한 경계 안에서» — 모델에게 DB · ssh 를 주지 않고, 사람이 고른 고정 명령만 데몬이 돈다.
 *   - 명령 = 대상 설정(vibe-ai.json host_commands)의 키로만 고른다. 예약 파일에는 «키»만 적히고, 명령 자체는 돌리는 순간 설정에서 다시 읽는다
 *     (예약 파일을 누가 고쳐도 허용 목록 밖 명령은 돌 수 없다 · 설정에서 키를 지우면 그 예약은 실패로 남는다).
 *   - 셸 없이 spawn · cwd = 대상 저장소 main 체크아웃 · 실행 파일은 그 안의 상대 경로(설정 검사 target.ts hostCommandsOf 가 .. · 절대 경로를 막는다).
 *   - 환경은 비우고 넘긴다(HOME · USER · LANG · PATH · TMPDIR · SSH_AUTH_SOCK + 그림 폴더 HOST_CMD_OUT) — 데몬의 VIBE_AI_* 가 명령에 새지 않게. 비밀값(DATABASE_URL 등)은
 *     명령이 스스로 대상 저장소의 설정에서 읽는다(대상의 DB 읽기 스크립트가 그렇다).
 *   - 시간 초과 = 프로세스 묶음째 TERM → 10초 뒤 KILL. 출력은 그때까지의 것 그대로(«끊김»이라고 적는다).
 *   - 전체 출력은 데이터 폴더 qwen-local/schedule-pre/ 에 남긴다(모델은 자른 것만 받는다 · 사람이 본다) — 최근 LOG_KEEP 개.
 */

const LOG_KEEP = 60;
const KILL_GRACE_MS = 10_000;

/* [WHY 2026-12-17] 사용자 «중간중간 스크린샷을 찍어서 표나 그림 같은 내용을 분석하게» — 출력은 글자라 그림이 못 지나간다. 명령에 빈 폴더 하나를
 *   HOST_CMD_OUT 으로 주고, 끝난 뒤 그 폴더의 그림만 검사해 남긴다(데이터 폴더 qwen-local/host-cmd-img/ · 최근 IMG_KEEP 묶음). 모델 쪽으로는
 *   턴을 시작할 때 데몬이 실행 워크트리로 옮긴다(local-agent.ts placeHostImages) — 샌드박스는 넓히지 않는다(모델은 원래 읽던 작업 폴더를 읽는다).
 *   검사: 폴더 바로 아래의 보통 파일(링크 · 하위 폴더 무시) · 확장자와 첫 바이트가 png · jpeg · webp · 장당 IMG_MAX_BYTES · 이름순 IMG_MAX 장. */
export const IMG_MAX = 16;
export const IMG_MAX_BYTES = 4 * 1024 * 1024;
const IMG_KEEP = 60;
const IMG_NAME_RE = /^[\w.-]+\.(png|jpe?g|webp)$/i;

function imageKind(b: Buffer): 'png' | 'jpeg' | 'webp' | null {
	if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
	if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
	return null;
}

/** 명령이 남긴 폴더에서 그림만 고른다 — 통과 못 한 파일은 지우고 «이름: 까닭»으로 돌려준다. 남은 것이 없으면 폴더째 지운다. */
export function collectImages(dir: string): { images: string[]; dropped: string[] } {
	const images: string[] = [];
	const dropped: string[] = [];
	let names: string[] = [];
	try {
		names = fs.readdirSync(dir).sort();
	} catch {
		return { images, dropped };
	}
	for (const n of names) {
		const f = path.join(dir, n);
		const st = fs.lstatSync(f);
		let why = '';
		if (!st.isFile()) why = st.isSymbolicLink() ? '링크' : '파일이 아님';
		else if (!IMG_NAME_RE.test(n)) why = '그림 이름(png · jpg · webp)이 아님';
		else if (st.size > IMG_MAX_BYTES) why = `${Math.round(st.size / 1024)}KB > ${IMG_MAX_BYTES / 1024 / 1024}MB`;
		else if (images.length >= IMG_MAX) why = `${IMG_MAX}장 넘음`;
		else {
			const fd = fs.openSync(f, 'r');
			const head = Buffer.alloc(12);
			fs.readSync(fd, head, 0, 12, 0);
			fs.closeSync(fd);
			const k = imageKind(head);
			const ext = n.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg');
			if (k !== ext) why = '내용이 확장자와 다름';
		}
		if (why) {
			dropped.push(`${n}: ${why}`);
			fs.rmSync(f, { recursive: true, force: true });
		} else images.push(f);
	}
	if (!images.length) fs.rmSync(dir, { recursive: true, force: true });
	return { images, dropped };
}

function imageDir(t: string, key: string): string {
	const base = path.join(qwenBase(t), 'host-cmd-img');
	fs.mkdirSync(base, { recursive: true });
	const old = fs.readdirSync(base).sort();
	for (const x of old.slice(0, Math.max(0, old.length - IMG_KEEP + 1))) fs.rmSync(path.join(base, x), { recursive: true, force: true });
	const dir = path.join(base, `${new Date().toISOString().replace(/[:.]/g, '-')}-${key}`);
	fs.mkdirSync(dir);
	return dir;
}

/** 그림 묶음 자리(데이터 폴더) 안의 그림인가 — 실행 기록에서 다시 읽은 경로를 옮기기 전에 본다. */
export function isHostImage(t: string, f: string): boolean {
	const base = path.join(qwenBase(t), 'host-cmd-img') + path.sep;
	const rel = path.relative(base, f);
	return f.startsWith(base) && rel.split(path.sep).length === 2 && !rel.includes('..') && IMG_NAME_RE.test(path.basename(f));
}

/** 그 대상의 허용 목록 — 화면의 고름 칸 · 만들기 검사 · 모델 안내가 쓴다. */
export function hostCommands(t: string): { key: string; label: string; cmd: string; model: boolean; args_re?: string }[] {
	return Object.entries(targetConfig(t).host_commands).map(([key, c]) => ({
		key,
		label: c.label,
		cmd: c.cmd.join(' '),
		model: c.model,
		...(c.args_re ? { args_re: c.args_re } : {})
	}));
}

function cleanEnv(): NodeJS.ProcessEnv {
	const e = process.env;
	const home = e.HOME || os.homedir();
	// 데몬은 env -i 로 뜬다(bin/deploy-agentd) — 대상 스크립트가 흔히 부르는 bun · brew 도구가 PATH 에 없을 수 있다.
	const extra = [path.join(home, '.bun/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
	const PATH = [...extra, ...(e.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin').split(':')].filter((p, i, a) => p && a.indexOf(p) === i).join(':');
	return {
		HOME: home,
		USER: e.USER ?? os.userInfo().username,
		LOGNAME: e.LOGNAME ?? os.userInfo().username,
		LANG: e.LANG || 'en_US.UTF-8',
		TMPDIR: e.TMPDIR || os.tmpdir(),
		PATH,
		...(e.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: e.SSH_AUTH_SOCK } : {})
	};
}

function saveLog(t: string, key: string, body: string): string | undefined {
	try {
		const dir = path.join(qwenBase(t), 'schedule-pre');
		fs.mkdirSync(dir, { recursive: true });
		const stamp = new Date().toISOString().replace(/[:.]/g, '-');
		const f = path.join(dir, `${stamp}-${key}.log`);
		fs.writeFileSync(f, body);
		const old = fs.readdirSync(dir).filter((x) => x.endsWith('.log')).sort();
		for (const x of old.slice(0, Math.max(0, old.length - LOG_KEEP))) fs.rmSync(path.join(dir, x), { force: true });
		return f;
	} catch (e) {
		console.error('[host-cmd] 명령의 기록을 못 남겼다:', (e as Error).message);
		return undefined;
	}
}

/** 명령이 남긴 그림(데이터 폴더 host-cmd-img/)을 실행 워크트리 `.cache/host-cmd/<묶음>/` 로 복사하고 작업 폴더 기준 경로를 돌려준다 — 턴을 시작할 때
 *  (local-agent.ts beginTurn). 첨부 그림(saveAttachments)과 같은 자리 원칙: 샌드박스가 읽는 작업 폴더 안 · `.cache/` 는 커밋에 안 실린다.
 *  경로는 실행 기록(대기열)에서 다시 읽은 것이라 묶음 자리 밖이면 옮기지 않는다. */
export function placeHostImages(t: string, wt: string, images: string[] = []): string[] {
	const out: string[] = [];
	for (const f of images) {
		if (!isHostImage(t, f) || !fs.existsSync(f)) continue;
		const rel = path.join('.cache', 'host-cmd', path.basename(path.dirname(f)), path.basename(f));
		try {
			fs.mkdirSync(path.join(wt, path.dirname(rel)), { recursive: true });
			fs.copyFileSync(f, path.join(wt, rel));
			out.push(rel);
		} catch (e) {
			console.error('[host-cmd] 그림을 작업 폴더로 옮기지 못했다:', (e as Error).message);
		}
	}
	return out;
}

/** 키 하나를 돌린다 — 허용 목록에 없으면 던진다(예약은 «실패»로 남는다). 명령의 종료 코드가 0 이 아니어도 던지지 않는다(감시의 «이상» = 1 도 판독할 데이터다).
 *  extra = 모델이 덧붙인 인자(부르는 쪽이 parseHostCmdRequest 로 이미 검사했다 · 여기서는 설정을 다시 읽어 model · args_re 를 한 번 더 본다). */
export async function runHostCmd(t: string, key: string, extra: string[] = [], why?: 'rerun'): Promise<PreResult> {
	const all0 = targetConfig(t).host_commands;
	const c: HostCommand | undefined = Object.hasOwn(all0, key) ? all0[key] : undefined;
	if (!c) throw new Error(`명령 «${key}» 가 대상 설정(vibe-ai.json host_commands)에 없다 — 허용 목록에서 빠졌다`);
	if (why === 'rerun' && !c.model) throw new Error(`명령 «${key}» 는 모델이 요청할 수 없다(host_commands.${key}.model)`);
	if (extra.length && !(c.args_re && new RegExp(`^(?:${c.args_re})$`).test(extra.join(' '))))
		throw new Error(`명령 «${key}» 의 인자가 허용 모양이 아니다: ${extra.join(' ')}`);
	const repo = targetRepo(t);
	const exe = path.join(repo, c.cmd[0]);
	if (!exe.startsWith(repo + path.sep) || !fs.existsSync(exe)) throw new Error(`명령의 실행 파일이 없다: ${c.cmd[0]}`);
	const out = imageDir(t, key);
	const t0 = Date.now();
	const chunks: Buffer[] = [];
	let timedOut = false;
	const code = await new Promise<number | null>((resolve, reject) => {
		const child = spawn(exe, [...c.cmd.slice(1), ...extra], { cwd: repo, env: { ...cleanEnv(), HOST_CMD_OUT: out }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
		child.stdout.on('data', (d: Buffer) => chunks.push(d));
		child.stderr.on('data', (d: Buffer) => chunks.push(d));
		const kill = (sig: NodeJS.Signals) => {
			try {
				process.kill(-child.pid!, sig);
			} catch {
				/* 이미 끝났다 */
			}
		};
		let hard: ReturnType<typeof setTimeout> | undefined;
		const soft = setTimeout(() => {
			timedOut = true;
			kill('SIGTERM');
			hard = setTimeout(() => kill('SIGKILL'), KILL_GRACE_MS);
		}, c.timeout_s * 1000);
		child.on('error', (e) => {
			clearTimeout(soft);
			reject(new Error(`명령을 띄우지 못했다(${c.cmd[0]}): ${e.message}`));
		});
		child.on('close', (n) => {
			clearTimeout(soft);
			if (hard) clearTimeout(hard);
			resolve(n);
		});
	});
	const all = Buffer.concat(chunks).toString('utf8');
	const ms = Date.now() - t0;
	const cmd = [...c.cmd, ...extra].join(' ');
	const log = saveLog(t, key, `$ ${cmd}\n# cwd ${repo} · ${timedOut ? '시간 초과' : `종료 ${code}`} · ${Math.round(ms / 1000)}초\n\n${all}`);
	const { text } = capText(all, c.max_bytes);
	const { images, dropped } = collectImages(out);
	return {
		key,
		cmd,
		code: timedOut ? null : code,
		timedOut,
		ms,
		bytes: Buffer.byteLength(all),
		text,
		log,
		...(why ? { why } : {}),
		...(images.length ? { images } : {}),
		...(dropped.length ? { imagesDropped: dropped } : {})
	};
}
