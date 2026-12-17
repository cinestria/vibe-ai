# 어디서 도나 — 웹 앱 · 실행 데몬 · 고정 판 · 대상 여럿

> **이 문서의 자리**: [README](README.md) 위키의 «프로세스와 폴더» — 무엇이 어느 프로세스에서, 어느 판의 코드로, 어느 대상에 대해 도나.
> 모델 호출 길은 [GATE](GATE.md), 화면 사용법은 [USAGE](USAGE.md).

## 1. 두 프로세스 — 웹 앱과 실행 데몬

모델 실행은 웹 앱과 따로 돈다 — 웹 앱은 자유롭게 고치고 다시 띄워도 도는 실행이 끊기지 않는다.

| | 실행 데몬 `bin/vibe-ai-agentd` | 웹 앱 |
| :--- | :--- | :--- |
| 주소 | 127.0.0.1:5190(`VIBE_AI_AGENTD_PORT`) — 하나가 모든 대상을 맡는다(§3) | localhost:5180 |
| 맡는 것 | `/api/agent/*` 만 — 실행 띄우기·이어 가기 · 승인(검사 훅이 여기로 부른다) · 백그라운드 소켓 · 터미널 · 검사·병합 · 예약 작업 시계 — Code · Chat 둘 다(30초마다 · USAGE «예약 작업» · Chat 예약은 답 받기도 여기서) | 화면 · Chat · 그림 · 머신 상태 · `/api/agent/*` 는 데몬으로 넘김(`app/src/lib/server/agentd.ts`) |
| 코드 | 고정 판 `$VIBE_AI_DATA/tool/<커밋>`(§2) | 소스 체크아웃 그대로(Vite dev · 고치면 바로 반영) |
| 더블클릭 | `bin/run-vibe-ai-agentd.command` — 데몬 하나를 띄운다 · `bin/run-vibe-ai-agentd-upgrade.command` — 판을 main 으로 올린다 | `bin/run-vibe-ai-web.command` — 웹 앱만 띄우고 `/agent` 를 연다 |
| 켜고 끄기 | `bin/vibe-ai-agentd start · stop · restart · status` · 기록 `$VIBE_AI_DATA/agentd/log` | 터미널에서 Ctrl+C |

- 데몬은 같은 앱(`app/`)을 `VIBE_AI_ROLE=agentd` 로 띄운 것이다. 새 세션(setsid)으로 떠서 띄운 터미널 창을 닫아도 산다.
- 웹 앱은 `VIBE_AI_AGENTD_URL`(더블클릭 파일이 지어 준다)이 있을 때만 넘긴다 — 없으면 한 프로세스로 돈다.
- **모델 턴은 데몬에서도 떼어 띄운다**(`local-agent-turn.ts` — 새 세션 · 출력은 `runs/<id>.turn/` 파일). 데몬을 다시 띄워도 턴은 살고,
  다시 뜬 데몬이 읽던 자리부터 이어 읽어 마무리(커밋 · 푸시 · 다음 사이클)한다.
- **턴이 끝난 기준 = 그 턴의 프로세스 그룹이 모두 사라짐.** 실행기가 끝났는데 claude 나 중계가 남아 있으면 먼저 그룹째 내린다.
  멈추기 버튼도 그룹째(TERM → 5초 뒤 KILL). 데몬이 다시 뜰 때도 그룹이 살아 있는지로 «도는 턴»을 가린다.
- 한 데이터 폴더(대상마다 하나 — §3)의 실행은 한 프로세스만 맡는다(`qwen-local/.priv/agent-owner`) — 데몬과 «주소 없이 뜬 웹 앱»이 함께 돌면 뒤에 온 쪽은 실행을 거부한다.
- **데몬은 아무 때나 다시 띄워도 된다** — 도는 턴은 이어 붙고, 승인도 끊기지 않는다. 검사 훅은 데몬에 못 닿으면 120초 동안 다시 청하고,
  다시 뜬 데몬이 기다리던 승인을 모르면 같은 id 로 다시 건다(화면의 카드가 그대로 살아난다 · `guard.py` wait_approval).
  다시 뜬 직후 1~2초 안에 카드를 누르면 «잠시 뒤 다시»가 뜬다. 턴을 시작할 때의 판(§2)이 이 기능 전의 판이면 예전대로 그 몇 초의 승인은 거부된다.

## 2. 고정 판 — 데몬은 체크아웃이 아니라 고정한 사본에서 돈다

데몬 · 실행기 · 검사기 · 중계 · 샌드박스 규칙 · 대상 정책(상대 경로면)은 `$VIBE_AI_DATA/tool/<커밋>`(git archive 사본)에서 읽는다 —
main 에 무엇이 병합돼도 도는 데몬은 그대로다.

| 명령 | 하는 일 |
| :--- | :--- |
| `bin/vibe-ai-agentd upgrade [커밋]` | 그 커밋(기본 main)으로 판을 만들고 바꾼 뒤, 떠 있으면 다시 띄운다(도는 턴은 산다) · 더블클릭 = `bin/run-vibe-ai-agentd-upgrade.command`(지금 판 · 반영될 커밋을 보여 주고 «y» 를 받아야 main 으로 올린다) |
| `bin/deploy-agentd [--dry-run]` | 같은 판 올리기를 Code 탭 «배포» 카드로 — vibe-ai 대상의 Qwen 이 ```` ```deploy ```` 로 제안하고 사람이 누른다. origin/main 판으로 · 실행에 병합 전 커밋이 있으면 거부 · 떼어 낸 세션에서 2초 뒤 시작(기록 `~/.local/share/vibe-ai/agentd/deploy.log`) |
| `bin/vibe-ai-agentd rollback` | 직전 판으로 되돌린다 |
| `bin/vibe-ai-agentd version` | 도는 판 · 직전 판 · main 이 몇 커밋 앞섰나 |

- 판 올리기·되돌리기는 **사람이 정한다** — 사람이 직접 하거나, 사람이 대화에서 분명히 시킨 Claude 세션이 그 한 번 돌린다(Qwen · 자동 올리기 없음). 소스 체크아웃의 스크립트로만(고정 판 안의 스크립트는 거부). 처음 `start` 때 판이 없으면 main 으로 만든다.
- 판 폴더에는 표식 `.vibe-ai-pinned`(`sha` · `source` = 원본 체크아웃 · `at`)가 있다. 검사기는 이것으로 중계 클라이언트의 «믿는 자리»를 가린다(SAFETY).
- 고정 판 폴더는 모델 샌드박스의 쓰기 범위 밖이다(실행 폴더 · 임시 · 캐시만 쓰기 — `bin/qwen-local-sandbox`).
- `app/.env` 는 소스 체크아웃의 것을 가리킨다(설정은 판이 아니다). 커밋되지 않는 설정(설정 자리 `~/.config/vibe-ai/` 의 `targets/` · `machine.json`)은 판을 만들 때 판 안(`<판>/local/`)으로 얼린다 — 판 안의 읽기는 그 사본만 본다(`.vibe-ai-pinned`). 정책을 고친 뒤에도 판을 올려야 반영되고, 코드가 같아도 설정이 다르면 `upgrade` 가 설정만 다시 얼린다. 같은 폴더의 관문 토큰은 얼리지 않는다. node_modules 는 잠금 파일이 같으면 APFS 클론, 다르면 `npm ci`.
- 판 폴더는 지금 · 직전 · 최근 2개만 남긴다(`current` · `previous` 링크).
- 🔴 **턴은 시작할 때의 판으로 끝까지 돈다.** 판을 올려도 이미 도는 턴의 실행기·검사기는 옛 판이고, 다음 턴부터 새 판이다.

## 3. 대상 여럿

데몬 하나가 모든 대상을 맡는다 — 실행마다 대상을 고르고, 저장소 · 정책 · 데이터 폴더 · 실행 목록은 대상마다 따로다(`app/src/lib/server/target.ts` 대상 등록부).
웹 앱 Code 탭 사이드바 맨 위의 🎯 에서 고르면 그 대상의 실행 목록 · 새 작업 · 정리가 된다(쿠키 `vibe_ai_target` — 데몬까지 넘어간다).

| 대상 | 등록 | 데이터 폴더 | 정책 |
| :--- | :--- | :--- | :--- |
| 서비스 저장소(기본 · 예) | `app/.env` | `~/.local/share/vibe-ai` | `~/.config/vibe-ai/targets/<이름>/.local_llm/` |
| vibe-ai(자기 수정) | `app/.env.vibe-ai` | `~/.local/share/vibe-ai/self` | `~/.config/vibe-ai/targets/vibe-ai/.local_llm/` |

- 대상 설정은 커밋되지 않는 설정 자리 `~/.config/vibe-ai/targets/` 에 둔다(대상 저장소 안 `.local_llm/` 도 된다). 견본 = `targets/example/.local_llm/` — 복사해서 고쳐 쓴다.

- **대상 더하기** = `app/.env.<이름>` 파일 하나(커밋하지 않는다). 데몬과 웹 앱이 3초 안에 알아본다 — 다시 띄우지 않는다.
- 그 파일에서 읽는 것은 경로 세 키뿐이다(`VIBE_AI_TARGET` · `VIBE_AI_TARGET_CONFIG` · `VIBE_AI_DATA`). `VIBE_AI_DATA` 를 안 주면 `<기본 데이터>/targets/<이름>`.
- 이름 = 파일 이름의 `<이름>`(기본 대상은 그 설정 `vibe-ai.json` 의 `name`). 이름이나 데이터 폴더가 겹치면 데몬이 거부한다.
- **실행의 대상은 바뀌지 않는다** — 이어서 지시 · 병합 · 배포 · 터미널 · 백그라운드 작업은 그 실행의 대상으로 돈다(화면에서 무엇을 골랐든).
  실행기 · 검사기 · 샌드박스에는 실행마다 그 대상의 경로(`VIBE_AI_TARGET` · `_TARGET_CONFIG` · `_DATA`)를 넘긴다.
- 고정 판(§2)은 하나다 — 모든 대상의 실행이 같은 판의 실행기 · 검사기로 돈다. 정책 폴더가 상대 경로면 그 판 안의 것.
- LLM 호스트 배분(gpu1 · gpu2)은 데몬 하나가 센다 — 두 대상이 동시에 시작해도 서로 다른 호스트로 나뉜다. 호스트 예산은 기본 대상의 설정을 쓴다.
- 깨진 대상(저장소 없음 · 설정 오류)은 그 대상만 503 이고 다른 대상은 그대로 돈다.

vibe-ai 대상의 예:

```bash
VIBE_AI_TARGET=/Users/me/work/vibe-ai                     # 이 저장소의 main 체크아웃
VIBE_AI_TARGET_CONFIG=targets/vibe-ai/.local_llm    # 상대 경로 = 설정 자리 아래(고정 판 안에서는 판을 만들 때 얼린 사본)
VIBE_AI_DATA=~/.local/share/vibe-ai/self            # 실행 기록 · 실행 폴더
```

옛 «대상마다 데몬» 구성(대상 파일의 `VIBE_AI_AGENTD_PORT` 에 떠 있는 데몬)은 `bin/vibe-ai-agentd start`(판 올리기 포함)가 끄고 넘겨받는다 — 도는 턴은 이어 붙는다.
`-t <이름>` 은 그 옛 데몬을 다룰 때만 쓴다(`stop` · `status` · `version`).

### 경로 세 개

| 환경변수 | 기본값 | 뜻 |
| :--- | :--- | :--- |
| `VIBE_AI_TARGET` | (필수) | 대상 저장소의 main 체크아웃 — 워크트리를 여기서 만들고, 병합·푸시도 여기 기준 |
| `VIBE_AI_TARGET_CONFIG` | `$VIBE_AI_TARGET/.local_llm` | 대상 설정 폴더 — `settings.json`(정책) · `vibe-ai.json`(어댑터) · `protected-paths.re` · `automode/`. 상대 경로면 도구 자리(고정 판) 기준 — 거기 없으면 설정 자리 아래(`targets/<이름>/.local_llm` = `~/.config/vibe-ai/targets/<이름>/.local_llm` · 옛 값 `local/targets/…` 도 된다) |
| `VIBE_AI_CONFIG` | `~/.config/vibe-ai` | 설정 자리 — 체크아웃은 이것 → 옛 `<도구 자리>/local`(옮기기 전 호환) → `~/.config/vibe-ai` 순서로 찾고, 고정 판은 얼린 `<판>/local` 만 본다(`bin/lib/machine.py dirs` · 앱 `target.ts configDirs`) |
| `VIBE_AI_DATA` | `~/.local/share/vibe-ai` | 실행 기록 · 실행 폴더(sandbox) · 승인 기억 · 검사 기록 · 고정 판 |

- 실행기(`bin/qwen-local*`)도 같은 `app/.env` 의 `VIBE_AI_*` 를 읽는다(`bin/lib/target.sh`). 대상 설정은 `bin/lib/target_cfg.py` 가 풀어 준다
  — 프롬프트의 `{home}` 은 도구 자리(고정 판), `{target}` 은 대상 저장소.
- 머신 설정 = 설정 자리의 `machine.json`(`~/.config/vibe-ai/machine.json` · 없으면 견본 `local.example/machine.json` · 시험은 `VIBE_AI_MACHINE` 으로 견본을 고정) — 역할 이름 `gpu1` · `gpu2` 마다 실제 이름(화면 표시) · ssh 별칭 · 관문 경로 이름 · 예산 장부의 호스트 이름 · WireGuard 주소 · systemd 유닛 접두 · 직결선 주소, 그리고 맥 WireGuard · 상태 폴더.
  앱은 `app/src/lib/server/machine.ts`, 셸·파이썬은 `bin/lib/machine.py`(`shell` = `M_*` 변수)로 읽는다. 화면 이름(`hosts.<역할>.label`)은 루트 레이아웃 데이터 `hostNames` 로 실려 화면이 `#lib/host-names.svelte.ts` 의 `hostName()` 으로 쓴다 — 화면 글에 역할 이름을 박지 않는다. 옛 이름(실제 호스트 이름 · ssh 별칭)으로 준 호스트 지정도 역할 이름으로 풀린다.
- 🔴 모델 서버 운영 스크립트(`hosts/mac-*`)의 상태 폴더 = `machine.json` 의 `state_dir` — 맥 하나에 서비스가 하나라 모든 사본이 같은 pid·포트를 봐야 두 번 뜨지 않는다.

## 4. vibe-ai 자기 수정 — 울타리

vibe-ai 자신도 Qwen 으로 고친다. 위험은 «모델이 지금 자기를 돌리고 감시하는 코드를 바꾸는 것»이라, 고치는 코드와 도는 코드를 떼어 둔다.

| 위험 | 막는 곳 |
| :--- | :--- |
| 모델이 검사기를 고쳐 다음 턴부터 덜 막히게 함 | 검사기 · 정책은 고정 판에서 읽는다. 모델 워크트리의 사본은 자기 검사에 쓰이지 않는다 |
| 병합이 곧 운영 반영 | 병합해도 도는 데몬은 그대로다. 판 올리기는 사람이 정할 때만(직접 · 또는 대화에서 시킨 세션) |
| 도구 사본 · 데이터 폴더를 직접 고침 | 샌드박스 쓰기 = 그 실행의 폴더만. 고정 판 · 데이터 폴더는 쓰기 범위 밖 |
| 울타리 코드를 몰래 바꿈 | 울타리 관문 — 아래 경로를 바꾼 실행은 사람의 «울타리 검토 완료» 뒤에만 병합 |
| 잘못된 판을 올림 | `rollback` |

- **울타리 경로**(`~/.config/vibe-ai/targets/vibe-ai/.local_llm/settings.json` 의 `control_plane_re` · 견본 `targets/example/`): 세션 지침 `CLAUDE.md`(루트) · `bin/` · `guard/` · `gate/` · `relay/` · `hosts/` · `targets/` · `local/` · `local.example/` ·
  앱의 실행 관리·데몬·대상 해석·머신 설정·훅(`local-agent*` · `agentd` · `target` · `machine` · `hooks.server` · `env`) · 의존성·설정. 화면·문서 변경은 병합 버튼만.
  주석만 바뀐 TS·JS 울타리 파일은 검토 없이 지나간다([SAFETY](SAFETY.md) 울타리 관문).
- 정책 파일 편집은 모델에게 거부(`protected-paths.re`). 연속 실행도 쓸 수 있다 — 병합 · 판 올리기는 여전히 사람이 정한다.
- 병합 전 검사(`vibe-ai.json`): 앱 타입·시험 · 검사기 정책 시험 · 관문 시험 · 셸·JS·파이썬·JSON 문법.
  검사는 실행 워크트리에서 Seatbelt(`bin/qwen-local-sandbox`) 안에서 돈다 — 로컬 포트 listen · `.env*` 읽기 · setuid 명령이 막히므로 시험은 그것 없이 짠다(사람 세션의 확인은 샌드박스 밖이라 거기서만 통과하는 시험이 숨는다).
- 🔴 웹 앱은 소스 체크아웃에서 바로 돈다 — 병합 버튼을 누르면 고친 화면이 곧바로 뜬다. 깨지면 웹 앱만 500 이고 실행은 데몬에 있어 끊기지 않는다.

## 5. 저장소 자리

| 자리 | 무엇 |
| :--- | :--- |
| `app/` | SvelteKit 3 앱 — 웹 앱이자 데몬(`VIBE_AI_ROLE=agentd`). `#lib/…` 가져오기 · 환경변수는 `app/src/env.ts` |
| `bin/` | 실행기 `qwen-local*` · 데몬 `vibe-ai-agentd` · 모델이 부르는 중계 손잡이 `agent-bg` · `remote-op-agent` · `db-ro-agent` · 더블클릭 `run-*.command` |
| `bin/lib/` | `target.sh`(대상·설정·데이터 경로 해석) · `target_cfg.py` · `machine.py`(머신 설정) · `qwen-relays.sh` · `pty-bridge.py` |
| `gate/` | 모델 관문 `vibe-gate.mjs` · 시험 |
| `guard/` | 명령 검사기 `guard.py` · 훅 연결 `settings.json` · 정책 시험 · 관문 연동 시험 |
| `relay/` | 샌드박스 밖 중계 — 원격 작업 중계 틀 · 정책 읽기 · Granite 판정 · 시험 DB 소켓 |
| `hosts/` | 모델 서버 설치·운영 — Basalt · 관문 · oMLX · WireGuard · 맥 중계 · `image/` |
| `targets/example/` | 대상 어댑터 견본 — `.local_llm/`(정책 · `vibe-ai.json` · 보호 경로) |
| `~/.config/vibe-ai/` | 🔒 저장소 밖 설정 자리 — 실제 대상 어댑터 `targets/<대상>/`(정책 · 보호 경로 · 연속 실행 규칙 `automode/` · 원격 동사 정의) · `machine.json` · 관문 토큰 `gate-token`. 판 안에서는 `<판>/local/` 에 얼린 사본(토큰 제외). 저장소 안 `local/` 은 옮기기 전의 옛 자리 |
| `local.example/` | `machine.json` 견본 |
| `docs/wiki/` | 이 위키 · `notes/`(README 말고는 커밋 안 됨) |
| `CLAUDE.md` | 세션 지침 — 이 저장소에서 일하는 모든 세션(Claude Code · Qwen 실행)이 읽는 «일하는 법». 커밋 · 병합 · 푸시를 브랜치로 가른다 |

🔑 **이름 규칙:** Finder 에서 **더블클릭으로 여는 파일만** `run-*.command`. 실행기·중계 손잡이처럼 프로그램과 모델이 부르는 파일은 확장자 없이 둔다
— 그 경로가 검사기 정책 · 모델 지시문에 그대로 박혀 있어 이름을 바꾸면 중계가 거부된다.

## 🔧 갱신 규칙

형식 = [README 갱신 규칙](README.md#-갱신-규칙). 데몬 · 판 명령이 바뀌면 §1·§2 — 정본 `bin/vibe-ai-agentd` 머리말. 대상이 늘면 §3 표.
울타리 경로가 바뀌면 §4 — 정본 `~/.config/vibe-ai/targets/vibe-ai/.local_llm/settings.json` · 견본 `targets/example/.local_llm/settings.json` 도 같이.

정본 코드 경로: `bin/vibe-ai-agentd` · `bin/run-vibe-ai-agentd.command` · `bin/run-vibe-ai-agentd-upgrade.command` · `bin/run-vibe-ai-web.command` · `bin/lib/target.sh` · `bin/lib/target_cfg.py` ·
`app/src/lib/server/agentd.ts` · `app/src/lib/server/local-agent-turn.ts` · `app/src/lib/server/target.ts` · `app/src/lib/server/machine.ts` · `bin/lib/machine.py` · `targets/example/.local_llm/`
