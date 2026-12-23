# 로컬 LLM 운영 — 호스트 · 적재·내림 · 예산 · 예비

> **이 문서의 자리**: [README](README.md) 위키의 «지금 어떻게 도나» — 호스트 쪽 운영.
>
> | 문서 | 답하는 질문 |
> | :--- | :--- |
> | **이 문서** | **어떻게 도나** — 호스트 · 잡 대기열 예산 · 배분 · 맥 예비 · 자주 막히는 곳 |
> | [README.md](README.md) | 셋업이 무엇이고 · 구조 · 구성 요소 |
> | [USAGE.md](USAGE.md) | 어떻게 쓰나 |
> | [SAFETY.md](SAFETY.md) | 안전 겹이 무엇을 막나 |

## 호스트 — gpu1 · gpu2 Basalt

| 항목 | 지금 어떻게 도나 |
| :--- | :--- |
| 서비스 켜기·내리기 | Basalt · 그림 · SearXNG = gpu1 systemd 사용자 유닛 3개(`<유닛>-basalt|image|searxng` · `hosts/gpu1-services-install`) · gpu2 Basalt = `hosts/gpu2-llm-install` — 유닛 이름 = `machine.json` 의 `units` — Restart=always. **ollama(검사 모델)는 평소 내려 둔다** — `bin/llm-local` 이 띄우고, KEEP_ALIVE 5분 뒤 모델은 스스로 내려간다 |
| 판 | Basalt **0.11.0** linux-arm64(`~/basalt/basalt-v0.11.0-linux-arm64` · Qwen4 와 나노가 같은 묶음) — 묶음은 gpu1 에 받고(gpu2 는 설치기가 gpu1 에서 rsync) `release.json` 의 SHA-256 으로 확인한다. 파이썬 환경(`.venv`)은 설치기가 호스트마다 만든다 — 0.8 은 `requirements.txt` 가 없어 `pyproject.toml` 의 고정 의존성을 pip 로 깐다(호스트에 uv 없음). 점검 = `bin/basalt doctor --models-dir ~/basalt-models`. 되돌림 = `basalt-args.sh` 의 판 줄 + 두 설치기. 🔴 `--kv-disk` 는 켜지 않는다 — 0.11.0 은 약 20만 토큰을 읽은 뒤 엔진이 죽는다(basalt 이슈 4161 · 4199) |
| 손으로 올리기 | 설치기 · 직접 보낸 요청(`curl :8091`)은 **예산을 보지 않는다** — 꺼진 호스트에 직접 요청하기 전 MemAvailable ≥ 50GB 를 본다. 모자라면 엔진이 OOM 으로 죽는다(`oom_score_adj 1000` 이라 배치 잡보다 먼저 — 0.8.0 교체 때 gpu2 실측, 백테 둘 RSS ~94GB 중) |
| 문맥 | `--max-context 1048576`(1M) — **상한만 올라간다**: 짧은 작업은 메모리 그대로 |
| KV | `--kv int8` **공용 풀(elastic)** — 세션이 실제로 쓴 만큼만 잡는다(실측 `kv 0.1/6.1GiB elastic slots=4 ceiling=524288`). 네 슬롯이 다 차는 최악은 ~50GiB — 잡 대기열이 규약 밖 실측으로 예산에서 뺀다 |
| 적재·내림 | `--lazy`(첫 요청에 적재) · `--idle-unload 300`(5분 유휴 내림) — 같은 호스트의 배치 잡과 메모리를 나눠 쓴다 |
| 동시성 | `--max-running 4`(4동시 — 166~190 t/s 실측) |
| 그 외 인자 | `--resident-budget-gib 4`(램 쪽 전문가 보충본 상한 — 사용 69.8→50.5GB, 속도 그대로) · `--fit-max-tokens`(맥락 끝 요청을 버리지 않고 max_tokens 를 줄인다) · `--vision dynamic`(이미지 입력) · `--script-filter auto`(프롬프트에 없는 문자 체계 억제) · `--ple-io ram` |

인자 정본 = `hosts/lib/basalt-args.sh` — 모든 호스트가 같은 값으로 뜬다.

## 잡 대기열 예산(실측)

| 항목 | 지금 어떻게 도나 |
| :--- | :--- |
| 규약 밖 몫 | Basalt 가 올라가 있으면 힙+GPU ≈ 44GB — 대상 저장소의 잡 대기열이 비잡 프로세스의 힙+GPU 를 따로 더해 센다(워커·잡 하트비트 10초마다 갱신). 실측(gpu2 · Basalt 올림): 엔진 자식 힙 19.8GB + GPU 22.4GB = 42.2GB ↔ MemAvailable 감소 ~44GB(둘이 겹치지 않는다) |
| 입장 판단 | 배분기는 **모델 자리(예산 − 실행 예약 − 규약 밖) ≥ 50GB** 일 때만 꺼진 호스트를 올리고, 예산을 못 읽으면 올리지 않는다(모른 채 올리면 배치 잡이 죽는다) |
| 에이전트 예약 | `/machines` 의 GPU 호스트 카드마다 **🤖 로컬 에이전트 예약** 스위치 — 켜면 장부 `sched_hosts.agent_reserve_gb` = 50GB(올리기 문턱), 끄면 비운다(`app/src/lib/server/host-budget.ts` `setAgentReserve` · 이 앱이 장부에 쓰는 유일한 칸). 잡 대기열은 규약 밖 몫을 `max(실측, 예약)` 으로 세어 모델이 내려가 있어도 그만큼 비워 두고, 올라가면 실측(Basalt)이 같은 몫을 대신한다(두 번 세지 않는다). 카드의 «여유» = 잡이 보는 여유(예약을 뺀 값) · 막대의 빗금 조각 = 예약 가운데 아직 안 쓰는 몫. 도는 잡은 건드리지 않아 켠 직후엔 «도는 잡이 끝나기를 기다리는 중»이 뜬다. 맥은 없다(맥 예비의 메모리는 규약 밖 실측에 안 잡힌다). 잡 대기열 쪽 = 대상 저장소의 잡 대기열 도구(같은 칸을 손으로 바꾸는 명령도 거기) |
| 읽는 곳 | 대상 설정 `host_budget` — `sched-db`(대기열 DB 의 `sched_hosts` · 주소 = `SCHED_DATABASE_URL` · `SCHED_ENV_FILE` · 대상 `.env`) · `command`(JSON 을 찍는 명령) · `none`. 장부의 호스트 이름은 `machine.json` 의 `sched` 로 역할 이름에 붙는다 |

## 호스트 배분

⓪ 같은 대화의 지난 턴 호스트(닿고 · 올라가 있고 · 대기열 비었으면 바빠도 그곳 — 접두 KV 캐시 때문) →
① 노는 올라간 호스트 → ② 여유 ≥ 50GB 꺼진 호스트 → ③ 덜 바쁜 올라간 호스트. `/agent` 는 턴 동안 호스트를
쥐고, 고정 기록은 실행 데몬 프로세스 메모리(6시간 · 2,000 대화). 수동 `QWEN_LOCAL_HOST` 는 예산을 보지
않는다. 배포본은 `GPU2_LLM_URL` 이 없으면 gpu1 만.

## 실행 폴더 구조

**실행마다 폴더 하나**(사용자 결정 2026-12-10) — 웹 앱 `/agent` 새 실행은 실행이 가진 것을 한 폴더에 모으고
권한도 그 폴더 하나에 준다. 정본 = `app/src/lib/server/local-agent-paths.ts`(`runPaths` · 셸 쪽은
`bin/llm-local`·`bin/llm-local-sandbox`·`bin/llm-local-bg`). 옛 실행(도는 중)은 지금 경로 그대로 유지된다.

| 경로 | 무엇 | 새 실행 | 옛 실행(보존) |
|---|---| :---: | :---: |
| `$VIBE_AI_DATA/qwen-local/sandbox/<id>/` | 실행 폴더(root) | ✓ | — |
| `…/sandbox/<id>/<대상 이름>/` | 작업 폴더 — git 워크트리 · 브랜치 `local/<id>` · Claude Code cwd | ✓ | — |
| `…/sandbox/<id>/tmp/` | TMPDIR(이 실행 전용) | ✓ | — |
| `runs/<id>.bg/` | 백그라운드 작업 로그·종료 코드(`bin/agent-bg`) — 실행 폴더 **밖**: 샌드박스 밖 프로세스(실행기·실행 데몬)가 쓰고 읽는 파일은 모델 쓰기 범위에 두지 않는다 | ✓ | ✓ |
| `$VIBE_AI_DATA/qwen-local/wt/<id>/` | 작업 폴더(옛 레이아웃) | — | ✓ |
| `runs/<id>.json` · `.ndjson` | 실행 정보 · 대화 기록의 산 조각(보관 탭이 읽음 — **폴더를 지워도 남음** · 정리 시 `runs/archive/`로). `.ndjson` 첫 줄 `{"t":"_base","n":K}` = 이 조각 첫 사건의 절대 번호(없으면 0) | ✓ | ✓ |
| `runs/<id>.log/` | 봉인된 대화 기록 — `<from>-<to>.ndjson.zst`(zstd · 원본의 약 1/6) · `carry.ndjson`(봉인 조각의 상태 사건). 턴이 끝나 쉴 때 산 조각이 4MB 를 넘으면 봉인한다 · 서버 메모리에는 산 조각만(`app/src/lib/server/agent-log.ts`) · 정리 시 함께 `runs/archive/`로 | ✓ | ✓ |
| `$VIBE_AI_DATA/qwen-local/.priv/` | 런처 임시 파일(샌드박스 프로필 · 합친 설정 · 중계 기동 출력) — 0700 · 어느 샌드박스의 쓰기 범위에도 없다 | ✓ | ✓ |
| `/private/tmp/ql-*.sock` | 중계 소켓(DB 읽기 · 원격 작업 · 시험 DB · 백그라운드) — macOS 소켓 경로 104자 한도 ⇒ 짧은 경로 유지 | ✓ | ✓ |

| 권한(새 실행) | 주는 곳 |
|---|---|
| 쓰기 = 실행 폴더 전체(작업 폴더 · tmp) | `sandbox.filesystem.allowWrite` += root(`bin/llm-local`) · 터미널·병합 전 검사 = `bin/llm-local-sandbox`(RUNROOT) |
| 읽기·편집 범위 = 실행 폴더 전체 | `--add-dir <root>`(`bin/llm-local`) |
| 읽기 거부 = 다른 실행 폴더(sandbox/<다른 id> · 옛 `wt/`) · 다른 세션의 작업 출력 폴더(`/private/tmp/claude-<uid>` 의 `-Users-*`·`-private-*`·`s` — 이 cwd 의 것은 비움) | `bin/llm-local` 기동 시 열거 → `denyRead` |

🔴 **Bash 도구의 TMPDIR** — Claude Code 가 자기 per-uid 디렉토리(`/tmp/claude-<uid>`)로 덮어쓴다(2.1.286 번들 실측:
자식 env = `CLAUDE_CODE_TMPDIR‖CLAUDE_TMPDIR‖/tmp/claude`). 덮어쓰기 키 `CLAUDE_CODE_TMPDIR` 는 ~30바이트 이하
경로에서만 자식에 적용되(AF_UNIX 소켓 한도 — 더 길면 «child-process $TMPDIR falls back») 실행 폴더 경로(~84바이트)에는
적용되지 않는다 ⇒ `<root>/tmp` 는 claude 자기 프로세스 env 로만 준다(Bash 임시 파일은 여전히 공유 디렉토리).

정리(사이드바 «🧹»)·버리기 = `git worktree remove` 뒤 root 폴더째 삭제(대화 기록은 `runs/` 에 남는다).
CLI `bin/llm-local-task`(`QWEN_LOCAL_RUN_ROOT` 없음)는 옛 레이아웃(`wt/<id>`) 그대로다.

## 맥 ↔ 원격 경로

| 길 | 주소 | 요청 하나 | 쓰는 때 |
|---|---|---|---|
| WireGuard 직접 | 맥 · gpu1 · gpu2 의 WG 주소(`machine.json` — 견본 10.66.0.1 · .2 · .3 · 맥 UDP 51820 받는 쪽) | 0.005초 | 닿으면 늘 |
| ssh 터널(cloudflared) | 127.0.0.1:18091 · 18095 · 18434 | 0.60초(Cloudflare 시애틀 경유) | WireGuard 가 안 닿을 때 |

| 맥 중계 포트(`hosts/mac-relay`) | 대상 | WireGuard 쪽 | 터널 쪽 |
|---|---|---|---|
| 18441 | gpu1 Basalt | gpu1 WG:18091 | 18091 |
| 18442 | gpu2 Basalt | gpu2 WG:18091 | 18095 |
| 18443 | gpu1 Granite(ollama) | gpu1 WG:11434 | 18434 |
| 18444 | 모델 관문([GATE](GATE.md)) | gpu1 WG:18450 | 18451 |

- 모델 · 검사 · 그림 · 검색은 관문(18444) 하나로 간다. 18441~18443 은 관문이 안 될 때의 예전 길이다.
- 원격 서비스는 127.0.0.1 에만 묶여 있어 원격의 `socat` 유닛(`<유닛 접두>-wg-fwd`)이 WireGuard 주소에서 받아 넘긴다.
- 원격은 `wg-quick@<인터페이스>`(`machine.json` 의 `wg.iface`)로 부팅 때 뜬다. 맥은 LaunchDaemon(설치 = 관리자 비밀번호 한 번).
- 세 호스트 모두 유동 IP. 원격 IP 가 바뀌면 WireGuard 가 스스로 따라가고, 맥 IP 가 바뀌면 `hosts/mac-wg sync` 가 원격 Endpoint 를
  고친다(실행 시작 때 자동 · 비밀번호 불필요). 그동안은 중계가 터널로 보낸다.
- `hosts/mac-wg status` = 핸드셰이크 · WireGuard 쪽 포트.

## 미스트랄 5 나노(gpu1 · gpu2)

| 항목 | 지금 어떻게 도나 |
| :--- | :--- |
| 무엇 | Basalt 0.11.0(Qwen4 와 같은 묶음) + 팩 `Mistral-5-Nano-Preview-MXFP4.basalt`(MXFP4 전문가 + MXFP8 투영 · 55.15GiB) — 팩은 무게 `mistralai/NemoChonk-Nano-95B-A7B-Preview`(고정 판 · 63GB)를 묶음과 같은 커밋의 Basalt 소스 변환기(`tools/convert/convert.py` · 배포 묶음엔 없다)로 바꾼 것(약 2분). 판 · 인자 정본 = `hosts/nano/nano-args.sh` · 설치 = `hosts/nano-install <gpu1|gpu2>`(멱등 · 그 상자의 Basalt 설치기 다음 · 설치 폴더 = `machine.json` `hosts.<호스트>.nano` — 이 키가 있는 상자마다 나노가 하나씩 있다 · 하나도 없으면 앱 · 실행기에 나노가 없다). 묶음 판을 올리면 `NANO_BASALT_COMMIT` 도 같이 — 다르면 설치기가 멈춘다 |
| 자리 | 상자마다 127.0.0.1:8095 — 관문 경로 gpu2 = `/nano`(gpu2 의 `<유닛 접두>-nano-fwd` 가 직결선 :18097 에서만 넘긴다) · gpu1 = `/nano-gpu1`(관문과 같은 상자라 바로) · `hosts/gate-install`. 관문이 없거나 관문 `/health` 의 `hosts` 에 그 경로가 없으면(설치 뒤 `hosts/gate-install` 을 아직 안 돌림) 앱 · 실행기 모두 맥 ssh 터널(gpu2 18097 · gpu1 18098)로 간다 |
| 고르기 | 작업 호스트를 정하면 그 상자(나노가 없으면 거절). 자동이면 무게가 올라가 있는 상자(같은 대화가 쓰던 곳 먼저) → 떠 있으나 무게만 내린 상자 → 모델 자리가 가장 넉넉한 상자(앱 `llm-backend` `pickNanoHost`) |
| 켜기 · 내리기 | 유닛 `<유닛>-nano` 는 켜 두지 않는다 — 나노를 고른 첫 요청이 띄운다(앱 `llm-backend` · `bin/llm-local`). 뜨는 데 약 14초(무게 52GiB 4.7초) · 기다림 상한 2분. 15분 동안 요청이 없으면 Basalt 가 무게를 내리고(`--idle-unload 900`), 유휴 타이머 `<유닛>-nano-idle`(1분마다 · `hosts/nano/nano-idle.sh`)가 내려간(`/v1/models` status `unloaded`) 유닛을 끈다. status 는 엔진이 죽어도 `unloaded` 라서, 이 실행분 유닛 기록의 마지막 사건으로 가린다 — 일부러 내림(`model unloaded`)이면 끄고, 엔진이 죽음(`engine reported` · `the engine exited`)이면 서버가 다음 요청에 다시 띄우므로 두되 죽은 채 15분이 지나면 끈다 |
| 메모리 | 무게 52GiB(카드 50.5 · 램 1.5 · 전문가 전부 카드) + KV 공용 풀(대화가 쓴 만큼). 띄우기 전에 그 호스트의 **모델 자리 ≥ 70GB** 를 본다(Basalt 의 50GB 관문과 같은 장부 · 떠서 도는 동안 실측 약 62~64GB, 91만 토큰 읽기 최악에 +14GB) — 모자라면 띄우지 않고 사유를 보인다. 같은 호스트의 Qwen4 가 올라가 있으면 둘이 같이 쓰므로 자리가 모자라기 쉽다. 유닛이 뜨기 직전 리눅스 파일 캐시를 비운다(`ExecStartPre` `hosts/nano/nano-drop-cache.sh` · 암호 없는 sudo · 없으면 경고만) — GB10 의 `cudaMemGetInfo` 가 캐시를 «쓰는 중»으로 세어, 캐시가 많으면 Basalt 가 프롬프트 읽기 작업 자리를 작게 잡고 긴 프롬프트에서 `no room on the card for the prompt path` 로 죽는다(gpu1 · 캐시 54GB · 5.2만 토큰에서 실측) |
| 문맥 · 동시성 | `--max-context 1048576`(1M · 모델 학습 길이 · KV 는 위치당 약 6.4KB 공용 풀이라 쓴 만큼만) · `--max-running 4`(묶어 돈다) · MTP 추측 4토큰(기본) · `--fit-max-tokens` · `--vision dynamic` · 모델 이름 `--alias mistral-5-nano` |
| 실측 | 한 요청 43~64 t/s(0.11 · 글 44 · 대화 48 · 코드 62 · 첫 토큰 0.2초) · 동시 4 합계 106 t/s · 17.9만 토큰 읽기 47초(0.11 · 약 3,800 t/s) · `/v1/messages` 도구 호출 · 생각 블록 정상 · Claude Code 작은 과제 6턴 35초. 긴 문맥(숨긴 암호 찾기 · 0.9 · 2026-12-19): 16.5만 토큰 70초 · 91만 토큰 993초(읽기 평균 917 t/s · 길수록 느려진다) 둘 다 정답, 91만 토큰을 읽는 동안 호스트 메모리 사용 62 → 76GB. 생각 단계 low · high · max(`none` → low · `medium` → high · `xhigh` → max). 2026-12-19 까지는 vLLM 포크 + GB10 패치였다(TRIED) |
| 생각 | 끌 수 없다(low · high · max) — 화면의 «끔» · low · medium → low, high → high(Chat `NANO_EFFORT` · Code `--effort` 같은 표 · 기본 low). 샘플링 = 권장값(temperature 1 · top_p 1 · min_p 0.005 · `llm-chat-run` `modelParams`) |

## 맥 예비 호스트

| 항목 | 지금 어떻게 도나 |
| :--- | :--- |
| 무엇 | `hosts/mac-llm start｜stop｜status` — oMLX 0.8.5(MLX · 전용 Metal 커널 · venv `<state_dir>/omlx/venv`) + MLX Qwen4-35B-A3B 3bit-text(`~/models/mlx/qwen4-35b-a3b`) |
| 자리 | 127.0.0.1:18096 — **터널 없이 직접 붙는다**. 압축 창 64K(65536) |
| 메모리 | oMLX 메모리 상한 17.5GB(`MAC_LLM_MEM_GB`) — 모델 15.0GB(23GB 중 PLE 표 6.7GB 는 SSD 에서 읽음) + KV. 16GB 로는 Claude Code 첫 요청(~2.1만 토큰)이 프리필 가드에 막힌다 |
| 내림 | oMLX `idle_timeout_seconds=600` — 10분 쉬면 모델만 내린다(서버 프로세스는 남음). `stop` 은 서버까지 |
| 실측 | 9천 토큰 프롬프트: 읽기 1,049~1,136 t/s · 생성 48~49 t/s · 맥 메모리 +14~16GB. 맥의 다른 앱이 메모리를 많이 쥐면 상한이 내려가 읽기가 266 t/s 까지 떨어진다 ⇒ **맥에서 무거운 작업과 같이 돌리지 말 것** |
| 고르기 | **명시 선택만**(`QWEN_LOCAL_HOST=mac` · Chat «맥 · 예비(oMLX) · 64K») — 자동 배분은 맥을 고르지 않는다 |
| 프로토콜 | Anthropic `/v1/messages` 를 oMLX 가 직접 받는다(thinking · text 블록 · usage). 모르는 모델 이름(haiku 등)은 기본 모델로(`model_fallback`) |
| 함정 | oMLX 가 프롬프트를 거부하면(400) Claude Code 는 `unrecognized_model` 한 줄만 남긴다 — 원인은 `<state_dir>/mac-llm/server.log` 의 `Preflight rejected` |

## 그림 · 영상

올리기 전 `MemAvailable ≥ need_gb` · 장마다 `≥ 3GB + 1.5GB/MP` — 아니면 503(같은 호스트 배치 잡의 OOM 이 그림 한 장보다
비싸다). 가용이 충분하면 여러 모델이 같이 살고, 모자라면 오래 안 쓴 것부터 내리며, 유휴 내림은 모델마다.
그리기는 한 번에 한 장 — 영상 한 편도 같은 줄이다.

영상(`image:video`) = 그림 서버의 자식 ComfyUI(Ming 일꾼과 같은 모양 · 같은 유닛 cgroup — 유닛을 재시작하면 같이 죽는다).
파일 = Comfy-Org/MiniMax-H3 의 ComfyUI 묶음: 가지친 FL2VA DiT int8_convrot 21GB · Qwen3-VL 텍스트 인코더 nvfp4 15.7GB ·
영상 VAE int8 · 소리 VAE · turbo 8-step LoRA(≈ 42GB). torch = cu130(aarch64). ComfyUI 의 Triton 은 첫 실행에 gcc 로 도우미를
빌드하며 `Python.h` 를 찾는다 ⇒ gpu1 에 `python3.12-dev` 가 있어야 한다(없으면 텍스트 인코더 단계에서 `CalledProcessError`).
실측(2026-12-18): 864×480 · 56프레임 · 18단계 = 100초 · 정점 38GB(가용 111 → 74GB) · turbo 8단계 = 62초 · 띄우기 4초(가중치는 첫 편에 적재).
⚖ MiniMax H3 Community License. 같은 포트(8188)에 다른 ComfyUI 가 떠 있으면 올리기를 거절한다.
같은 ComfyUI 가 그림 `h3c`(H3-Image + LoRA · Comfy-Org/MiniMax-H3-Image 의 DiT 21GB + VAE 1.2GB)도 그린다 — 종류가 바뀌면 `/free` 로 비운다.
실측(2026-12-18): 2048² · 6단계 = 적재 뒤 24초(첫 장 67초). ComfyUI 둘을 따로 띄워 영상 · 그림 가중치를 같이 쥐면 가용이 7GB 까지 떨어졌다 ⇒ 한 프로세스 · 종류 전환 때 비우기.

## 배포본

gpu1 서비스 = Cloudflare Access 뒤(서비스 토큰) · 그림·대화 = R2(env 없으면 디스크) · Code 탭(`/agent`)
= 맥 전용 — main 푸시 = 배포다 · Vercel 실행 300초 한도.

## 자주 막히는 곳

① 관문과 직접 Granite 가 둘 다 안 닿으면 검사 요청이 실패해 「확인」으로 내려온다 → 승인 카드. ② 무인 실행
(`llm-local-task` · 예약)에서 승인 카드 = 누를 사람이 없어 멈춤. ③ Granite `num_ctx` 는 8192 · `OLLAMA_NUM_PARALLEL=2`(두 기준 동시) —
기본값이면 GPU 29GB 를 잡아 Basalt 캐시를 밀는다. ④ ollama GPU 빌드 = `~/ollama-new/bin/ollama` 뿐 —
시스템 설치는 CPU 로 돈다(실측 한 번 7초). ⑤ 원격 호스트에서 `pgrep -f <패턴>` 은 패턴을 담은 ssh 명령
자신에 걸린다(`pkill -f` 도 같다 — 자기 셸을 죽인다). ⑥ 그림 첫 적재 ~3분 + Vercel 300초 → 504. ⑦ 맥에 켜 둔 다른 VPN 앱이 맥의 기본 경로를 잡고 UDP 를 버리면 — 원격 공인 IP 로 가는 길을 유선으로
빼 두지 않으면 WireGuard 핸드셰이크가 안 된다(원격 «보냄 n KiB · 받음 0 B»). 처방 = `sudo route -n add -host <원격 공인 IP>
<유선 게이트웨이>`(재부팅·원격 IP 변경 때 다시) 또는 그 VPN 앱의 제외 목록에 그 IP.

## 🔧 갱신 규칙

형식 = [README 갱신 규칙](README.md#-갱신-규칙)

| 무엇이 바뀌면 | 어느 절을 고치나 |
| :--- | :--- |
| Basalt 인자 · 유닛 · 설치기 | 호스트 절 — 정본 `hosts/lib/basalt-args.sh` |
| 잡 대기열 예산 읽기 | 잡 대기열 예산 절 — `app/src/lib/server/host-budget.ts` |
| 호스트 배분 규칙 | 호스트 배분 절 — `app/src/lib/server/llm-backend.ts` |
| 호스트 이름 · 주소 · 유닛 이름 | 문서가 아니라 `~/.config/vibe-ai/machine.json`(견본 `local.example/machine.json`) |
| 관문 포트 · 길 | 맥 ↔ 원격 경로 절 + GATE |
| 맥 예비(인자 · 유휴 · 실측) | 맥 예비 호스트 절 — `hosts/mac-llm` 머리말 |
| 나노(판 · 인자 · 패치 · 유휴) | 미스트랄 5 나노 절 — 정본 `hosts/nano/nano-args.sh` |
| 그림 · 영상 · 배포본 운영 | 그림 · 영상 · 배포본 절 |
| 실행 폴더 구조(sandbox/<id> · 권한) | 실행 폴더 구조 절 — `app/src/lib/server/local-agent-paths.ts` |

정본 코드 경로: `hosts/lib/basalt-args.sh` · `hosts/gpu1-services-install` · `hosts/gpu2-llm-install` ·
`hosts/nano-install` · `hosts/nano/` · `hosts/mac-llm` · `hosts/mac-wg` · `bin/llm-local` · `app/src/lib/server/host-budget.ts` ·
`app/src/lib/server/llm-backend.ts` · `app/src/lib/server/machine.ts` · `app/src/lib/server/local-agent-paths.ts`
