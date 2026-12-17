#!/usr/bin/env bun
// [WHY 2026-12-07] 로컬 모델(bin/qwen-local) 샌드박스는 루프백 TCP connect 를 막는다(EPERM 실측) — 유닉스 소켓만 열 수 있다.
//   그래서 샌드박스 밖에서 «소켓 → 로컬 시험 PG 컨테이너(127.0.0.1:54322)» 를 그대로 잇는다. 바이트만 옮긴다(인증·SQL 은 PG 가).
//   끝은 로컬 docker 컨테이너뿐 — 프로덕션 DB 로 가는 길은 없다(그건 읽기 전용 db-ro-broker 하나).
// 사용: bun relay/pg-sock-forward.mjs <소켓 경로>     (예: /private/tmp/ql-pg-ab12/.s.PGSQL.5432)
//   ready 한 줄을 찍는다 · 부모가 죽거나 SIGTERM 이면 소켓을 지우고 끝난다.
import fs from 'node:fs';
import net from 'node:net';

const SOCK = process.argv[2];
if (!SOCK || !SOCK.startsWith('/private/tmp/ql-pg-')) { console.error('사용: pg-sock-forward.mjs /private/tmp/ql-pg-*/.s.PGSQL.5432'); process.exit(2); }
const parent = process.ppid;

const server = net.createServer((c) => {
  const up = net.connect(54322, '127.0.0.1');
  c.pipe(up); up.pipe(c);
  const close = () => { c.destroy(); up.destroy(); };
  c.on('error', close); up.on('error', close); c.on('close', close); up.on('close', close);
});
const bye = () => { try { fs.unlinkSync(SOCK); } catch {} process.exit(0); };
server.listen(SOCK, () => { fs.chmodSync(SOCK, 0o600); console.log('ready'); });
process.on('SIGTERM', bye); process.on('SIGINT', bye);
setInterval(() => { try { process.kill(parent, 0); } catch { bye(); } }, 2000);
