#!/usr/bin/env bash
# run-vibe-ai-agentd.command — Finder 에서 더블클릭하면 실행 데몬(모델 실행 · 승인 · 백그라운드 · 터미널 · 검사·병합)을 띄운다.
#
# [WHY 2026-12-11] 사용자 «웹만 띄우는 것(run-vibe-ai-web.command)과 데몬 띄우는 건 따로» — 이 파일은 데몬만.
#   데몬은 떼어 띄운다(bin/vibe-ai-agentd start · 127.0.0.1:5190) — 이 창을 닫아도 데몬은 산다. 이미 떠 있으면 상태만 보여 준다.
#   끄기·다시 띄우기 = 터미널에서 bin/vibe-ai-agentd stop · restart(다시 띄워도 도는 모델 턴은 산다 — README «웹 앱과 실행 데몬»).
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")/.."

pause() { read -r -p "엔터를 누르면 창을 닫습니다 " _ || true; }

[ -f app/.env ] || { echo "❌ app/.env 가 없다 — bin/run-vibe-ai-web.command 를 먼저 더블클릭해 만든다"; pause; exit 1; }
command -v node >/dev/null || { echo "❌ node 가 없다(brew install node)"; pause; exit 1; }

# [WHY 2026-12-12] 데몬은 하나 — app/.env(기본 대상)와 app/.env.<이름>(더한 대상)을 이 데몬 하나가 모두 맡는다
#   (예전엔 대상마다 하나씩 띄웠다 · 옛 데몬이 떠 있으면 bin/vibe-ai-agentd start 가 끄고 넘겨받는다).
if bin/vibe-ai-agentd start; then
	echo "   끄기: bin/vibe-ai-agentd stop · 상태: bin/vibe-ai-agentd status"
	pause
else
	echo "❌ 데몬을 못 띄웠다(위 출력)"
	pause
	exit 1
fi
