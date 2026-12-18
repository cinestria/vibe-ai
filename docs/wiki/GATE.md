# 모델 관문 — 모델 호출과 검사 판정을 gpu1 의 앱 하나로

> **이 문서의 자리**: [README](README.md) 위키의 «모델에 어떻게 닿나». 관문이 내놓은 점수를 맥이 어떻게 해석·집행하나는 [SAFETY](SAFETY.md),
> 관문 뒤의 호스트 운영은 [OPERATIONS](OPERATIONS.md).

## 1. 무엇인가

`gate/vibe-gate.mjs` — Node 표준 라이브러리만 쓰는 앱. gpu1 의 systemd 사용자 서비스 `<유닛 접두>-vibe-gate` 로 돈다(설치 `hosts/gate-install` · 유닛 접두 · 주소 = `~/.config/vibe-ai/machine.json`).
맥의 실행기(Claude Code) · 검사 훅 · 웹 앱은 모델 서버마다 ssh 터널을 열지 않고 **관문 주소 하나**로 간다.

🔑 **판정은 관문이 응답과 함께 만들고, 막는 일은 맥이 한다** — Claude Code auto mode(권한 자동 판정)의 «서버 검토»와 같은 나눔이다.
명령이 실제로 도는 곳(맥)이 마지막 문이고, 판정이 없거나 관문이 응답하지 않으면 맥은 허용 쪽으로 넘기지 않는다.

```text
맥 Claude Code ──/gpu1·/gpu2/v1/messages──▶ 관문(gpu1 :18450) ──▶ Basalt
   │                                             │ 응답을 한 글자도 안 바꾸고 넘기면서 Bash 호출마다 Granite 점수를 미리 만든다
   └─ 검사 훅 guard.py ──GET /v1/guard/verdict/<tool_use_id>──▶ 미리 만든 점수(정책·명령 해시가 둘 다 맞을 때만)
                       └─ 없으면 POST /v1/guard/check · 관문이 안 되면 직접 Granite · 그것도 안 되면 사람에게
```

## 2. 경로 — 관문 뒤

| 관문 경로 | 윗단 | 비고 |
| :--- | :--- | :--- |
| `/<gpu1 경로>/…` | gpu1 Basalt 127.0.0.1:8091 | 경로 이름 = `machine.json` 의 `gate_route`(견본 `gpu1`) |
| `/<gpu2 경로>/…` | gpu2 Basalt `<직결선 주소>`:18091 | gpu2 의 `<유닛 접두>-gate-fwd`(socat)가 직결선에서만 받아 Basalt 로 넘긴다 |
| `/auto/…` | `GATE_AUTO`(두 경로) 중 떠 있고 처리 중인 요청이 가장 적은 곳 | 맥의 예산 장부는 보지 않는다 — 실행기는 장부로 고른 호스트를 이름으로 부른다 |
| `/nano/…` | gpu2 미스트랄 5 나노 `<직결선 주소>`:18097 | `machine.json` 에 `hosts.gpu2.nano` 가 있을 때만 · gpu2 의 `<유닛 접두>-nano-fwd`(socat) → 나노 Basalt 127.0.0.1:8095. `GATE_AUTO` 에는 없다(다른 모델) |
| `/nano-gpu1/…` | gpu1 미스트랄 5 나노 127.0.0.1:8095 | `machine.json` 에 `hosts.gpu1.nano` 가 있을 때만(관문과 같은 상자라 넘김 없음) |
| `/image/…` | 그림 서버 127.0.0.1:8093 | |
| `/searx/…` | SearXNG 127.0.0.1:8888 | |
| `PUT /v1/guard/policy` | — | 검사 정책 등록. 이름 = 바이트의 sha256 |
| `GET /v1/guard/verdict/<id>?wait=ms` | — | 미리 만든 판정. 없으면 잠깐 기다린 뒤 404 |
| `POST /v1/guard/check {policy, cmd}` | — | 바로 판정. 정책을 모르면 409(훅이 PUT 하고 다시 청한다) |
| `GET /health` | — | 인증 없음 · 윗단 상태 · 등록 정책 수 |

- 윗단 상태 = `/health` 가 500 미만이면 «떠 있음».
- 관문은 `authorization` · `x-api-key` · `x-vibe-guard` 를 떼고 윗단에 넘긴다.

## 3. 맥에서 관문에 닿는 길

| 차례 | 주소 | 쓰는 때 |
| :--- | :--- | :--- |
| ① | 맥 중계 `http://127.0.0.1:18444` | 늘 — 중계가 WireGuard(gpu1 WG 주소:18450 · 견본 10.66.0.2) → 끊기면 ssh 터널 18451 로 보낸다 |
| ② | WireGuard 바로 `http://<gpu1 WG 주소>:18450` | 중계가 꺼져 있거나 옛 판일 때 |
| ③ | ssh 터널 `http://127.0.0.1:18451` | 위 둘이 안 될 때 — 웹 앱이 떼어 띄운 터널(웹 앱이 다시 떠도 산다) |

- 실행기(`bin/llm-local`)와 웹 앱(`app/src/lib/server/gate.ts`)이 같은 차례로 고른다. 웹 앱은 고른 길을 30초 기억하고, 실패하면 잊고 다시 고른다.
- 🔴 모델의 Bash 는 TCP 가 전부 막혀 있어(localhost 포함) 관문에 닿지 못한다 — 관문에 말하는 것은 claude 프로세스 자신과 훅 · 웹 앱뿐이다.
- 관문이 안 닿으면 예전 길로 내려간다 — 실행기는 서비스마다 터널, 웹 앱은 서비스마다 ssh 터널, 검사 훅은 직접 Granite.
- `app/.env` 에 서비스 주소(`GPU1_LLM_URL` 등)가 있으면 그 주소가 관문보다 이긴다(배포본용). 맥 개발에서는 주소를 두지 않는다.

## 4. 인증 · 정책

| 항목 | 지금 어떻게 도나 |
| :--- | :--- |
| 토큰 | 맥 `~/.config/vibe-ai/gate-token` · gpu1 `~/.config/vibe-gate/token` — 둘 다 600, 설치 스크립트가 만든다. 없으면 관문을 쓰지 않는다 |
| 토큰 전달(실행기) | `ANTHROPIC_AUTH_TOKEN` = 토큰 · `ANTHROPIC_BASE_URL` = `<관문>/<호스트>` |
| 토큰 전달(훅) | 파일 **경로**를 `QWEN_LOCAL_GATE_CONF` 로 넘긴다. 🔴 Claude Code 는 하위 프로세스 환경에서 이름에 `TOKEN` 이 든 값을 지운다 — 값이나 «TOKEN» 이 든 이름으로 넘기면 훅이 401 을 받는다 |
| 정책 등록 | 실행 시작 때 `guard.py --granite-blob`(granite 절의 바이트)을 PUT 하고, 그 sha256 을 요청 머리 `x-vibe-guard` 로 보낸다(`ANTHROPIC_CUSTOM_HEADERS`) |
| 정책 보관 | 관문은 등록된 정책을 `~/.local/state/vibe-gate/policies/<sha>.json` 에 둔다 — 다시 떠도 미리 판정이 이어진다 |

## 5. 미리 판정

- 관문은 응답(SSE 또는 JSON)을 넘기면서 `tool_use` 블록을 모은다. Bash 호출마다 Granite 두 기준(거부 · 확인)을 함께 부른다(gpu1 ollama 127.0.0.1:11434 ·
  꺼져 있으면 띄운다 · 떠 있는지 확인은 30초 기억).
- 판정 = `{policy, cmd_sha, deny, ask, ms}` — 도구 호출 번호(`tool_use_id`)로 둔다.
- 프롬프트는 guard.py 와 바이트 단위로 같다 — 명령을 코드포인트로 자르고, 파이썬 `json.dumps(ensure_ascii=True)` 를 그대로 흉내 낸다(`pyJsonStr`).
- **훅이 쓰는 조건:** 정책 sha 와 명령 sha 가 둘 다 맞을 때만. 하나라도 다르면 바로 판정을 청한다.
- 점수의 해석(대상 하나면 거부 → 확인 등)과 집행은 맥의 guard.py 가 한다 — SAFETY.

## 6. 운영

| 항목 | 어디 |
| :--- | :--- |
| 켜기 · 다시 띄우기 | gpu1 `systemctl --user restart <유닛 접두>-vibe-gate` · 다시 설치 = `hosts/gate-install` |
| 기록 | gpu1 `~/.local/state/vibe-gate/log.jsonl`(요청 `kind:req` · 판정) · 맥 `guard.jsonl` 의 «Granite(관문 · 미리)» |
| 끄기(예전 길 강제) | `QWEN_LOCAL_GATE=0` |
| 시험 | `node --test gate/` · `python3 -m unittest guard/test_guard_gate.py`(진짜 관문 + 가짜 Basalt · ollama) |
| 속도 | 판정 한 번 0.43~0.44초 — 직접 Granite 와 같다 |

## 🔧 갱신 규칙

형식 = [README 갱신 규칙](README.md#-갱신-규칙). 경로가 늘면 §2 표 · 닿는 길이 바뀌면 §3 · 토큰·정책 규약이 바뀌면 §4.

정본 코드 경로: `gate/vibe-gate.mjs` · `hosts/gate-install` · `hosts/mac-relay` · `bin/llm-local` · `guard/guard.py` · `app/src/lib/server/gate.ts` · `app/src/lib/server/llm-backend.ts` · `local.example/machine.json`
