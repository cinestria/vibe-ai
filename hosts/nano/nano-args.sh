# nano-args.sh — 미스트랄 5 나노(gpu2 · Basalt) 팩 · 인자 정본. 읽는 곳: hosts/gpu2-nano-install.
# [WHY 2026-12-18] 사용자 «Code 와 챗에서 Qwen4 말고 미스트랄5 나노 선택» — 처음엔 Mistral 의 vLLM 포크 + GB10 패치로 돌렸다(TRIED).
# [WHY 2026-12-19] 사용자 «Basalt 0.9 … 확인해봐» → «옮겨 줘». Basalt 0.9.0 이 나노(`mistral5`)를 공식 지원 ⇒ Qwen4 와 같은 묶음
#   (hosts/lib/basalt-args.sh 의 BASALT_VERSION_DIR)으로 돈다. gpu2 실측(노트 m5n2gb): 적재 4.7초(vLLM 약 2분) · 한 요청 46~55 t/s(vLLM 약 30) ·
#   동시 4 합계 87 t/s(vLLM 약 86) · 도구 호출 시험 전부 통과 · 어려운 판 점수는 vLLM 과 우연 차이 안. GB10 패치 · 다시 빌드가 다 없어졌다.
# 팩 = Mistral 공식 무게(고정 판)를 Basalt 소스(묶음과 같은 커밋 · 배포 묶음엔 변환기가 없다)의 변환기로 바꾼 것
#   (MXFP4 전문가 + MXFP8 투영 · 55.15GiB · 약 2분). 판을 바꿀 때: BASALT_VERSION_DIR 와 NANO_BASALT_COMMIT 를 같이 —
#   커밋이 묶음의 release.json 과 다르면 설치기가 멈춘다.
NANO_BASALT_REPO='https://github.com/jesdga95/basalt.git'
NANO_BASALT_COMMIT='e013a79b3a598630784c716f058a0db1185e9f2e'   # v0.9.0
NANO_HF_REPO='mistralai/NemoChonk-Nano-95B-A7B-Preview'
NANO_HF_REV='734979ee6f2e51b194a223139ce58b00f7a6dde2'
NANO_PACK='Mistral-5-Nano-Preview-MXFP4.basalt'
# 서빙 인자 — 문맥 1048576 = app llm-backend NANO_CTX · bin/llm-local CTX_WIN 과 같은 값. 샘플링 권장값(temperature 1 · top_p 1 ·
#   min_p 0.005)은 팩에 들어 있고 앱도 요청마다 보낸다. MTP 는 기본(--spec 4). --fit-max-tokens = Claude Code 의 max_tokens 32000 이
#   맥락 끝에서 400 이 되지 않게 줄인다. --lazy 는 쓰지 않는다 — 유닛은 앱이 자리를 본 뒤 띄우므로 뜨자마자 올린다.
# [WHY 2026-12-19] 사용자 «미스트랄5는 128k 컨텍스트 밖에 지원안해?» → «1M으로 올려 줘». 모델 학습 길이 = 1,048,576(params.json ·
#   Basalt 상한). 128K 는 vLLM 때 KV 를 미리 잡아야 해서 정한 값이었다. Basalt 는 KV 가 위치당 약 6.4KB(1M 을 다 채워도 6.4GiB ·
#   상태 201MiB/슬롯)이고 공용 풀이라 쓴 만큼만 잡는다. 대가 = 긴 프롬프트는 읽기가 느려진다(길수록 읽기 속도가 떨어짐).
NANO_MAX_LEN=1048576
# 유휴 내림 — 요청이 이만큼(초) 없으면 Basalt 가 무게를 내리고(--idle-unload), 유휴 타이머(nano-idle.sh)가 내려간 것을 보고 유닛을 끈다.
NANO_IDLE_S=900
NANO_ARGS=(
	--host 127.0.0.1 --port 8095 --alias mistral-5-nano
	--max-context "$NANO_MAX_LEN" --max-running 4 --vision dynamic --fit-max-tokens
	--idle-unload "$NANO_IDLE_S"
)
