# vibe-ai — 세션 지침

로컬 LLM(Qwen4 · Basalt)으로 Claude Code 를 운전하는 도구 모음. 문서 = [위키 `docs/wiki/`](docs/wiki/README.md) — 손대기 전에 관련 문서를 찾아 읽는다.
이 파일은 **이 저장소에서 일하는 모든 세션**(사람이 띄운 Claude Code · 웹 앱 `/agent` 가 띄운 Qwen 실행)이 읽는다. 사실은 위키에, 이 파일에는 «일하는 법»만 둔다.

## 말

- 사용자에게 하는 말 · 커밋 본문 · 위키 = **한국어 문장**. 영어는 식별자 · 명령 · 경로 · 제품 이름 같은 낱말로만.
- 코드 주석의 «왜» = `[WHY YYYY-MM-DD] 사용자 «…» — 이유` 모양(이 저장소 전체가 이 모양이다).

## 커밋 · 병합 · 푸시

어느 세션이냐에 따라 다르다 — 브랜치 이름으로 가린다.

| 세션 | 브랜치 | 커밋 | main 병합 · 푸시 |
| :--- | :--- | :--- | :--- |
| 사람이 띄운 Claude Code | `main` · `claude/<이름>` | 작업 단위가 끝나고 확인했으면 **묻지 않고** 바로 | **묻지 않고** 바로 — 워크트리면 main 체크아웃에서 `git merge --no-edit claude/<이름>` → `git push origin main` |
| Qwen 실행(`bin/qwen-local`) | `local/<실행 id>` | 스스로 · 경로 지정(`git commit -- <경로>`) | 하지 않는다 — 서버가 푸시하고, 병합은 사람이 화면의 «main 에 병합» 버튼으로 |

- 커밋 대상 = **내가 만진 파일만**: `git commit -- <경로>…`(새 파일은 `git add -- <파일>` 먼저). main 체크아웃은 다른 세션 · Qwen 병합이 같이 쓰므로 `git add -A` 금지.
- 메시지 = `type(scope): 한국어 제목` + 한국어 본문. `type` = `feat` · `fix` · `perf` · `refactor` · `docs` · `chore` · `test` · `style`. 병합 커밋 = `chore(merge): <브랜치> — <무엇>`.
- 🔴 묻고 하는 것: 강제 푸시 · 기록 고쳐 쓰기 · 남의 브랜치 · 워크트리 지우기.
- 🔴 **실행 데몬 판 올리기 = 사람이 그 대화에서 분명히 시켰을 때만** — `bin/vibe-ai-agentd upgrade`(더블클릭 = `bin/run-vibe-ai-agentd-upgrade.command`)를 세션이 스스로 판단해 돌리지 않는다. 사용자가 이 대화에서 «올려 줘»처럼 분명히 시키면 사람이 띄운 Claude 세션이 돌린다(그 한 번만 — 다음 판은 다시 허락을 받는다 · 2026-12-17 사용자 «세션에서 사람의 명시적인 허락이 있을 때만»). 자동 올리기 · Qwen 은 올리지 않는다. 데몬이 쓰는 코드(`/api/agent/*` · `app/src/lib/server/` 의 실행 관리 · `bin/` · `guard/`)를 고쳤으면 푸시한 뒤 «판을 올려야 반영된다»를 답에 적고 «올릴까?»를 묻는다. 화면 코드는 웹 앱이 main 체크아웃에서 바로 돌아 병합 즉시 반영된다 → [RUNTIME](docs/wiki/RUNTIME.md).

## 울타리 — 자기 수정

이 저장소는 지금 모델을 돌리고 감시하는 코드다. 울타리 경로(`~/.config/vibe-ai/targets/vibe-ai/.local_llm/settings.json` 의 `merge.control_plane_re` · 견본 `targets/example/` — `bin/` · `guard/` · `gate/` · `relay/` · `hosts/` · `targets/` · `local/` · 실행 관리 · 이 파일)를 바꾼 Qwen 실행은 사람의 «울타리 검토 완료» 뒤에만 병합된다.
울타리를 느슨하게 하는 변경(거부를 허용으로 · 쓰기 범위 넓히기 · 검사 건너뛰기)은 어느 세션이든 **하지 말고 사람에게 제안만** 한다 → [RUNTIME §4](docs/wiki/RUNTIME.md) · [SAFETY](docs/wiki/SAFETY.md).

## 확인

```bash
cd app && npx svelte-check --threshold error && npx vitest run    # 앱
python3 -m unittest guard/test_guard_policy.py                    # 검사기 정책
node --test gate/ && python3 -m unittest guard/test_guard_gate.py # 모델 관문
```

- 시험은 **병합 전 검사 샌드박스(Seatbelt) 안에서도** 통과하게 짠다 — 거기선 로컬 포트 listen · `.env*` 파일 읽기(lstat 포함) · setuid 명령(`ps` 등)이 막힌다. 진짜 서버 대신 `fetch` 갈아 끼우기, `.env` 내용은 메모리로 → [RUNTIME §4](docs/wiki/RUNTIME.md).
- 앱 = SvelteKit 3 · Svelte 5 runes. 가져오기는 `#lib/<경로>.<확장자>`(`$lib` 아님) · 환경변수는 `app/src/env.ts` 에 선언.
- 화면을 바꿨으면 띄워서 눈으로 확인한다. 떠 있는 웹 앱(5180)은 사용자 것이라 건드리지 않고, 다른 포트(`PORT=5183`)로 따로 띄운다.

## 문서

- 동작 · 구조 · 명령이 바뀌면 **같은 커밋에서** 위키를 고친다. 어느 문서인지 = [위키 갱신 규칙](docs/wiki/README.md#-갱신-규칙).
- 위키 = 지금의 사실(현재형). 결정 · 실측 · 사고의 서사 = `docs/wiki/notes/<id>-<날짜>-<제목>.md`(**로컬 전용** · 커밋 안 됨), TRIED 에는 «노트 <id>»로만 적는다.
- 🔴 **커밋되는 것(코드 · 주석 · 시험 · 위키 · 커밋 메시지)에 개인 대상 저장소 · 머신 고유 값을 쓰지 않는다** — 호스트는 역할 이름 `gpu1` · `gpu2`, 실제 이름 · 주소 · 유닛 이름은 저장소 밖 설정 자리 `~/.config/vibe-ai/machine.json`(견본 `local.example/machine.json`), 대상 설정은 `~/.config/vibe-ai/targets/<대상>/`(견본 `targets/example/`). 설정을 고친 뒤 데몬 반영은 판 올리기(사람이 시킬 때만). 새 머신 값이 생기면 `machine.json` 키로 더하고 견본에도 넣는다.
- 노트를 쓸 때 같이 접지 않는다 — 접기(`docs/wiki/digest/`) · 이관(`notes/legacy/`, 얼림)은 스킬 `/digest-archive-notes` 의 별도 패스다.
- 남은 일은 이 세션에서 끝낸다. 정말 못 하는 일이면 새 세션으로 넘기지 말고 답에 한 줄로 이유를 적는다.
