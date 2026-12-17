# vibe-ai

**로컬 GPU 서버의 모델(Qwen4-35B-A3B · 멀티 GPU 지원)로 Claude Code 를 운전해, 코딩 에이전트를 대상 저장소에 «맡겨 두고» 안전하게 돌리는 도구.**
코딩 에이전트(Code) 말고도 대화(Chat) · 그림 생성(Image) · 머신 상태(Machines) 화면이 한 웹 앱에 있다.

## 무엇을 하나

| 화면 | 하는 일 |
| :--- | :--- |
| **Code** `/agent` | 지시를 쓰면 로컬 모델이 대상 저장소의 새 워크트리에서 일하고, 턴이 끝나면 서버가 실행 브랜치에 커밋 · 푸시한다. main 병합은 사람이 버튼으로 한다(병합 전 자동 검사). «연속 실행»을 켜면 사이클을 스스로 이어 간다. 위험할 수 있는 명령은 화면에 **승인 카드**로 온다 |
| **Chat** `/llm` | 같은 모델과 대화 · 그림 첨부 · 웹 검색(GPU 상자의 SearXNG) |
| **Image** `/image` | GPU 상자의 그림 모델 셋(qwen · h3 · ming) |
| **Machines** `/machines` | GPU 호스트 · 맥 예비 호스트의 모델 적재 · 메모리 상태 |
| **Wiki** `/wiki` | 이 저장소의 `docs/wiki/` 를 그대로 그린다 |

## 설계에서 눈여겨볼 것

1. **하네스는 Claude Code, 모델만 로컬.** 에이전트 루프 · 도구 · 컨텍스트 압축은 Claude Code 를 그대로 쓰고, 모델 호출만 GPU 상자의 Qwen4 로 돌린다(`bin/qwen-local`).
   하네스를 새로 만들지 않고 «모델을 바꿨을 때 무엇이 깨지나»에 집중했다 → [GATE](docs/wiki/GATE.md).
2. **모델을 믿지 않는 겹.** 모델의 손발(Bash · 파일 편집 · 네트워크)이 모두 맥 위에 있으므로, 새는 길마다 겹을 깔았다 → [SAFETY](docs/wiki/SAFETY.md).

   | 겹 | 요지 |
   | :--- | :--- |
   | 환경 비움 · 설정 고정 | `env -i` — 사용자 셸의 자격 증명이 안 넘어간다 · 모델이 `.claude/settings.json` 을 고쳐도 반영 안 된다 |
   | Seatbelt 샌드박스 | 쓰기 = 그 실행 폴더만 · 네트워크는 허용 목록(패키지 레지스트리)만 · 로컬 포트도 막힘 |
   | 명령 검사 `guard/guard.py` | 확정 거부 → 확정 허용 → 나머지는 검사 모델(Granite Guardian) 점수 → 애매하면 사람 승인 카드 |
   | 중계 | 밖(DB · 원격 상자)에는 유닉스 소켓 중계의 **고정 동사**로만 닿는다 — 임의 ssh 없음 · DB 는 SELECT 만 |
   | 병합 관문 | 모델은 main 에 못 민다 · 병합 전 자동 검사 · 울타리 파일을 고친 실행은 사람의 «울타리 검토 완료» 없이 병합 안 된다 |
3. **자기 수정 울타리.** 모델이 일하는 **대상 저장소**와 이 **도구 저장소**를 갈랐고, 실행 데몬은 체크아웃이 아니라 **고정 판**(커밋 사본)에서 돈다.
   모델이 vibe-ai 자신을 고쳐도(vibe-ai 도 대상의 하나다) 사람이 판을 올리기 전엔 효력이 없다 → [RUNTIME](docs/wiki/RUNTIME.md).
4. **모델 관문 하나.** LLM · 검사 모델 · 그림 · 검색이 GPU 상자의 관문 주소 하나 뒤에 있고, 관문은 응답을 넘기면서 Bash 호출의 검사 점수를 **미리** 만들어 둔다(검사 대기 시간을 숨긴다).
   막는 판단은 관문이 아니라 명령이 실제로 도는 맥이 한다.
5. **대상 설정으로 일반화.** 대상마다 다른 것(정책 · 원격 동사 · 병합 전 검사 목록 · 시험 DB · 호스트 예산)은 대상 설정 폴더 하나로 받는다 — 견본 [`targets/example/`](targets/example/.local_llm/).

## 구조

```mermaid
flowchart LR
  subgraph MAC["맥"]
    WEB["웹 앱 :5180"]
    AGENTD["실행 데몬 :5190<br/>고정 판에서 돈다"]
    CC["Claude Code<br/>Seatbelt 안"]
    GUARD["guard.py<br/>명령 검사 · 승인"]
    RELAY["중계(유닉스 소켓)<br/>고정 동사"]
  end
  subgraph GPU["GPU 호스트(멀티 GPU)"]
    GATE["모델 관문"]
    M1["Qwen4 · Granite · 그림 · 검색 · 잡 대기열"]
  end
  WEB --> AGENTD --> CC
  CC --> GUARD
  CC --> RELAY
  CC -->|"WireGuard"| GATE --> M1
  RELAY -->|"ssh · 고정 동사"| M1
```

포트 · 구성 요소 표까지 있는 자세한 그림은 [위키 입구](docs/wiki/README.md).

## 어디부터 읽으면 좋은가

| 순서 | 읽을 것 | 무엇이 보이나 |
| :--- | :--- | :--- |
| 1 | [`docs/wiki/README.md`](docs/wiki/README.md) | 전체 구조 · 구성 요소 · 문서 지도 |
| 2 | [`docs/wiki/SAFETY.md`](docs/wiki/SAFETY.md) | 겹마다 무엇을 막나 · 우회하면 무엇이 새나 |
| 3 | [`guard/guard.py`](guard/guard.py) · [`targets/example/.local_llm/settings.json`](targets/example/.local_llm/settings.json) | 명령 판정 3단 · 정책 정본 |
| 4 | [`bin/qwen-local`](bin/qwen-local) · [`bin/qwen-local-sandbox`](bin/qwen-local-sandbox) | Claude Code 를 어떻게 띄우고 가두나 |
| 5 | [`app/src/lib/server/local-agent.ts`](app/src/lib/server/local-agent.ts) | 실행 · 턴 · 커밋 · 병합 관리 |
| 6 | [`gate/vibe-gate.mjs`](gate/vibe-gate.mjs) | 모델 관문 · 미리 판정 |
| 7 | [`docs/wiki/TRIED.md`](docs/wiki/TRIED.md) | 시도했다가 버린 것과 결정 |

## 돌려 보기

**시험** — GPU 상자도 설정 자리(`~/.config/vibe-ai/`)도 필요 없다. zip 을 푼 사본(git 저장소가 아닌 것)에서도 돈다.

```bash
npm --prefix app install
npm --prefix app run check                                          # svelte-check
npm --prefix app test                                               # vitest
python3 -m unittest guard/test_guard_policy.py                      # 명령 검사 정책
node --test gate/ && python3 -m unittest guard/test_guard_gate.py   # 모델 관문
```

**실제로 띄우기** — 맥(Seatbelt)과 OpenAI 호환 모델 서버가 필요하다. 모델 서버가 없으면 화면은 뜨지만 Code · Chat 실행은 안 된다.

```bash
cp app/.env.example app/.env                                        # VIBE_AI_TARGET=<대상 저장소> · VIBE_AI_TARGET_CONFIG=targets/<이름>/.local_llm
mkdir -p ~/.config/vibe-ai/targets && cp -R targets/example ~/.config/vibe-ai/targets/my-repo   # 대상 설정 견본 → 고쳐 쓴다
cp local.example/machine.json ~/.config/vibe-ai/machine.json        # 머신(호스트 · ssh · WireGuard · 유닛 이름) → 고쳐 쓴다
bin/vibe-ai-agentd start                                            # 실행 데몬 — 127.0.0.1:5190
npm --prefix app run dev                                            # 웹 앱 — http://localhost:5180
```

Finder 더블클릭도 된다 — `bin/run-vibe-ai-agentd.command`(데몬) · `bin/run-vibe-ai-web.command`(웹 앱).
데몬 판 올리기 = `bin/vibe-ai-agentd upgrade` · 되돌리기 = `rollback`. GPU 상자 쪽 설치기는 `hosts/` → [OPERATIONS](docs/wiki/OPERATIONS.md).

앱 = SvelteKit 3.5 · Svelte 5 · Vite 8 · Vitest 5 · TypeScript 6 · Node 22.17 이상.

## 저장소 안내

| 폴더 | 무엇 |
| :--- | :--- |
| `app/` | 웹 앱 + 실행 데몬(같은 앱을 역할만 바꿔 띄운다) |
| `bin/` | 실행기 `qwen-local` · 샌드박스 · 데몬 · 중계 클라이언트 · 더블클릭 파일 |
| `guard/` | Bash 명령 검사 훅과 그 시험 |
| `gate/` | GPU 상자에서 도는 모델 관문 |
| `relay/` | 샌드박스 밖 중계(원격 동사 · 시험 DB) |
| `hosts/` | GPU 상자 · 맥 쪽 설치기와 서비스(Basalt 인자 · 그림 서버 · 터널) |
| `targets/example/` | 대상 설정 견본 — 정책 · 어댑터 · 보호 경로 |
| `local.example/` | 머신 설정 견본 — GPU 호스트 역할 이름(`gpu1` …)의 실제 값 자리 |
| `docs/wiki/` | 위키 — 지금 어떻게 도나 |
| `CLAUDE.md` | 이 저장소에서 일하는 AI 세션(사람이 띄운 Claude Code · Qwen 실행)의 지침 |

## 한계 · 알고 있는 점

- **환경 전제** — macOS(Seatbelt) · NVIDIA GPU 호스트 · WireGuard. 다른 환경으로 옮기는 설치기는 없다.
- **로컬 모델의 품질이 상한이다** — 안전 겹은 «잘못해도 새지 않게»이지 «잘하게»가 아니다. 긴 작업은 연속 실행 사이클로 쪼개 돌린다.
- **검사가 엄할수록 사람 손이 든다** — 애매한 명령은 승인 카드로 넘어온다. 확정 허용 목록을 넓히는 일은 사람만 한다.
- **문서 · 주석이 한국어** — 식별자 · 명령만 영어다.

## 특히 의견을 듣고 싶은 것

1. 안전 겹 사이에 **빈틈**이 보이는가 — 특히 중계 동사 · 명령 검사 3단 · 병합 관문.
2. «도구 저장소와 대상 저장소를 가르고 고정 판으로 돈다»는 자기 수정 대책이 **과한가, 모자란가**.
3. 구조가 **유지하기에 너무 복잡한가** — 줄일 곳.
4. 위키 · `CLAUDE.md` 가 처음 보는 사람(또는 AI 세션)에게 **읽히는가**.

## 다음 단계

1. **호스트 고르기를 관문으로** — 지금은 맥의 예산 장부(`sched-db`)가 고르고, 관문 `/auto` 는 단순 고르기다.
2. **브라우저 도구** — Playwright MCP 를 샌드박스로 감싸 미리보기 서버 한 포트만 열어 붙인다
   (실측: 포트 하나만 여는 Seatbelt 규칙 동작 · Chrome 은 `--no-sandbox` 로 그 안에서 뜸 · 웹 앱 본체 · 인터넷은 막힘).

## 라이선스

이 저장소의 코드 · 문서 = [MIT](LICENSE).

모델 가중치 · 모델 서버(Basalt) · 그림 모델 코드 · SearXNG 는 이 저장소에 들어 있지 않다 — `hosts/` 의 설치기는 따로 받아 둔 것을 띄울 뿐이다.
그것들은 각자의 라이선스를 따른다(예: Qwen-Image = 비상업 연구 라이선스 · MiniMax-H3-Image = 조건이 붙은 커뮤니티 라이선스 · Ming-Image = MIT). 쓰기 전에 각 배포처의 라이선스를 확인한다.

## 🔧 갱신 규칙

단계가 끝나면 «다음 단계»를 그날의 사실로 고친다. 그 밖의 사실은 위키에 — [위키 갱신 규칙](docs/wiki/README.md#-갱신-규칙).
