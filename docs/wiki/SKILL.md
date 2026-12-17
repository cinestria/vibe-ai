# Qwen 세션 — 보이는 스킬 · 슬래시 명령과 시험 결과

> **이 문서의 자리**: [README](README.md) 위키의 «Qwen(Claude Code + Basalt) 세션에서 쓸 수 있는 것».
> 프로젝트 스킬 자체의 정본 = 대상 저장소(그 저장소의 `.claude/skills/` 와 문서).
>
> | 문서 | 답하는 질문 |
> | :--- | :--- |
> | **이 문서** | Qwen 세션에 **무엇이 보이고** 무엇이 **시험됐나** |
> | [README.md](README.md) | 셋업이 무엇이고 · 구조 |

## 세션에 보이는 것

🔴 범위 = `bin/qwen-local` 이 띄운 세션(`--setting-sources user` + `--plugin-dir <기동마다 만드는 임시 플러그인>` — 대상 저장소 `.claude/skills` 를 가리킨다)이 실제로 본다.

| 무엇 | 보이는가 | 비고 |
| :--- | :--- | :--- |
| Skill 도구 스킬(Claude Code 내장) | ✅ `dataviz` · `update-config` · `keybindings-help` · `verify` · `code-review` · `simplify` · `fewer-permission-prompts` · `loop` · `claude-api` · `run` · `init` · `review` · `security-review`(13개) | 세션의 스킬 목록에 그대로 실린다 |
| 프로젝트 `.claude/skills/` | ✅ `<plugin>:<스킬>` 이름으로 보임 — 접두어 = 대상 이름 — 서비스 대상 = `<대상 이름>:`(예 `my-repo:refactor-wiki`) · vibe-ai 대상 = `vibe-ai:`(`digest-archive-notes` — 노트 접기 · 이관, Claude Code 에선 `/digest-archive-notes`) | 프로젝트 설정을 열지 않고(`--setting-sources user` 유지 — Claude 용 훅·권한이 Qwen 에 걸리지 않게) 스킬만 플러그인 `.claude/local-model/skills-plugin`(`skills` = `../../skills` 링크)으로 `--plugin-dir` 에 싣는다 |
| 슬래시 명령 | `/compact` = 시험함(아래) · `/help` · `/clear` = 내장 명령으로 지목됨 · 나머지 전체 목록 = 확인 필요 | 세션 프롬프트가 슬래시 명령 전체를 열거하지 않는다 |

## 입력창 «/» 목록

웹 앱 Code 탭 입력창에 `/` 를 치면 위 목록이 뜬다 — ↑↓ 로 고르고 Enter · Tab 으로 넣는다(`/이름 ` 뒤에 인자를 이어 쓴다) · Esc 로 닫는다 · 글자를 더 치면 걸러진다.

| 갈래 | 어디서 읽나 |
| :--- | :--- |
| 프로젝트 스킬 | 열린 실행의 대상(새 작업이면 사이드바에서 고른 대상 — `GET /api/agent/skills?run=<id>`) 저장소 스킬 폴더(`vibe-ai.json` `skills.dir`)의 `SKILL.md` 머리말 — 이름 `<skills.plugin>:<폴더>` · `user-invocable: false` 는 뺀다 |
| 내장 명령 | 세션이 init 사건에 실어 준 `slash_commands`(마지막으로 본 것 · `<데이터>/slash-seen.json`) — 아직 없으면 코드의 기본 목록. 그 파일은 데몬에 하나라 어느 대상 세션이든 덮어쓴다 ⇒ **등록된 모든 대상의 스킬 이름**(`my-repo:` · `vibe-ai:` …)은 빼고 사용자 플러그인 명령만 남긴다 |

정본 코드 경로: `app/src/lib/server/local-agent-skills.ts` · `app/src/lib/slash-menu.ts` · `app/src/lib/components/SlashMenu.svelte`

## 시험 결과

| 스킬 · 명령 | 시험 방법 | 결과 |
| :--- | :--- | :--- |
| `/compact` | 같은 세션에서 «ok» 요청 후 압축 전후 컨텍스트 비교 | 33,596 → 24,694(−26%) · 고정분(시스템 프롬프트 · 도구 정의) ~2만은 압축 대상 아님 ⇒ 대화 몫 ~13.6k → ~4.7k |
| `/compact` 이어서 지시 칸 | 웹 앱 «이어서 지시» 칸에 `/compact` 를 넣음 | 같은 길이(화면 시험은 아직) |
| 대상 저장소의 위키 정리 스킬(`<대상>:refactor-wiki`) | Skill 도구로 문서 경로 인자와 함께 불러 «첫 세 단계 요약»(파일 수정 금지) | ✅ 3턴 · §0 범위 확정 · §1 지금 상태 계측 · §2 옮기고 나서 지운다를 스킬 본문대로 요약. 플러그인 없이 띄우면 `Unknown skill: refactor-wiki` |
| 나머지 스킬 · 슬래시 명령 | — | 미시험 |

## 🔧 갱신 규칙

형식 = [README 갱신 규칙](README.md#-갱신-규칙)

| 무엇이 바뀌면 | 어느 절을 고치나 |
| :--- | :--- |
| 세션 스킬 목록 · 기동 플래그 | «세션에 보이는 것» — `bin/qwen-local` 기동 줄 + 세션 시스템 프롬프트 |
| 새 시험 | «시험 결과» 행 — 미시험 → 결과 |

정본 코드 경로: `bin/qwen-local` · `.claude/skills/` · `bin/qwen-local` 의 PLUGIN 절 · `app/src/lib/server/local-agent*.ts`
