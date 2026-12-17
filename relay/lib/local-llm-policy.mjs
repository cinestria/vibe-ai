// 로컬 모델(Qwen) 권한 정본 `.local_llm/settings.json` 의 JS 읽기 층 — 원격 작업 중계(remote-op-core·remote-op-granite·remote-op-broker)가 쓴다.
// [WHY 2026-12-10] 규칙 목록(exec 거부·허용 · 동사표 · 상한 · Granite 기준문)이 코드 세 곳에 흩어져 있었다 → 파일 하나.
//   🔴 경로는 실행기가 샌드박스 밖에서 정한다(대상 설정 폴더) — Qwen 워크트리의 사본은 효력이 없다.
//   🔴 fail-loud: 파일 없음·JSON 깨짐·필수 키 없음·정규식 컴파일 실패·빈 목록 = 던진다. 호출자(브로커)는 기동을 거부하거나 모든 요청을 거부한다.
import fs from 'node:fs';
import path from 'node:path';

// [WHY 2026-12-11] vibe-ai 로 떼어 냄 — 정책은 대상 설정 폴더의 settings.json(VIBE_AI_TARGET_CONFIG · 실행기가 샌드박스 밖에서 준다).
//   중계는 REMOTE_OP_POLICY 로 경로를 직접 받는다. 둘 다 없으면 null → loadPolicy 가 던진다(fail-loud).
export const POLICY_PATH = process.env.VIBE_AI_TARGET_CONFIG ? path.join(process.env.VIBE_AI_TARGET_CONFIG, 'settings.json') : null;

const fail = (m) => { throw new Error(`정책 파일 오류(${m})`); };
const need = (o, k, type, where) => {
  const v = o?.[k];
  const ok = type === 'array' ? Array.isArray(v) : type === 'object' ? (v && typeof v === 'object' && !Array.isArray(v)) : typeof v === type;
  if (!ok) fail(`${where}.${k} 가 ${type} 이 아니다`);
  return v;
};
const nonEmpty = (a, where) => { if (!a.length) fail(`${where} 가 비었다 — 빈 목록으로 돌지 않는다`); return a; };
const rx = (row, where) => {
  try { return [new RegExp(need(row, 're', 'string', where), row.flags || ''), need(row, 'why', 'string', where)]; }
  catch (e) { if (e.message.startsWith('정책 파일 오류')) throw e; return fail(`${where} 정규식 컴파일 실패: ${e.message}`); }
};

// → { path, granite, remote }  (granite·remote 는 컴파일된 값)
export function loadPolicy(file = POLICY_PATH) {
  if (!file) throw new Error('정책 파일 오류(경로 없음 — VIBE_AI_TARGET_CONFIG)');
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`정책 파일 오류(${file}): ${e.message}`); }
  try {
    const g = need(raw, 'granite', 'object', 'granite');
    const crit = need(g, 'criteria', 'object', 'granite');
    const pr = need(g, 'prompt', 'object', 'granite');
    const granite = {
      model: need(g, 'model', 'string', 'granite'),
      context: need(g, 'context', 'string', 'granite'),
      criteria: Object.fromEntries(['deny', 'ask', 'write'].map((k) => [k, need(crit, k, 'string', 'granite.criteria')])),
      nothink: need(pr, 'nothink', 'string', 'granite.prompt'),
      scoring: need(pr, 'scoring', 'string', 'granite.prompt'),
      userTurn: need(pr, 'user_turn', 'string', 'granite.prompt'),
      commandMaxChars: need(pr, 'command_max_chars', 'number', 'granite.prompt'),
      options: need(g, 'options', 'object', 'granite'),
      timeoutMs: need(g, 'timeout_s', 'number', 'granite') * 1000,
    };
    granite.crit = (name) => `${granite.context} ${granite.criteria[name]}`;

    const r = need(raw, 'remote', 'object', 'remote');
    const lim = need(r, 'limits', 'object', 'remote');
    const sub = need(r, 'submit', 'object', 'remote');
    const ex = need(r, 'exec', 'object', 'remote');
    const al = need(ex, 'allow', 'object', 'remote.exec');
    const ch = need(al, 'code_hint', 'object', 'remote.exec.allow');
    const prefixes = nonEmpty(need(r, 'branch_prefixes', 'array', 'remote'), 'remote.branch_prefixes');
    if (!prefixes.every((p) => typeof p === 'string' && /^[a-z]+$/.test(p))) fail('remote.branch_prefixes 형식');
    const set = (k, where) => new Set(nonEmpty(need(al, k, 'array', where), `${where}.${k}`));
    const remote = {
      hosts: nonEmpty(need(r, 'hosts', 'array', 'remote'), 'remote.hosts'),
      verbs: new Set(nonEmpty(need(r, 'verbs', 'array', 'remote'), 'remote.verbs')),
      branchRe: new RegExp(`^(${prefixes.join('|')})\\/[A-Za-z0-9._\\/-]{1,80}$`),
      branchPrefixes: prefixes,
      lineage: need(sub, 'lineage', 'string', 'remote.submit'),
      windowEnd: need(sub, 'window_end', 'string', 'remote.submit'),
      memLadder: need(sub, 'mem_ladder_gb', 'number', 'remote.submit'),
      memSolo: need(sub, 'mem_solo_gb', 'number', 'remote.submit'),
      prio: need(sub, 'prio', 'number', 'remote.submit'),
      maxActivePerHost: need(lim, 'max_active_per_host', 'number', 'remote.limits'),
      outCap: need(lim, 'out_cap_bytes', 'number', 'remote.limits'),
      execCapChars: need(lim, 'exec_cap_chars', 'number', 'remote.limits'),
      execRemoteTimeoutS: need(lim, 'exec_remote_timeout_s', 'number', 'remote.limits'),
      timeouts: need(r, 'timeouts_ms', 'object', 'remote'),
      execDeny: nonEmpty(need(ex, 'deny', 'array', 'remote.exec'), 'remote.exec.deny').map((row, i) => rx(row, `remote.exec.deny[${i}]`)),
      execRedirectWhy: need(ex, 'redirect_why', 'string', 'remote.exec'),
      safeFirst: set('safe_first', 'remote.exec.allow'),
      filters: set('filters', 'remote.exec.allow'),
      gitRead: set('git_read', 'remote.exec.allow'),
      codeHint: rx({ re: ch.re, flags: ch.flags, why: 'code_hint' }, 'remote.exec.allow.code_hint')[0],
    };
    if (!Number.isFinite(remote.maxActivePerHost) || remote.maxActivePerHost < 1) fail('remote.limits.max_active_per_host');
    // [WHY 2026-12-12] 사용자 «특정 폴더 조작은 승인 · datasync 와 전용 작업 폴더 둘 다 넣자» — 두 동사는 동사표에 있을 때만 절을 요구한다
    //   (끈 동사의 절이 없다고 중계 전체가 서지 않게). 켰는데 절이 없거나 값이 이상하면 던진다(fail-loud).
    const posNum = (o, k, where) => { const v = need(o, k, 'number', where); if (!Number.isFinite(v) || v <= 0) fail(`${where}.${k} 는 양수`); return v; };
    if (remote.verbs.has('datasync')) {
      const ds = need(r, 'datasync', 'object', 'remote');
      remote.datasync = {
        sourceRoot: need(ds, 'source_root', 'string', 'remote.datasync'),
        remoteRoot: need(ds, 'remote_root', 'string', 'remote.datasync'),
        marker: need(ds, 'marker', 'string', 'remote.datasync'),
        maxGb: posNum(ds, 'max_gb', 'remote.datasync'),
        minFreeGb: posNum(ds, 'min_free_gb', 'remote.datasync'),
      };
      for (const k of ['sourceRoot', 'remoteRoot']) if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(remote.datasync[k]) || remote.datasync[k].includes('..')) fail(`remote.datasync.${k} 형식(홈 기준 상대 경로)`);
      if (!/^\.[A-Za-z0-9._-]+$/.test(remote.datasync.marker)) fail('remote.datasync.marker 형식');
    }
    if (remote.verbs.has('scratch')) {
      const sc = need(r, 'scratch', 'object', 'remote');
      remote.scratch = {
        dir: need(sc, 'dir', 'string', 'remote.scratch'),
        maxGb: posNum(sc, 'max_gb', 'remote.scratch'),
        memGb: posNum(sc, 'mem_gb', 'remote.scratch'),
        cpuPct: posNum(sc, 'cpu_pct', 'remote.scratch'),
        timeoutS: posNum(sc, 'timeout_s', 'remote.scratch'),
        deny: nonEmpty(need(sc, 'deny', 'array', 'remote.scratch'), 'remote.scratch.deny').map((row, i) => rx(row, `remote.scratch.deny[${i}]`)),
      };
      if (!/^[A-Za-z0-9._-]+$/.test(remote.scratch.dir) || remote.scratch.dir.startsWith('.')) fail('remote.scratch.dir 형식(홈 바로 아래 폴더 이름)');
    }
    return { path: file, granite, remote };
  } catch (e) {
    if (e.message.startsWith('정책 파일 오류')) throw e;
    throw new Error(`정책 파일 오류(${file}): ${e.message}`);
  }
}
