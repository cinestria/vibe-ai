import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { alive, commandPid, exitCode, groupAlive, killTurnGroup, readLines, spawnDetached, turnFiles } from './local-agent-turn';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'turn-'));
const until = async (f: () => boolean, ms = 5000) => {
	const t0 = Date.now();
	while (!f()) {
		if (Date.now() - t0 > ms) throw new Error('시간 초과');
		await new Promise((r) => setTimeout(r, 30));
	}
};

describe('readLines — 완성된 줄만 · offset 이어 읽기', () => {
	it('덜 쓴 줄은 남기고, flush 면 꼬리도 낸다', () => {
		const f = path.join(tmp(), 'o');
		fs.writeFileSync(f, 'a\nb\nc');
		const r1 = readLines(f, 0);
		expect(r1.lines).toEqual(['a', 'b']);
		expect(r1.offset).toBe(4);
		fs.appendFileSync(f, 'd\ne\n');
		const r2 = readLines(f, r1.offset);
		expect(r2.lines).toEqual(['cd', 'e']);
		expect(readLines(f, r2.offset).lines).toEqual([]);
		fs.appendFileSync(f, 'tail');
		expect(readLines(f, r2.offset, true).lines).toEqual(['tail']);
	});
	it('파일이 없으면 빈 결과', () => {
		expect(readLines('/nonexistent/x', 0)).toEqual({ lines: [], offset: 0 });
	});
});

describe('spawnDetached — 떼어 띄우고 파일로 받기', () => {
	it('출력·pid·exit 코드가 파일에 남는다', async () => {
		const f = turnFiles(tmp(), 'r1');
		const sh = spawnDetached('/bin/sh', ['-c', 'echo one; echo err >&2; echo two; exit 3'], {
			cwd: os.tmpdir(),
			env: process.env,
			files: f
		});
		expect(sh).toBeGreaterThan(0);
		await until(() => exitCode(f) !== undefined);
		expect(exitCode(f)).toBe(3);
		expect(readLines(f.out, 0).lines).toEqual(['one', 'two']);
		expect(readLines(f.err, 0).lines).toEqual(['err']);
		expect(commandPid(f)).toBeGreaterThan(0);
		expect((fs.statSync(f.dir).mode & 0o777).toString(8)).toBe('700');
	});
	it('명령을 죽이면(멈추기) exit 파일에 신호 코드가 남는다', async () => {
		const f = turnFiles(tmp(), 'r2');
		spawnDetached('/bin/sleep', ['30'], {
			cwd: os.tmpdir(),
			env: process.env,
			files: f
		});
		await until(() => commandPid(f) !== undefined);
		const pid = commandPid(f)!;
		expect(alive(pid)).toBe(true);
		process.kill(pid, 'SIGTERM');
		await until(() => exitCode(f) !== undefined);
		expect(exitCode(f)).toBe(143);
	});
	it('감싸개는 새 세션이다 — 부모(이 시험 프로세스)와 프로세스 그룹이 다르다', async () => {
		const f = turnFiles(tmp(), 'r3');
		const sh = spawnDetached('/bin/sleep', ['5'], {
			cwd: os.tmpdir(),
			env: process.env,
			files: f
		});
		await until(() => commandPid(f) !== undefined);
		const { execFileSync } = await import('child_process');
		// [WHY 2026-12-12] 사용자 «Qwen 병합이 샌드박스 문제로 안 된다» — `ps` 는 setuid 라 병합 전 검사(Seatbelt) 안에서 exec 가 EPERM 이었다.
		//   getpgid(2) 는 권한이 필요 없다 ⇒ 같은 값을 샌드박스 안팎 어디서나 읽는다.
		const pgid = (p: number) =>
			Number(
				execFileSync('python3', ['-c', 'import os,sys; print(os.getpgid(int(sys.argv[1])))', String(p)])
					.toString()
					.trim()
			);
		expect(pgid(sh)).toBe(sh);
		expect(pgid(sh)).not.toBe(pgid(process.pid));
		process.kill(commandPid(f)!, 'SIGTERM');
	});
});

// [WHY 2026-12-11] 실측 fo6l — qwen-local(bash)에만 TERM 을 보내면 그 아래 claude 가 살아남았다. 같은 모양: sh 가 자식(sleep)을 기다리며 돈다.
// [WHY 2026-12-12] 배포도 이 길로 띄운다(local-agent.ts followDeploy) — 띄운 프로세스(데몬)가 먼저 죽어도 배포는 끝까지 돌고 exit 파일을 남겨야
//   다시 뜬 데몬이 결과를 이어 받는다. 띄운 쪽을 «먼저 끝나는 자식 node»로 흉내 낸다.
describe('spawnDetached — 띄운 프로세스가 죽어도 끝까지 돈다', () => {
	it('부모 node 가 바로 끝나도 명령은 돌고 out · exit 가 남는다', async () => {
		const dir = tmp();
		const files = turnFiles(dir, 'run.deploy-x');
		const mod = path.resolve(__dirname, 'local-agent-turn.ts');
		const { execFileSync } = await import('child_process');
		// 부모 = 모듈을 불러 spawnDetached 하고 곧바로 끝나는 node(타입 지우기로 .ts 를 그대로 읽는다)
		const code = `import { spawnDetached, turnFiles } from ${JSON.stringify(mod)};
spawnDetached('/bin/sh', ['-c', 'sleep 0.4; echo 배포 끝; exit 3'], { cwd: ${JSON.stringify(dir)}, env: process.env, files: turnFiles(${JSON.stringify(dir)}, 'run.deploy-x') });
process.exit(0);`;
		const f = path.join(dir, 'parent.mts');
		fs.writeFileSync(f, code);
		execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', f], { stdio: 'ignore' });
		expect(exitCode(files)).toBeUndefined(); // 부모는 끝났고 명령은 아직 돈다
		await until(() => exitCode(files) !== undefined);
		expect(exitCode(files)).toBe(3);
		expect(fs.readFileSync(files.out, 'utf8')).toContain('배포 끝');
	});
});

describe('killTurnGroup — 그룹 전체 멈추기', () => {
	const LAUNCHER = 'sleep 30 & echo $! > "$1"; wait';
	it('명령 아래 손자까지 멈추고, 감싸개는 살아남아 exit 를 쓴다', async () => {
		const d = tmp();
		const f = turnFiles(d, 'g1');
		const gc = path.join(d, 'grandchild');
		const sh = spawnDetached('/bin/sh', ['-c', LAUNCHER, 'x', gc], { cwd: os.tmpdir(), env: process.env, files: f });
		await until(() => fs.existsSync(gc) && fs.readFileSync(gc, 'utf8').trim() !== '');
		const grand = Number(fs.readFileSync(gc, 'utf8'));
		expect(alive(grand)).toBe(true);
		killTurnGroup(sh, 2000);
		await until(() => exitCode(f) !== undefined);
		expect(exitCode(f)).toBe(143);
		await until(() => !alive(grand));
		await until(() => !groupAlive(sh));
	});
	it('명령만 죽고 손자가 남으면 groupAlive 가 그것을 본다(예전 방식의 고아)', async () => {
		const d = tmp();
		const f = turnFiles(d, 'g2');
		const gc = path.join(d, 'grandchild');
		const sh = spawnDetached('/bin/sh', ['-c', LAUNCHER, 'x', gc], { cwd: os.tmpdir(), env: process.env, files: f });
		await until(() => fs.existsSync(gc) && fs.readFileSync(gc, 'utf8').trim() !== '');
		const grand = Number(fs.readFileSync(gc, 'utf8'));
		process.kill(commandPid(f)!, 'SIGKILL'); // 실행기만 죽음
		await until(() => exitCode(f) !== undefined);
		expect(alive(grand)).toBe(true);
		expect(groupAlive(sh)).toBe(true); // ⇒ followTurn 은 마무리를 미루고 그룹을 멈춘다
		killTurnGroup(sh, 500);
		await until(() => !groupAlive(sh));
	});
});
