# 📚 vibe-ai 위키 — 로컬 LLM 으로 Claude Code 를 운전하고 · 검사하고 · 중계한다

> 맥에서 도는 **로컬 모델 코딩·대화·그림 에이전트** 전부를 모은 위키다. 이 README = 개요 · 구조 · 구성 요소 · 문서 지도.
>
> | 문서 | 답하는 질문 |
> | :--- | :--- |
> | **이 문서(README)** | 무엇이고 · 어느 **구성 요소**로 서나 |
> | [RUNTIME.md](RUNTIME.md) | **어디서 도나** — 웹 앱 · 실행 데몬 · 고정 판 · 대상 여럿 · 자기 수정 |
> | [GATE.md](GATE.md) | **모델 관문** — 모델 호출 · 검사 판정을 gpu1 의 앱 하나로 |
> | [USAGE.md](USAGE.md) | **어떻게 쓰나** — 웹 앱 `/agent`·`/llm`·`/image`·`/video`·`/machines` · CLI · env |
> | [SAFETY.md](SAFETY.md) | 안전 겹이 **무엇을 막나** — 정책 정본 · guard · 중계 · 병합 관문 |
> | [OPERATIONS.md](OPERATIONS.md) | **호스트가 어떻게 도나** — 적재·내림 · 잡 대기열 예산 · 배분 · 맥 예비 · 자주 막히는 곳 |
> | [TRIED.md](TRIED.md) | **시도했던 것**과 결정 |
> | [SKILL.md](SKILL.md) | Qwen 세션에서 **보이는 스킬·슬래시 명령**과 시험 결과 |
> | [digest/](digest/README.md) | 노트를 접은 **장** — 판단 커널 · 실측 · 뒤집힘(고쳐지는 역사 층) · 노트처럼 **로컬 전용** |
> | [notes/](notes/README.md) | 결정·사고의 원본(시간순) — **로컬에만 둔다**(커밋 안 됨 · 개인 대상·머신 이야기가 섞인다) · 접힌 원본은 얼린 `notes/legacy/` |
> | [`CLAUDE.md`](../../CLAUDE.md)(저장소 루트) | 이 저장소에서 **세션이 일하는 법** — 커밋 · 병합 · 푸시 · 울타리 · 확인 · 문서 |
>
> 🕰 **위키 문서는 「지금 어떻게 도나」만 적는다.** 왜 그 모양이 됐나(사고 · 실측 · 뒤집힌 결론)는 로컬 `notes/` 에 있다 — 커밋되는 TRIED 는 결정만 적는다.
> 쌓인 노트는 스킬 `/digest-archive-notes` 가 `digest/` 장으로 접고, 접힌 원본을 `notes/legacy/` 로 얼린다(그때 인용도 digest `[id]` 로 옮긴다).

## 1. 무엇인가

추론은 맥에서 하지 않는다. **GPU 호스트(멀티 GPU 지원) — 역할 이름 `gpu1` · `gpu2` …** 에 NVFP4 로 양자화한 Qwen4-35B-A3B(Basalt)가 systemd 유닛으로 떠 있고,
맥은 그것으로 **Claude Code 를 운전**한다(`bin/qwen-local`). 모델 호출은 gpu1 의 **모델 관문** 하나로 가고([GATE](GATE.md)),
관문은 응답을 넘기면서 Bash 호출마다 검사 점수를 미리 만든다. **막는 일은 맥이 한다** — 명령이 도는 곳이 마지막 문이다.

모델이 일하는 곳은 **대상 저장소**(예: 서비스 저장소 · vibe-ai 자신)다. 이 저장소는 **도구 자리**(실행기 · 검사기 · 중계 · 화면)이고,
대상마다 다른 것(정책 · 동사 · 검사 목록 · 시험 DB · 호스트 예산)은 대상 설정 폴더(`~/.config/vibe-ai/targets/<대상>/.local_llm/` — 견본 `targets/example/`)와 어댑터로 받는다.
머신마다 다른 것(실제 호스트 이름 · ssh 별칭 · WireGuard 주소 · 직결선 주소 · systemd 유닛 접두 · 상태 폴더)은 `~/.config/vibe-ai/machine.json`(견본 `local.example/machine.json`) 하나에 있다 —
코드 · 문서는 역할 이름 `gpu1` · `gpu2` 만 쓰고, 그림 · 표의 주소는 견본 값이다.

## 2. 구조

```mermaid
flowchart LR
  subgraph MAC["맥"]
    WEB["웹 앱 :5180<br/>/agent · /llm · /image · /video · /machines · /wiki"]
    AGENTD["실행 데몬 :5190 — 하나가 모든 대상<br/>대상 A · 대상 B(실행마다 대상을 고름)<br/>고정 판 tool/&lt;커밋&gt;"]
    LAUNCH["qwen-local → Claude Code<br/>env 비움 · Seatbelt 샌드박스"]
    GUARD["guard.py — Bash 검사<br/>확정 거부 → 확정 허용 → 관문 점수"]
    RELAY["샌드박스 밖 중계(유닉스 소켓)<br/>db-ro · remote-op · 시험 DB · agent-bg"]
    MACRELAY["맥 고정 포트 중계<br/>18441~18444"]
    MACLLM["oMLX 예비 :18096"]
  end
  subgraph GPU1["gpu1"]
    GATE["모델 관문 :18450<br/>&lt;유닛 접두&gt;-vibe-gate"]
    BS["Basalt :8091"]
    GR["ollama · Granite :11434"]
    IMG["그림 · 영상 :8093<br/>(ComfyUI 자식 :8188)"]
    SX["SearXNG :8888"]
  end
  subgraph GPU2["gpu2 … — 다른 GPU 호스트"]
    BK["Basalt :8091"]
    JOBQ["잡 대기열"]
  end

  WEB -->|"/api/agent/*"| AGENTD
  AGENTD --> LAUNCH
  LAUNCH --> GUARD
  LAUNCH --> RELAY
  WEB --> MACRELAY
  LAUNCH --> MACRELAY
  GUARD --> MACRELAY
  MACRELAY -->|"WireGuard · 끊기면 ssh"| GATE
  LAUNCH -->|"QWEN_LOCAL_HOST=mac"| MACLLM
  GATE --> BS
  GATE --> GR
  GATE --> IMG
  GATE --> SX
  GATE -->|"직결선(machine.json link)"| BK
  RELAY -->|"ssh · 고정 동사"| JOBQ
```

- **두 프로세스:** 웹 앱(화면 · Chat · 그림 · 머신)은 자유롭게 고치고 다시 띄운다. 모델 실행은 **실행 데몬**이 맡고, 데몬은 체크아웃이 아니라
  **고정 판**(`$VIBE_AI_DATA/tool/<커밋>`)에서 돈다 → [RUNTIME](RUNTIME.md).
- **한 문:** LLM · 검사 모델 · 그림 · 검색이 모두 관문 주소 하나 뒤에 있다. 관문이 안 닿으면 예전 길(서비스마다 ssh 터널 · 직접 Granite)로 내려간다.
- **중계:** 모델은 네트워크가 전부 막혀 있고(localhost 포함), 유닉스 소켓 중계의 클라이언트(`bin/db-ro-agent` · `bin/remote-op-agent` · `bin/agent-bg`)로만 밖에 닿는다.
- **Basalt 와 잡 대기열의 잡은 통합 메모리 하나를 나눠 쓴다** — 배분 규칙은 OPERATIONS.

## 3. 구성 요소

| 이름 | 자리 | 역할 | 정본 |
| :--- | :--- | :--- | :--- |
| Basalt = Qwen4-35B-A3B NVFP4 | gpu1 · gpu2 — 각 127.0.0.1:8091 | 추론 — 코드 · 대화 · 그림 상자 | 인자 `hosts/lib/basalt-args.sh` · 유닛 `hosts/gpu1-services-install` · `hosts/gpu2-llm-install` |
| 미스트랄 5 나노(95B-A7B · MXFP4) | gpu2 — 127.0.0.1:8095(vLLM · 필요할 때 뜬다) | 추론 — 코드 · 대화에서 모델로 고를 때만(gpu2 전용 · 이미지 입력 됨) | 판 · 인자 `hosts/nano/nano-args.sh` · GB10 패치 `hosts/nano/vllm-gb10.patch` · 설치 `hosts/gpu2-nano-install` |
| 모델 관문 | gpu1 — :18450(127.0.0.1 · WireGuard — 견본 10.66.0.2) | 모델 호출 전달 · 호스트 고르기(`/auto`) · 검사 점수 미리 만들기 · 그림·검색 전달 | `gate/vibe-gate.mjs` · 설치 `hosts/gate-install` |
| ollama + Granite Guardian 4.1 8B Q8 | gpu1 — 127.0.0.1:11434 | 검사 모델 — 명령을 거부·확인 기준으로 점수 | 대상 설정 `settings.json` granite 절 · GPU 빌드 = `~/ollama-new` |
| 웹 앱 | 맥 — localhost:5180(`app/` · Vite dev) | 화면 · Chat · 그림 · 영상 · 머신 상태 · 위키(`/wiki` — 이 폴더를 그린다) · 대상 고르기(🎯) | `app/src/routes/` · `app/src/lib/server/llm-backend.ts` · `gate.ts` · `machine.ts` |
| 실행 데몬 | 맥 — 127.0.0.1:5190(하나가 모든 대상 — 실행마다 대상을 고른다) | 실행 띄우기·이어 가기 · 승인 · 백그라운드 소켓 · 검사·병합 | `bin/vibe-ai-agentd` · `app/src/lib/server/local-agent*.ts` |
| qwen-local 실행기 | 맥 — `bin/qwen-local` | Claude Code 기동 — env 비움 · 설정 합성 · 관문 연결 · 중계 소켓 | `bin/qwen-local` 머리말 |
| Seatbelt 샌드박스 | 맥 — `bin/qwen-local-sandbox` | Claude Code 프로세스 자신을 제약 — 쓰기 = 그 실행 폴더만 | 대상 설정 `settings.json` sandbox 절 |
| guard.py | 맥 — `guard/guard.py` | Bash 도구 검사 — 3단 판정 + 승인 카드 + 판정 기록 | 그 파일 + 정책 bash 절 |
| DB 읽기 중계 | 맥 — `/private/tmp/ql-db-*.sock` | 대상 DB SELECT 전용 — 60초 · 500행 · 읽기 전용 역할 | 대상의 `scripts/src/db-ro-broker.mjs` · 클라이언트 `bin/db-ro-agent` |
| 원격 작업 중계 | 맥 — `/private/tmp/ql-rop-*.sock` | gpu1 · gpu2 고정 동사 — 잡 제출 · 로그 · 동기화 · 읽기 exec | `relay/remote-op-broker.mjs` · 동사 = 대상 설정 폴더 옆 `remote-op-core.mjs` · 클라이언트 `bin/remote-op-agent` |
| 시험 DB 중계 | 맥 — docker 컨테이너 | 실행마다 쓰기 가능한 시험 DB — 자격 증명은 안 실음 | `relay/pg-sock-forward.mjs` · `bin/qwen-local-task` |
| 맥 고정 포트 중계 | 맥 — 127.0.0.1:18441~18444 | WireGuard 가 닿으면 그쪽, 아니면 ssh 터널로 | `hosts/mac-relay` |
| 그림 서버 | gpu1 — :8093 · Ming 일꾼 :8094 · ComfyUI :8188(영상 · h3c · 자식) | 그림 — qwen · h3 · ming · h3c(H3-Image + LoRA · ComfyUI) · 영상 — MiniMax-H3 FL2VA(`/video/*` 잡) | `hosts/image/qwen-image-server.py` · `hosts/image-sync` · 영상 설치 `hosts/image/comfy-video-setup.sh` |
| SearXNG | gpu1 — :8888 | 웹 검색 | `hosts/gpu1-services-install` |
| 잡 대기열 | gpu1 · gpu2 | 대상 저장소의 배치 잡 스케줄러 — Basalt 메모리는 규약 밖 몫으로 센다 | 대상 저장소의 것(예 `bin/jobq`) · 예산 = 대상 설정 `host_budget` |
| 맥 예비 호스트 | 맥 — oMLX :18096 | GPU 호스트의 Basalt 가 막혔을 때의 예비 추론 — 명시 선택만 | `hosts/mac-llm` 머리말 |

## 🔧 갱신 규칙

- **위키 문서 = 지금의 사실**(현재형). 날짜 · 「종전엔 …」 · 실측 서사 · 사용자 지시 인용은 로컬 `notes/` 로 보낸다. 커밋되는 문서(위키 · TRIED)에는 개인 대상 · 머신 고유 이름을 쓰지 않는다 — 역할 이름(`gpu1` · `gpu2`) · 「대상 저장소」로.
- **판별자:** 「이 문장을 지우면 다음 사람이 코드를 잘못 고치나?」 — 예면 위키에 남기고, 아니면 노트로.
- **닫힌 구멍은 지운다**(취소선으로 남기지 않는다). 다시 열릴 수 있는 것이면 「…로 닫혀 있다」를 현재형으로 남긴다.
- **차원이 둘 이상이면 표다.** 「A 는 …, B 는 …」가 이어지면 표로 옮긴다.

| 무엇이 바뀌면 | 어느 문서를 고치나 |
| :--- | :--- |
| 새 서비스 · 진입점 · 포트 | 이 문서 §2 그림 · §3 표 — 그리고 해당 하위 문서 |
| 머신 고유 값(호스트 이름 · 주소 · 유닛 이름) | 문서가 아니라 `~/.config/vibe-ai/machine.json` — 새 키면 `local.example/machine.json` 견본에도 |
| 데몬 · 고정 판 · 대상 설정 · 자기 수정 울타리 | RUNTIME |
| 관문 경로 · 토큰 · 판정 규약 | GATE |
| Basalt 인자 · 유닛 · 설치기 · 예산 · 배분 | OPERATIONS — 정본 `hosts/lib/basalt-args.sh` |
| 정책 — tools · bash · granite · remote · sandbox 절 | SAFETY — 정본 `~/.config/vibe-ai/targets/<대상>/.local_llm/settings.json`(견본 `targets/example/`) |
| 중계 동사가 늘거나 바뀌면 | SAFETY + `bin/remote-op-agent` 머리말 |
| 화면 · 버튼 · env | USAGE |
| 새 시도 · 결정 | TRIED 행 — 서사는 노트로 |
| 노트 접기 · 이관 | `digest/<장>.md` · `notes/legacy/` — 절차 = 스킬 `.claude/skills/digest-archive-notes` |
| 세션이 일하는 법(커밋 · 병합 · 확인 순서) | 루트 `CLAUDE.md` — 사실(구조 · 포트 · 정책)은 거기 옮겨 적지 않고 위키를 가리킨다 · 울타리 경로라 Qwen 판은 사람 검토 |
