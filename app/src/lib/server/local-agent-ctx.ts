// [WHY 2026-12-10] 사용자 «옛날에 실행된 세션은 컨텍스트가 따로 안 나와» — 컨텍스트 게이지는 서버가 내는 usage 사건(이 기능 이후의 턴)만 읽어서,
//   그 전에 돈 실행과 «서버를 고치기 전에 시작돼 옛 처리기로 도는» 실행은 «—» 였다. 같은 값이 Claude Code 세션 기록
//   (~/.claude/projects/<작업 폴더를 - 로 바꾼 이름>/<sessionId>.jsonl)의 assistant 메시지 usage 에 이미 있다 ⇒ usage 사건이 없을 때만 거기서 읽는다.
//   합 = input + cache_read + cache_creation (local-agent.ts 의 usage 사건과 같은 정의). 사이드체인(서브에이전트) 메시지는 뺀다.
import fs from 'fs';
import os from 'os';
import path from 'path';

/** 세션 기록 본문(jsonl) → 마지막 주 assistant 메시지의 컨텍스트 토큰. 없으면 null. */
export function lastCtxFromTranscript(text: string): number | null {
	const lines = text.split('\n');
	for (let i = lines.length - 1; i >= 0; i--) {
		const l = lines[i];
		if (!l.includes('"usage"')) continue;
		let m: any;
		try {
			m = JSON.parse(l);
		} catch {
			continue; // 잘린 꼬리 한 줄 — 데이터 값의 폴백
		}
		if (m?.type !== 'assistant' || m?.isSidechain) continue;
		const u = m?.message?.usage;
		if (!u) continue;
		const ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
		if (ctx > 0) return ctx;
	}
	return null;
}

/** Claude Code 가 작업 폴더 경로로 프로젝트 폴더 이름을 짓는 규칙(영숫자 밖 = '-'). */
export function transcriptPath(wt: string, sessionId: string, home = os.homedir()): string {
	return path.join(home, '.claude', 'projects', wt.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
}

const cache = new Map<string, { mtime: number; ctx: number | null }>();
const TAIL = 512 * 1024; // 기록 끝 512KB 만 읽는다(수 MB 기록을 목록 갱신마다 통째로 읽지 않는다)

export function transcriptCtx(wt: string | undefined, sessionId: string | undefined): number | null {
	if (!wt || !sessionId) return null;
	const f = transcriptPath(wt, sessionId);
	try {
		const st = fs.statSync(f);
		const hit = cache.get(f);
		if (hit && hit.mtime === st.mtimeMs) return hit.ctx;
		const fd = fs.openSync(f, 'r');
		const len = Math.min(TAIL, st.size);
		const buf = Buffer.alloc(len);
		fs.readSync(fd, buf, 0, len, st.size - len);
		fs.closeSync(fd);
		const ctx = lastCtxFromTranscript(buf.toString('utf8'));
		cache.set(f, { mtime: st.mtimeMs, ctx });
		return ctx;
	} catch {
		return null; // 기록이 없거나 못 읽으면 게이지는 «—» 그대로(표시 값의 폴백 · 제어 흐름 아님)
	}
}
