#!/usr/bin/env bash
# run-vibe-ai-agentd-upgrade.command — Finder 에서 더블클릭하면 실행 데몬의 «고정 판»을 이 저장소의 main 으로 올린다.
#
# [WHY 2026-12-12] 사용자 «bin/vibe-ai-agentd upgrade 이거 명령도 command 스크립트로 하나 만들어줘».
#   판 올리기는 사람 몫이다(CLAUDE.md · RUNTIME §2) — 그래서 더블클릭한 사람이 지금 판 · main 과의 차이를 보고
#   «y» 를 눌러야 올린다(잘못 더블클릭해도 그냥 닫힌다). 올린 뒤 데몬이 떠 있으면 다시 띄운다 — 도는 모델 턴은 산다.
#   되돌리기 = 터미널에서 bin/vibe-ai-agentd rollback.
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")/.."

pause() { read -r -p "엔터를 누르면 창을 닫습니다 " _ || true; }

[ -f app/.env ] || { echo "❌ app/.env 가 없다 — bin/run-vibe-ai-web.command 를 먼저 더블클릭해 만든다"; pause; exit 1; }
command -v node >/dev/null || { echo "❌ node 가 없다(brew install node)"; pause; exit 1; }

echo "── 지금 판 ──"
bin/vibe-ai-agentd version || true
echo

# 도는 판과 main 사이의 커밋 — 무엇이 반영되는지 눈으로 본다(고정 판이 없으면 건너뛴다).
cur="$(bin/vibe-ai-agentd version 2>/dev/null | sed -nE 's/^(도는 판|running)[^0-9a-f]*([0-9a-f]{7,40}).*/\2/p' | head -1)"
if [ -n "$cur" ] && git cat-file -e "$cur^{commit}" 2>/dev/null; then
	n="$(git rev-list --count "$cur..main" 2>/dev/null || echo 0)"
	if [ "$n" = "0" ]; then
		echo "✅ 도는 판이 이미 main 과 같다 — 올릴 것이 없다"
		pause
		exit 0
	fi
	echo "── 올리면 반영되는 커밋 ($n개) ──"
	git log --oneline --no-decorate "$cur..main" | head -30
	[ "$n" -gt 30 ] && echo "   … 외 $((n - 30))개"
	echo
fi

read -r -p "main 으로 판을 올릴까요? 떠 있는 데몬은 다시 띄웁니다(도는 턴은 산다) [y/N] " ans || ans=""
case "$ans" in
	y | Y | yes | ㅛ) ;;
	*) echo "올리지 않았다"; pause; exit 0 ;;
esac

if bin/vibe-ai-agentd upgrade; then
	echo
	echo "✅ 판을 올렸다"
	bin/vibe-ai-agentd status || true
	echo "   되돌리기: bin/vibe-ai-agentd rollback"
	pause
else
	echo "❌ 판을 못 올렸다(위 출력) — 도는 데몬은 그대로다"
	pause
	exit 1
fi
