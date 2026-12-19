#!/usr/bin/env bash
# nano-drop-cache.sh — 나노 유닛이 뜨기 직전(ExecStartPre) 리눅스 파일 캐시를 비운다(정본 = vibe-ai hosts/nano-install).
# [WHY 2026-12-19] 사용자 «이건 왜 오류난거지» → «둘 다 고쳐 줘». GB10 은 GPU 와 램이 한 메모리인데 cudaMemGetInfo 는 언제든 비울 수 있는
#   파일 캐시를 «쓰는 중»으로 센다. Basalt 는 뜰 때 그 값으로 카드 몫(무게 · KV 풀 · 프롬프트 읽기 작업 자리)을 한 번 나누므로,
#   gpu1 에서 캐시 54GB 가 남아 있던 날 «비어 있음 62.7GB / 램 가용 116GB»로 계획했고, 무게 50.5GiB + KV 7.2GiB 뒤 남은 2GB 남짓에
#   5.2만 토큰 프롬프트가 안 들어가 엔진이 죽었다(no room on the card for the prompt path · 6~607 MiB short).
#   ⇒ 뜨기 전에 깨끗한 페이지 캐시만(echo 1 — 더러운 페이지 · dentry 는 그대로) 비운다. 같은 상자의 잡은 다음 읽기가 디스크로 갈 뿐이다.
#   암호 없는 sudo 가 없으면 경고만 하고 그냥 뜬다(유닛의 ExecStartPre=- 라 실패해도 막지 않는다).
set -uo pipefail
mib() { awk -v k="$1:" '$1 == k { printf "%d", $2 / 1024 }' /proc/meminfo; }
before=$(mib MemFree); cached=$(mib Cached)
sync
if echo 1 | sudo -n tee /proc/sys/vm/drop_caches >/dev/null 2>&1; then
	echo "파일 캐시 비움 — 빈 메모리 ${before} → $(mib MemFree) MiB (캐시였던 것 ${cached} MiB)"
else
	echo "⚠ 파일 캐시를 못 비웠다(암호 없는 sudo 없음) — 빈 메모리 ${before} MiB · 캐시 ${cached} MiB 그대로 뜬다" >&2
fi
exit 0
