#!/usr/bin/env bun
// 로컬 모델(bin/qwen-local)용 원격 작업 중계 — 샌드박스 «밖»에서 돈다. 모델은 ssh 를 못 쓰고 이 중계의 «정해진 동사»만 부른다.
// [WHY 2026-12-11] 사용자 설계: Qwen 이 gpu2·gpu1 에서 대상 저장소의 연구 잡을 연속으로 돌리게 하되 일반 셸은 주지 않는다.
//   판정·명령 조립 = 대상의 remote-op-core.mjs(순수 · 오프라인 시험 remote-op-core.test.mjs). 이 파일은 소켓·ssh 실행·기록·수명만 맡는다.
//   db-ro-broker.mjs 와 같은 모양: 토큰 경로 · 유닉스 소켓(0600) · 부모가 죽으면 같이 죽음 · 호출마다 remote.jsonl 한 줄.
// 출력: 첫 줄 = ready. 환경: REMOTE_OP_BROKER_TOKEN · REMOTE_OP_BROKER_SOCKET · REMOTE_OP_GIT_DIR(푸시할 작업 폴더) · REMOTE_OP_GUARD_URL(Granite 터널).
// 요청 = POST /<토큰> · 본문 = 인자들을 NUL 로 이은 것(첫 인자 = 동사). 응답 200 = 받아들임(실패하면 끝에 `[exit N]`), 422 = 거부.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { judge } from './lib/remote-op-granite.mjs';
import { loadPolicy as loadPolicyFile } from './lib/local-llm-policy.mjs';

// [WHY 2026-12-11] vibe-ai 로 떼어 냄 — 이 파일은 «틀»(소켓·ssh 실행·기록·수명)만. 동사 정의(판정·명령 조립)는 대상마다 다르다 ⇒
//   대상 설정 relays.remote_op.core 의 모듈(REMOTE_OP_CORE · 예 ~/.config/vibe-ai/targets/<대상>/.local_llm/remote-op-core.mjs)을 싣는다.
//   정책 = REMOTE_OP_POLICY(대상 설정 settings.json) · 읽기 파일 기준 = REMOTE_OP_TARGET(대상 저장소 main 체크아웃) · 기록 = REMOTE_OP_DATA.
//   셋 다 실행기(bin/lib/qwen-relays.sh)가 샌드박스 밖에서 준다 — 모델의 워크트리 사본이 아니다.
for (const k of ['REMOTE_OP_CORE', 'REMOTE_OP_POLICY', 'REMOTE_OP_TARGET', 'REMOTE_OP_DATA'])
  if (!process.env[k]) { console.error(`${k} 없음`); process.exit(2); }
const { handle } = await import(pathToFileURL(path.resolve(process.env.REMOTE_OP_CORE)).href);
const loadPolicy = () => loadPolicyFile(process.env.REMOTE_OP_POLICY);
const ROOT = path.resolve(process.env.REMOTE_OP_TARGET);
const TOKEN = process.env.REMOTE_OP_BROKER_TOKEN;
const SOCK = process.env.REMOTE_OP_BROKER_SOCKET;
const RUN = process.env.QWEN_LOCAL_RUN_ID || null;
const GUARD_URL = process.env.REMOTE_OP_GUARD_URL || 'http://127.0.0.1:18434';
if (!TOKEN) { console.error('REMOTE_OP_BROKER_TOKEN 없음'); process.exit(2); }
if (!SOCK) { console.error('REMOTE_OP_BROKER_SOCKET 없음'); process.exit(2); }
const DIR = path.resolve(process.env.REMOTE_OP_DATA);
const LOG = path.join(DIR, 'remote.jsonl');
const STATE = path.join(DIR, 'remote-state.json');
fs.mkdirSync(DIR, { recursive: true });
// [WHY 2026-12-10] 규칙 목록 = 대상 설정 `settings.json`(실행기가 준 경로 — Qwen 워크트리 사본은 읽지 않는다). 기동 때 한 번 검사해 못 읽으면
//   기동을 거부하고(런처는 «원격 작업 없이 진행»), 요청마다 다시 읽어 중간에 파일이 사라지거나 깨지면 그 요청부터 전부 거부한다(fail-loud · 빈 정책으로 돌지 않는다).
let OUT_CAP = 60_000; // 자식 출력 수집 상한의 기준 — 요청마다 정책 값(remote.limits.out_cap_bytes)으로 갱신
try { OUT_CAP = loadPolicy().remote.outCap; } catch (e) { console.error(e.message); process.exit(2); }
const log = (o) => fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), run: RUN, ...o }) + '\n');

// 상태 파일 = 이 중계가 낸 잡(id·host·tag). 깨졌으면 «빈 상태»로 읽지 않는다(상한·취소 판정의 근거라서) — 던져서 요청을 거부로 만든다.
const state = {
  load() {
    if (!fs.existsSync(STATE)) return { jobs: [] };
    const d = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    if (!d || !Array.isArray(d.jobs)) throw new Error('remote-state.json 형식 오류');
    return d;
  },
  save(d) { const t = `${STATE}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(d)); fs.renameSync(t, STATE); },
};

function exec(argv, { stdin, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    let out = '', timedOut = false, bytes = 0;
    const take = (d) => { if (bytes < OUT_CAP * 2) { out += d.toString(); bytes += d.length; } };
    p.stdout.on('data', take); p.stderr.on('data', take);
    const to = setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(to); resolve({ code: 127, out: `실행 실패: ${e.message}` }); });
    p.on('close', (code) => { clearTimeout(to); resolve({ code: timedOut ? 124 : (code ?? 1), out: timedOut ? out + `\n(시간 초과 ${timeoutMs}ms)` : out }); });
    if (stdin != null) p.stdin.end(stdin); else p.stdin.end();
  });
}

const deps = {
  exec, state,
  env: { gitDir: process.env.REMOTE_OP_GIT_DIR || '' },
  readLocal: (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8'),
  // [WHY 2026-12-12] datasync 원본 판정 — 링크 여부(lstat) · 실제 경로가 대상의 같은 뿌리 아래인지 · 크기(링크는 따라가지 않고 센다).
  localInfo(rel) {
    const p = path.join(ROOT, rel);
    let st; try { st = fs.lstatSync(p); } catch { return { exists: false }; }
    const real = fs.realpathSync(p);
    const rootReal = fs.realpathSync(path.join(ROOT, path.dirname(rel)));
    let bytes = 0;
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else if (e.isFile()) bytes += fs.statSync(q).size; } };
    if (st.isDirectory()) walk(real);
    return { exists: true, isLink: st.isSymbolicLink(), isDir: st.isDirectory(), real, inside: real.startsWith(rootReal + path.sep), bytes };
  },
};

fs.mkdirSync(path.dirname(SOCK), { recursive: true });
try { fs.rmSync(SOCK, { force: true }); } catch {}
Bun.serve({
  unix: SOCK,
  async fetch(req) {
    if (req.method !== 'POST' || new URL(req.url).pathname !== `/${TOKEN}`) return new Response('forbidden\n', { status: 403 });
    const raw = await req.text();
    const argv = raw.split('\0'); if (argv.length && argv[argv.length - 1] === '') argv.pop();
    const t0 = Date.now();
    let r;
    try {
      const policy = loadPolicy(); OUT_CAP = policy.remote.outCap;
      r = await handle(argv, { ...deps, policy, granite: (cmd) => judge(GUARD_URL, cmd, policy.granite) });
    } catch (e) { r = { accepted: false, stage: 'error', reason: String(e.message || e).slice(0, 300), out: `🔴 거부(내부 오류): ${e.message}`, exit: null }; }
    log({ verb: argv[0] ?? null, argv: argv.slice(1).map((a) => a.slice(0, 600)), accepted: r.accepted, stage: r.stage, reason: r.reason, exit: r.exit, ms: Date.now() - t0 });
    return new Response(r.out + '\n', { status: r.accepted ? 200 : 422 });
  },
});
fs.chmodSync(SOCK, 0o600);
console.log('ready');
const ppid = process.ppid;
const bye = () => { try { fs.rmSync(SOCK, { force: true }); } catch {} process.exit(0); };
process.on('SIGTERM', bye);
process.on('SIGINT', bye);
setInterval(() => { try { process.kill(ppid, 0); } catch { bye(); } }, 5000);
