#!/usr/bin/env python3
"""대상 어댑터 설정(<VIBE_AI_TARGET_CONFIG>/vibe-ai.json)을 셸에 넘긴다 — bin/lib/target.sh 가 부른다.

  target_cfg.py shell   → VA_* 셸 변수(eval 용)
  target_cfg.py studio  → 작업 규칙에 덧붙일 대상 전용 줄(prompt.studio)
  target_cfg.py prompt  → 실행기 시스템 프롬프트에 덧붙일 대상 전용 줄(QWEN_LOCAL_DB·REMOTE·BG·PG 켜짐에 따라)

앱 쪽 같은 설정 읽기 = app/src/lib/server/target.ts(파일 모양의 정본 설명도 거기). 파일이 없으면 빈 설정 — 깨졌으면 실패(fail-loud).
"""
import json, os, shlex, sys

home = os.environ["VIBE_AI_HOME"]; target = os.environ["VIBE_AI_TARGET"]; cfgdir = os.environ["VIBE_AI_TARGET_CONFIG"]
f = os.path.join(cfgdir, "vibe-ai.json")
try:
    c = json.load(open(f, encoding="utf-8")) if os.path.exists(f) else {}
except Exception as e:
    print(f"❌ 대상 설정 오류({f}): {e}", file=sys.stderr); sys.exit(1)
relays = c.get("relays") or {}
# [WHY 2026-12-12] 모델에게 알려 주는 도구 자리는 고정 판 폴더(tool/<sha>)가 아니라 tool/current — 판을 올려도 대화 기록의 경로가
#   살아 있다(연속 실행 실측: 지워진 판 경로로 중계를 불러 검사 모델 거부). 검사 훅(client_ok)은 실제 경로로 풀어 같은 tool/ 의 커밋된 판인지 본다.
_cur = os.path.join(os.path.dirname(home), "current")
shown_home = _cur if os.path.exists(os.path.join(home, ".vibe-ai-pinned")) and os.path.islink(_cur) and os.path.realpath(_cur) == os.path.realpath(home) else home
fill = lambda s: s.replace("{home}", shown_home).replace("{target}", target)


def rel(p, base):
    return p if os.path.isabs(p) else os.path.normpath(os.path.join(base, p))


if sys.argv[1:] == ["shell"]:
    v = {
        "VA_NAME": c.get("name") or os.path.basename(target),
        "VA_MAIN": c.get("main_branch") or "main",
        "VA_WT_NAME": c.get("worktree_name") or os.path.basename(target),
        "VA_DB_BROKER": rel(relays["db_read"]["broker"], target) if relays.get("db_read", {}).get("broker") else "",
        "VA_ROP_CORE": rel(relays["remote_op"]["core"], cfgdir) if relays.get("remote_op", {}).get("core") else "",
        "VA_SKILLS_DIR": rel((c.get("skills") or {}).get("dir", ".claude/skills"), target),
        "VA_SKILLS_NAME": (c.get("skills") or {}).get("plugin") or (c.get("name") or os.path.basename(target)),
        "VA_PROTECTED": os.path.join(cfgdir, "protected-paths.re"),
        "VA_RUN_DB_CREATE": " ".join(shlex.quote(x) for x in (c.get("run_db") or {}).get("create", [])),
        "VA_RUN_DB_ENV": " ".join(shlex.quote(f"{k}={x}") for k, x in ((c.get("run_db") or {}).get("env") or {}).items()),
        "VA_RUN_DB_DROP": " ".join(shlex.quote(x) for x in (c.get("run_db") or {}).get("drop", [])),
        "VA_HOME_SECRETS": ":".join((c.get("secrets") or {}).get("home_extra", [])),
    }
    for k, x in v.items():
        print(f"{k}={shlex.quote(str(x))}")
elif sys.argv[1:] == ["prompt"]:
    e = os.environ.get
    for line in (c.get("prompt") or {}).get("launcher", []):
        print(fill(line))
    if e("QWEN_LOCAL_DB") and relays.get("db_read", {}).get("prompt"):
        print(fill(relays["db_read"]["prompt"]))
    if e("QWEN_LOCAL_REMOTE") and relays.get("remote_op", {}).get("prompt"):
        print(fill(relays["remote_op"]["prompt"]))
    if e("QWEN_LOCAL_BG") and e("QWEN_LOCAL_REMOTE") and relays.get("remote_op", {}).get("bg_example"):
        print(fill(relays["remote_op"]["bg_example"]))
    if e("QWEN_LOCAL_PG") and (c.get("run_db") or {}).get("prompt"):
        print(fill(c["run_db"]["prompt"]))
elif sys.argv[1:] == ["studio"]:  # 작업 규칙에 덧붙일 대상 전용 줄(prompt.studio) — bin/qwen-local-task · 앱 STUDIO_PROMPT 와 같은 출처
    for line in (c.get("prompt") or {}).get("studio", []):
        print(fill(line))
else:
    print("쓰기: target_cfg.py shell | prompt | studio", file=sys.stderr); sys.exit(2)
