#!/usr/bin/env bash
# run-vibe-ai-web.command — Finder 에서 더블클릭하면 웹 앱(app/ · 포트 5180)을 띄우고 브라우저로 /agent 를 연다.
#
# [WHY 2026-12-11] 사용자 «bin 에 클릭만으로 띄울 수 있는 스크립트» — macOS 는 .command 를 터미널 창에서 돌린다.
#   이미 떠 있으면 브라우저만 연다(두 번 띄우지 않는다 — 포트는 strictPort 라 겹치면 어차피 실패).
#   app/.env 가 없으면 견본을 복사해 편집기로 열고 멈춘다(VIBE_AI_TARGET 은 사람이 채운다).
#   node_modules 가 없으면 한 번 설치한다. 끄기 = 이 터미널 창에서 Ctrl+C(또는 창 닫기).
# [WHY 2026-12-11] 사용자 «run-vibe-ai-web.command 는 웹만 띄우고, 데몬 띄우는 건 따로» — 이 파일은 웹 앱만 띄운다.
#   모델 실행은 실행 데몬(bin/run-vibe-ai-agentd.command · 127.0.0.1:5190)이 맡고, 웹 앱은 /api/agent/* 를 그 데몬으로 넘긴다.
#   데몬이 안 떠 있으면 알려만 준다(화면·Chat·Image 는 뜨고, Code 탭 실행만 데몬을 띄운 뒤 된다). 이 창을 닫아도 데몬·도는 실행은 산다.
# 🔴 app/.env 에 모델 서버 주소(GPU1_LLM_URL 등)가 있으면 앱은 터널·원격 서비스를 스스로 띄우지 않는다 — README «지금 상태».
set -euo pipefail
# Finder 에서 열면 셸 설정이 덜 실릴 수 있다 — Homebrew node 자리를 더해 둔다.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
URL="http://localhost:5180"
cd "$ROOT"

pause() { read -r -p "엔터를 누르면 창을 닫습니다 " _ || true; }
up() { curl -s -o /dev/null --max-time 1 "$URL/"; }

if up; then
	echo "✅ 이미 떠 있다 — $URL/agent 를 연다"
	open "$URL/agent"
	exit 0
fi

command -v npm >/dev/null || { echo "❌ npm 이 없다(brew install node)"; pause; exit 1; }

if [ ! -f app/.env ]; then
	cp app/.env.example app/.env
	echo "📝 app/.env 를 견본에서 만들었다 — VIBE_AI_TARGET(대상 저장소 경로)을 채우고 저장한 뒤 다시 더블클릭하시오."
	open -e app/.env
	pause
	exit 1
fi

if [ ! -d app/node_modules ]; then
	echo "📦 처음이라 의존성을 설치한다(npm install)…"
	npm --prefix app install
fi

# [WHY 2026-12-12] 실행 데몬은 하나 — 그 데몬이 app/.env(기본 대상)와 app/.env.<이름>(더한 대상)을 모두 맡는다 ⇒ 웹 앱은 주소 하나만 안다
#   (VIBE_AI_AGENTD_URL). Code 탭 사이드바에서 대상을 고르면 그 이름(쿠키)이 데몬까지 넘어가 그 대상의 실행만 보인다.
#   옛 «대상마다 데몬» 때 띄운 데몬이 아직 떠 있으면(판을 올리기 전 · 되돌린 뒤) 그때처럼 «이름=주소» 목록(VIBE_AI_AGENTDS)을 준다.
if [ -z "${VIBE_AI_AGENTDS:-}" ] && [ -z "${VIBE_AI_AGENTD_URL:-}" ]; then
	_ts="$(bin/vibe-ai-agentd url)"
	_legacy=0
	for _pf in app/.env.*; do
		_n="${_pf#app/.env.}"
		case "$_n" in example | local | development | production | test | '*') continue ;; esac
		_u="$(bin/vibe-ai-agentd -t "$_n" url 2>/dev/null || true)"
		[ -n "$_u" ] && [ "${_u#*=}" != "${_ts#*=}" ] && curl -s -o /dev/null --max-time 2 "${_u#*=}/api/agent/runs" || continue
		_ts="$_ts,$_u"
		_legacy=1
	done
	if [ "$_legacy" = 1 ]; then
		echo "ℹ️  옛 대상별 데몬이 떠 있다 — 대상마다 그 데몬으로 넘긴다($_ts). 데몬 판을 올리면(bin/vibe-ai-agentd upgrade) 하나로 합쳐진다."
		export VIBE_AI_AGENTDS="$_ts"
	else
		export VIBE_AI_AGENTD_URL="${_ts#*=}"
	fi
fi
_all="${VIBE_AI_AGENTDS:-${VIBE_AI_AGENTD_URL:-}}"
for _e in ${_all//,/ }; do
	curl -s -o /dev/null --max-time 2 "${_e#*=}/api/agent/runs" ||
		echo "⚠️  실행 데몬이 안 떠 있다(${_e#*=}) — Code 탭 실행은 bin/run-vibe-ai-agentd.command 를 더블클릭한 뒤 된다."
done

# 서버가 응답하면 브라우저를 연다(최대 60초 기다림).
(
	for _ in $(seq 60); do
		if up; then open "$URL/agent"; exit 0; fi
		sleep 1
	done
	echo "⚠️  60초 안에 안 떴다 — 위 출력을 보시오."
) &

echo "🚀 vibe-ai 웹 앱 — $URL  (끄기: Ctrl+C)"
npm --prefix app run dev || { echo "❌ 서버가 멈췄다(위 출력 · 포트 5180 을 다른 것이 쓰는지)"; pause; exit 1; }
