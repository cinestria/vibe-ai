#!/usr/bin/env bash
# nano-idle.sh <유닛> — 미스트랄 5 나노 유휴 내림(gpu2 · 타이머 <units>-nano-idle 이 1분마다 부른다 · 정본 = vibe-ai hosts/gpu2-nano-install).
# [WHY 2026-12-18] 떠 있는 나노는 무게 52GiB + KV 를 쥐어 같은 호스트의 잡 · Qwen4 자리를 먹는다 ⇒ 놀면 유닛을 내린다. 다음 요청이
#   자리를 본 뒤 다시 띄운다(앱 llm-backend serviceBase · bin/llm-local).
# [WHY 2026-12-19] Basalt 로 옮김 — 유휴 판단은 Basalt 의 --idle-unload(nano-args.sh NANO_IDLE_S)에 맡기고, 여기선 무게가 내려간
#   (status unloaded) 유닛만 끈다. 프로세스를 남겨 두면 다음 요청이 자리 확인 없이 52GiB 를 다시 올린다(내려간 뒤 이 타이머까지 1분 안은 그럴 수 있다).
set -uo pipefail
UNIT="${1:?유닛 이름}"
[ "$(systemctl --user is-active "$UNIT")" = active ] || exit 0
st=$(curl -sf -m 5 127.0.0.1:8095/v1/models | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"][0]["status"]["value"])' 2>/dev/null) || exit 0
if [ "$st" = unloaded ]; then
	echo "나노 무게가 내려갔다(유휴) — $UNIT 를 끈다"
	systemctl --user stop "$UNIT"
fi
