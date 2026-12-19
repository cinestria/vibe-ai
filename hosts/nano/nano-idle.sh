#!/usr/bin/env bash
# nano-idle.sh <유닛> — 미스트랄 5 나노 유휴 내림(타이머 <units>-nano-idle 이 1분마다 부른다 · 정본 = vibe-ai hosts/nano-install).
# [WHY 2026-12-18] 떠 있는 나노는 무게 52GiB + KV 를 쥐어 같은 호스트의 잡 · Qwen4 자리를 먹는다 ⇒ 놀면 유닛을 내린다. 다음 요청이
#   자리를 본 뒤 다시 띄운다(앱 llm-backend serviceBase · bin/llm-local).
# [WHY 2026-12-19] Basalt 로 옮김 — 유휴 판단은 Basalt 의 --idle-unload(nano-args.sh NANO_IDLE_S)에 맡기고, 여기선 무게가 내려간
#   (status unloaded) 유닛만 끈다. 프로세스를 남겨 두면 다음 요청이 자리 확인 없이 52GiB 를 다시 올린다(내려간 뒤 이 타이머까지 1분 안은 그럴 수 있다).
# [WHY 2026-12-19] 사용자 «이건 왜 오류난거지» — gpu1 에서 엔진이 긴 프롬프트에 죽고(no room on the card for the prompt path) 서버가
#   다시 띄우는 사이, /v1/models 가 똑같이 unloaded 라서 이 스크립트가 «유휴»로 읽고 유닛을 껐다 → 8095 가 닫혀 대화가 502 로 끝났다.
#   Basalt 의 status 는 loading · loaded · unloaded 뿐이라 이 실행분 유닛 기록(_SYSTEMD_INVOCATION_ID)의 마지막 사건으로 가린다:
#   일부러 내림(«model unloaded») → 끈다 · 엔진이 죽음 → 서버가 다음 요청에 다시 띄우므로 두되, 죽은 채 NANO_IDLE_S 가 지나면 끈다.
set -uo pipefail
UNIT="${1:?유닛 이름}"
. "$(dirname "$0")/nano-args.sh"
[ "$(systemctl --user is-active "$UNIT")" = active ] || exit 0
st=$(curl -sf -m 5 127.0.0.1:8095/v1/models | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"][0]["status"]["value"])' 2>/dev/null) || exit 0
[ "$st" = unloaded ] || exit 0

inv=$(systemctl --user show -p InvocationID --value "$UNIT")
[ -n "$inv" ] || exit 0
# 마지막 사건: "<unix 초> <idle|crash|load>"
last=$(journalctl --user "_SYSTEMD_INVOCATION_ID=$inv" -o short-unix --no-pager 2>/dev/null | awk '
	/\[server\] model unloaded/                                                  { e = "idle" }
	/\[server\] (warning: the engine (stopped unexpectedly|exited)|error: engine reported)/ { e = "crash" }
	/\[server\] (weights  loaded|engine running again)/                          { e = "load" }
	e != "" { split($1, t, "."); ts = t[1]; ev = e; e = "" }
	END { if (ev != "") print ts, ev }')
read -r ts ev <<<"$last"
case "${ev:-}" in
idle)
	echo "나노 무게가 내려갔다(유휴) — $UNIT 를 끈다"
	systemctl --user stop "$UNIT" ;;
crash)
	age=$(( $(date +%s) - ts ))
	if [ "$age" -ge "$NANO_IDLE_S" ]; then
		echo "나노 엔진이 죽은 채 ${age}초 — $UNIT 를 끈다"
		systemctl --user stop "$UNIT"
	fi ;;
'')
	# 기록을 못 읽음(순환 · 권한) — 떠 있은 지 NANO_IDLE_S 의 두 배가 넘었으면 예전처럼 끈다(내려간 유닛을 영영 남기지 않게)
	up=$(( $(cut -d. -f1 /proc/uptime) - $(systemctl --user show -p ActiveEnterTimestampMonotonic --value "$UNIT") / 1000000 ))
	if [ "$up" -ge $(( NANO_IDLE_S * 2 )) ]; then
		echo "나노 무게가 내려갔다(기록 없음 · 뜬 지 ${up}초) — $UNIT 를 끈다"
		systemctl --user stop "$UNIT"
	fi ;;
esac
exit 0
