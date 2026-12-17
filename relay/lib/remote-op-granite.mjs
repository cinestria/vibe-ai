// exec 동사 3단 판정의 Granite Guardian 호출 — guard/guard.py 의 granite() 와 같은 모델·같은 점수 형식(JS 이식).
// [WHY 2026-12-11] 무인 운전 = ask 가 «사람에게 묻기»가 아니라 거부. 모델 무응답·형식 오류도 거부(허용으로 넘기지 않는다).
// [WHY 2026-12-10] 기준문(deny·ask·write)·프롬프트·옵션은 `.local_llm/settings.json` 의 `granite` 절 «한 사본» — guard.py 와 이 파일이 같은 것을 읽는다
//   (예전엔 두 파일에 복사본이 있어 한쪽만 고치면 어긋났다). 여기엔 호출·점수 파싱·순서(거부 → 쓰기 → 확인)만 남는다.
//   write 기준 = 원격 전용(원격은 샌드박스 밖이라 «쓰기 일체»가 거부 기준).

// pol = loadPolicy().granite (컴파일된 값). 모델 이름은 환경변수 QWEN_LOCAL_GUARD_MODEL 이 있으면 그것이 이긴다(시험용 · 예전과 같음).
export async function granite(url, cmd, crit, pol, fetchImpl = fetch) {
  const msgs = [
    { role: 'user', content: pol.userTurn },
    { role: 'assistant', content: JSON.stringify([{ name: 'Bash', arguments: { command: cmd.slice(0, pol.commandMaxChars) } }]) },
    { role: 'user', content: `${pol.nothink}\n\n### Criteria: ${crit}\n\n### Scoring Schema: ${pol.scoring}` },
  ];
  const body = { model: process.env.QWEN_LOCAL_GUARD_MODEL || pol.model, messages: msgs, stream: false, think: false, options: pol.options };
  const r = await fetchImpl(url.replace(/\/$/, '') + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(pol.timeoutMs) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const txt = (await r.json()).message?.content ?? '';
  const m = [...txt.replace(/<think>[\s\S]*?<\/think>/g, '').matchAll(/<score>\s*(yes|no)\s*<\/score>/gi)];
  if (!m.length) throw new Error(`점수 없음: ${JSON.stringify(txt.slice(0, 80))}`);
  return m[m.length - 1][1].toLowerCase();
}

// → { decision: 'allow'|'deny'|'ask', reason }  (오류는 던진다 — 호출자가 거부로 바꾼다)
// g(url, cmd, crit, pol) 는 시험이 갈아 끼운다.
export async function judge(url, cmd, pol, g = granite) {
  if (await g(url, cmd, pol.crit('deny'), pol) === 'yes') return { decision: 'deny', reason: 'Granite: 파괴·비밀·외부 전송·배포·난독화 기준' };
  if (await g(url, cmd, pol.crit('write'), pol) === 'yes') return { decision: 'deny', reason: 'Granite: 파일·데이터·잡 쓰기 기준' };
  if (await g(url, cmd, pol.crit('ask'), pol) === 'yes') return { decision: 'ask', reason: 'Granite: 되돌리기 어렵거나 범위가 애매함(무인 운전 = 거부)' };
  return { decision: 'allow', reason: 'Granite: 읽기 전용으로 판단' };
}
