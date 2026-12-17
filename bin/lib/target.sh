# bin/lib/target.sh — source 한다. 도구 자리 · 대상 저장소 · 대상 설정 · 데이터 폴더를 정한다(README «경로 세 개»).
#   앱 쪽 같은 해석 = app/src/lib/server/target.ts. 상대 경로는 도구 자리(VIBE_AI_HOME) 기준.
#   env 에 없으면 app/.env 의 VIBE_AI_* 를 읽는다 — 터미널에서 bin/qwen-local 을 바로 불러도 앱과 같은 대상을 본다.
# 정하는 것: VIBE_AI_HOME · VIBE_AI_TARGET · VIBE_AI_TARGET_CONFIG · VIBE_AI_DATA (export) · QBASE(= $VIBE_AI_DATA/qwen-local)
VIBE_AI_HOME="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ -f "$VIBE_AI_HOME/app/.env" ]; then
  while IFS= read -r _va_line; do
    _va_k="${_va_line%%=*}"; _va_v="${_va_line#*=}"; _va_v="${_va_v%\"}"; _va_v="${_va_v#\"}"
    [ -z "${!_va_k:-}" ] && export "$_va_k=$_va_v"
  done < <(grep -E '^VIBE_AI_(TARGET|TARGET_CONFIG|DATA)=' "$VIBE_AI_HOME/app/.env" || true)
fi
_va_abs() { case "$1" in "~/"*) printf '%s' "$HOME/${1#\~/}" ;; /*) printf '%s' "$1" ;; *) printf '%s' "$VIBE_AI_HOME/$1" ;; esac; }
[ -n "${VIBE_AI_TARGET:-}" ] || { echo "❌ 대상 저장소가 없다 — VIBE_AI_TARGET=<저장소 main 체크아웃> (또는 app/.env)" >&2; exit 1; }
VIBE_AI_TARGET="$(cd "$(_va_abs "$VIBE_AI_TARGET")" 2>/dev/null && pwd)" || { echo "❌ VIBE_AI_TARGET 폴더가 없다" >&2; exit 1; }
[ -e "$VIBE_AI_TARGET/.git" ] || { echo "❌ VIBE_AI_TARGET 이 git 저장소가 아니다: $VIBE_AI_TARGET" >&2; exit 1; }
VIBE_AI_TARGET_CONFIG="$(_va_abs "${VIBE_AI_TARGET_CONFIG:-$VIBE_AI_TARGET/.local_llm}")"
# [WHY 2026-12-12] 실제 대상 설정은 커밋하지 않는 자리에 있다 — 상대 경로가 도구 자리에 없으면 설정 자리 아래를 차례로 본다(옛 .env 값 그대로 · 앱 = target.ts configPath).
# [WHY 2026-12-13] 설정 자리 = ~/.config/vibe-ai(고정 판은 얼린 사본 <판>/local 만) — 후보 목록은 bin/lib/machine.py dirs 한 곳이 정한다.
_va_rel="${VIBE_AI_TARGET_CONFIG#"$VIBE_AI_HOME"/}"
if [ "$_va_rel" != "$VIBE_AI_TARGET_CONFIG" ] && [ ! -e "$VIBE_AI_TARGET_CONFIG" ]; then
  # 옛 값 local/targets/<이름>/… 은 설정 자리 아래의 targets/<이름>/… 로도 찾는다(앱 = target.ts configPath).
  while IFS= read -r _va_d; do
    [ -n "$_va_d" ] || continue
    if [ -e "$_va_d/$_va_rel" ]; then VIBE_AI_TARGET_CONFIG="$_va_d/$_va_rel"; break; fi
    if [ "${_va_rel#local/}" != "$_va_rel" ] && [ -e "$_va_d/${_va_rel#local/}" ]; then VIBE_AI_TARGET_CONFIG="$_va_d/${_va_rel#local/}"; break; fi
  done < <(python3 -I "$VIBE_AI_HOME/bin/lib/machine.py" dirs)
fi
VIBE_AI_DATA="$(_va_abs "${VIBE_AI_DATA:-$HOME/.local/share/vibe-ai}")"
[ -f "$VIBE_AI_TARGET_CONFIG/settings.json" ] || { echo "❌ 정책 파일이 없다: $VIBE_AI_TARGET_CONFIG/settings.json" >&2; exit 1; }
export VIBE_AI_HOME VIBE_AI_TARGET VIBE_AI_TARGET_CONFIG VIBE_AI_DATA
QBASE="$VIBE_AI_DATA/qwen-local"
# 대상 어댑터 설정(vibe-ai.json)에서 셸이 쓰는 값 — VA_* 변수(bin/lib/target_cfg.py shell).
eval "$(python3 -I "$VIBE_AI_HOME/bin/lib/target_cfg.py" shell)" || { echo "❌ 대상 설정(vibe-ai.json)을 못 읽었다" >&2; exit 1; }
