#!/usr/bin/env bash
# nano-idle.sh <유닛> — 미스트랄 5 나노 유휴 내림(gpu2 · 타이머 <units>-nano-idle 이 1분마다 부른다 · 정본 = vibe-ai hosts/gpu2-nano-install).
# [WHY 2026-12-18] vLLM 은 Basalt 의 --idle-unload 같은 내림이 없다 — 떠 있는 동안 무게 58GiB + KV 를 쥐어 같은 호스트의 잡 · Basalt 자리를
#   먹는다 ⇒ 요청이 NANO_IDLE_S 초 동안 없으면(돌고 있는 · 기다리는 요청 0 · 끝난 요청 수 그대로) 유닛을 내린다. 다음 요청이 다시 띄운다
#   (앱 llm-backend serviceBase · bin/qwen-local).
set -uo pipefail
UNIT="${1:?유닛 이름}"
D="$(cd "$(dirname "$0")" && pwd)"
. "$D/nano-args.sh"
S="$D/.idle-state"
[ "$(systemctl --user is-active "$UNIT")" = active ] || { rm -f "$S"; exit 0; }
now=$(date +%s)
# 아직 뜨는 중(무게 적재 · 컴파일)이면 시계를 처음부터 — 몇 분 걸린다.
m=$(curl -sf -m 5 127.0.0.1:8095/metrics) || { echo "$now -" >"$S"; exit 0; }
busy=$(awk '/^vllm:num_requests_(running|waiting)[{ ]/ {s+=$NF} END {print (s > 0) ? 1 : 0}' <<<"$m")
served=$(awk '/^vllm:request_success_total[{ ]/ {s+=$NF} END {printf "%d", s}' <<<"$m")
read -r t0 last <"$S" 2>/dev/null || { t0=$now; last=-; }
if [ "$busy" = 1 ] || [ "$served" != "$last" ]; then
	echo "$now $served" >"$S"
	exit 0
fi
if [ $((now - t0)) -ge "$NANO_IDLE_S" ]; then
	echo "나노 유휴 $((now - t0))초 — $UNIT 를 내린다"
	rm -f "$S"
	systemctl --user stop "$UNIT"
fi
