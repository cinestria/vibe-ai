#!/usr/bin/env bash
# run-open-webui.command — Finder 에서 더블클릭하면 Open WebUI(127.0.0.1:5200)를 띄운다. 웹 앱의 ChatV2 탭이 이것을 iframe 으로 보여 준다.
#
# [WHY 2026-12-12] 사용자 «open-webui 를 가져와서 ChatV2 탭을 만들어 붙여 봐». 화면 소스를 옮겨 오지 않고 Open WebUI 를 그대로 띄운다 —
#   그쪽 대화 컴포넌트는 Svelte 4 문법 · Tailwind · 자기 전역 저장소와 FastAPI 백엔드에 묶여 있어 떼어 올 수 없다.
#   설치 자리 = $VIBE_AI_DATA/open-webui/venv(판 고정 · 처음 한 번 uv 로 설치 · 약 2GB) · 데이터 = $VIBE_AI_DATA/open-webui/data.
#   모델 = 관문의 OpenAI 호환 길 /auto/v1(gpu1·gpu2 중 떠 있고 덜 바쁜 Basalt) · 토큰은 ~/.config/vibe-ai/gate-token 을 이 스크립트가 읽는다.
# 🔴 안전: 이 맥(127.0.0.1)에서만 열리고 로그인이 없다(혼자 쓰기). Open WebUI 의 «서버에서 코드·명령을 돌리는» 기능은 전부 끈다 —
#   코드 실행·해석기 · 도구·함수·플러그인 · 도구 서버(MCP·OpenAPI) · 자동화·웹훅 · 하위 에이전트 · pip 설치. 이 기능들은 vibe-ai 의
#   검사 훅·샌드박스를 거치지 않는다. 설정은 매번 아래 환경값이 이긴다(ENABLE_PERSISTENT_CONFIG=False — 화면에서 켜도 다시 띄우면 꺼진다).
#   관리자 설정 화면의 «연결»에는 관문 토큰이 보인다(이 맥 안에서만).
# 끄기 = 이 터미널 창에서 Ctrl+C(또는 창 닫기).
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

VERSION="0.14.0"
PORT="${VIBE_AI_OPEN_WEBUI_PORT:-5200}"
DATA="${VIBE_AI_DATA:-$HOME/.local/share/vibe-ai}/open-webui"
VENV="$DATA/venv"
TOKEN_FILE="${VIBE_AI_GATE_TOKEN_FILE:-$HOME/.config/vibe-ai/gate-token}"
GATE="${VIBE_AI_OPEN_WEBUI_GATE:-http://127.0.0.1:18444}"

pause() { read -r -p "엔터를 누르면 창을 닫습니다 " _ || true; }

if curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$PORT/health"; then
	echo "✅ 이미 떠 있다 — http://localhost:5180/chatv2"
	open "http://localhost:5180/chatv2"
	exit 0
fi

[ -f "$TOKEN_FILE" ] || { echo "❌ 관문 토큰 파일이 없다: $TOKEN_FILE (docs/wiki/GATE.md)"; pause; exit 1; }
command -v uv >/dev/null || { echo "❌ uv 가 없다(brew install uv)"; pause; exit 1; }

if [ "$("$VENV/bin/python" -c 'import importlib.metadata as m; print(m.version("open-webui"))' 2>/dev/null || true)" != "$VERSION" ]; then
	echo "📦 Open WebUI $VERSION 을 설치한다(처음 한 번 · 약 2GB · 몇 분)…"
	mkdir -p "$DATA"
	[ -x "$VENV/bin/python" ] || uv venv -q --python 3.12 "$VENV"
	VIRTUAL_ENV="$VENV" uv pip install -q "open-webui==$VERSION"
fi

mkdir -p "$DATA/data"
# 세션 서명 키 — 처음에 만들고 데이터 폴더에 둔다(0600).
KEYF="$DATA/secret-key"
[ -s "$KEYF" ] || (umask 077 && openssl rand -hex 32 >"$KEYF")

export DATA_DIR="$DATA/data"
export WEBUI_SECRET_KEY="$(cat "$KEYF")"
export WEBUI_AUTH=False
export ENABLE_PERSISTENT_CONFIG=False
# 모델 — 관문 하나(OpenAI 호환). Ollama 는 쓰지 않는다.
export ENABLE_OLLAMA_API=False
export ENABLE_OPENAI_API=True
export OPENAI_API_BASE_URLS="$GATE/auto/v1"
export OPENAI_API_KEYS="$(cat "$TOKEN_FILE")"
# 서버에서 코드·명령을 돌리는 기능 — 전부 끈다(머리말 🔴).
export ENABLE_CODE_EXECUTION=False ENABLE_CODE_INTERPRETER=False
export ENABLE_TOOLS=False ENABLE_FUNCTIONS=False ENABLE_PLUGINS=False ENABLE_TOOL_SERVERS=False
export ENABLE_PROGRAMMATIC_TOOL_CALLING=False ENABLE_SUBAGENTS=False ENABLE_KB_EXEC=False
export ENABLE_AUTOMATIONS=False ENABLE_AUTOMATION_WEBHOOKS=False ENABLE_USER_WEBHOOKS=False
export ENABLE_PIP_INSTALL_FRONTMATTER_REQUIREMENTS=False ENABLE_API_KEYS=False
export ENABLE_RAG_LOCAL_WEB_FETCH=False
# 그림·검색은 아직 잇지 않는다(관문의 그림 서버는 OpenAI 모양이 아니고, SearXNG 는 토큰 헤더를 못 보낸다).
export ENABLE_IMAGE_GENERATION=False ENABLE_WEB_SEARCH=False
# 바깥으로 나가는 것 — 공유·판 확인·통계 끔.
export ENABLE_COMMUNITY_SHARING=False ENABLE_VERSION_UPDATE_CHECK=False
export ANONYMIZED_TELEMETRY=False SCARF_NO_ANALYTICS=true DO_NOT_TRACK=true
# 허용 출처 — Open WebUI 자기 화면(:$PORT · iframe 안에서도 출처는 이쪽)과 웹 앱(5180). 자기 출처가 빠지면 실시간 연결(socket.io)이
#   403 으로 막혀 답이 화면에 안 뜬다(실측 2026-12-12).
export CORS_ALLOW_ORIGIN="http://localhost:$PORT;http://127.0.0.1:$PORT;http://localhost:5180;http://127.0.0.1:5180"

echo "🚀 Open WebUI $VERSION — http://127.0.0.1:$PORT (ChatV2 탭 = http://localhost:5180/chatv2) · 끄기 = Ctrl+C"
( for _ in $(seq 120); do curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$PORT/health" && { [ -n "${VIBE_AI_NO_OPEN:-}" ] || open "http://localhost:5180/chatv2"; break; }; sleep 2; done ) &
exec "$VENV/bin/open-webui" serve --host 127.0.0.1 --port "$PORT"
