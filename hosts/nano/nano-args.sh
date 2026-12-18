# nano-args.sh — 미스트랄 5 나노(gpu2 · vLLM) 판 · 인자 정본. 읽는 곳: hosts/gpu2-nano-install.
# [WHY 2026-12-18] 사용자 «Code 와 챗에서 Qwen4 말고 미스트랄5 나노 선택» → «GB10 용 커널 포팅». Basalt 0.8.0 은 이 아키텍처를 모르고,
#   기준 구현(Mistral 의 vLLM 포크)은 MXFP4 전문가 · 희소 MQA 커널을 SM90 · SM100 에만 열어 GB10(SM121)에서 뜨지 않았다(TRIED).
#   GB10 길 = vllm-gb10.patch(세 곳): 전문가 → Hopper 와 같은 Humming 경로(실행 중 nvcc 로 sm_121a 컴파일 · clamped ReLU² 지원) ·
#   희소 MQA → Triton 커널. 선형층은 --kernel-config linear_backend=humming(Marlin 은 미리 빌드본에 sm_120 바이너리가 없다).
#   미리 빌드된 바이너리(_C · _moe_C · FA2)는 CUDA 13.2 로 빌드돼 일부 커널이 PTX(sm_80)만 있다 — gpu2 드라이버(CUDA 13.0)는 그 PTX 를
#   못 읽는다(cudaErrorUnsupportedPtxVersion) ⇒ _C · _moe_C 는 gpu2 의 nvcc 13.0 으로 다시 빌드하고(sm_120 바이너리 + 13.0 PTX),
#   FA2 를 쓰는 곳은 비전 인코더뿐이라 그쪽만 --mm-encoder-attn-backend TORCH_SDPA 로 비켜 간다(FA2 빌드는 몇 시간).
#   실측(노트 m5n2gb): 무게 58.4GiB · 뜨는 데 약 2분 · 생성 초당 약 30토큰(MTP 3 · CUDA 그래프) · /v1/messages 도구 호출 · 스트리밍 정상.
# 판을 바꿀 때: 포크 커밋 · 무게 판 · 패치를 함께 본다(패치가 안 붙으면 설치기가 멈춘다).
NANO_FORK_REPO='https://github.com/mistral/Mistral5-NemoChonk-Preview.git'
NANO_FORK_COMMIT='16916ca8d880553d3fa46e40715654c1b6d2f2c3'
# 미리 빌드 바이너리 = 포크가 고정한 upstream vLLM 커밋(포크 README)
NANO_PRECOMPILED_COMMIT='5443de9e975463966b139b7d0432f074b3f0cfc2'
NANO_HF_REPO='mistralai/NemoChonk-Nano-95B-A7B-Preview'
NANO_HF_REV='734979ee6f2e51b194a223139ce58b00f7a6dde2'
NANO_TORCH='2.14.0'
# 서빙 인자 — 문맥 131072 = app llm-backend NANO_CTX · bin/qwen-local CTX_WIN 과 같은 값.
#   샘플링 권장값(temperature 1 · top_p 1 · min_p 0.005)은 요청마다 앱이 보낸다(llm-chat-run modelParams).
NANO_MAX_LEN=131072
NANO_GPU_UTIL=0.62
NANO_ARGS=(
	--served-model-name mistral-5-nano --host 127.0.0.1 --port 8095
	--tokenizer-mode mistral --config-format mistral --load-format mistral
	--speculative-config '{"method": "mtp", "num_speculative_tokens": 3}'
	--reasoning-parser mistral --tool-call-parser mistral --enable-auto-tool-choice
	--kernel-config '{"linear_backend": "humming"}' --mm-encoder-attn-backend TORCH_SDPA
	--max-model-len "$NANO_MAX_LEN" --max-num-seqs 4 --gpu-memory-utilization "$NANO_GPU_UTIL"
)
# 유휴 내림 — 요청이 이만큼(초) 없으면 유닛을 내린다(지연 적재가 없어 떠 있는 동안 무게 58GiB + KV 를 쥔다).
NANO_IDLE_S=900
