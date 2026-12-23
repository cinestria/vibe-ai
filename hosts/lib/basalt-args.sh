# basalt-args.sh — Basalt(Qwen4-35B-A3B NVFP4) 서버 인자 정본. 모든 호스트(gpu1·gpu2 …)가 같은 값으로 뜬다.
#   읽는 곳: hosts/gpu1-services-install(gpu1 · <units>-basalt) · hosts/gpu2-llm-install(gpu2 · <units>-basalt) — <units> = ~/.config/vibe-ai/machine.json.
# [WHY 2026-12-09] 사용자 «gpu2에도 Qwen4 를 설치해서 …». 인자를 설치기마다 따로 적으면 한쪽만 고쳐져 호스트들이
#   다른 서버가 된다(스튜디오는 요청마다 어느 쪽으로 갈지 고르므로 같은 질문의 답이 호스트에 따라 달라진다) ⇒ 한 곳에 둔다.
# 🔑 인자 근거: --resident-budget-gib 4 = 램 쪽 전문가 보충본 상한(사용 69.8→50.5GB, 속도 그대로 · 노트 1q31qf) ·
#   --fit-max-tokens = 맥락 끝 요청을 400 으로 버리지 않고 max_tokens 를 줄인다 · --vision dynamic = 이미지 입력 ·
#   --lazy --idle-unload 300 = 첫 요청에 올리고 5분 놀면 내린다(같은 호스트의 배치 잡과 메모리를 나눠 쓴다 · 올라간 몫은
#   잡 대기열이 GPU 를 쥔 규약 밖 프로세스로 실측해 예산에서 뺀다).
# [WHY 2026-12-09] 0.7.1 → 0.7.2(사용자 «올려봐»). 0.7.2 는 --max-running 기본을 1 로 내렸다 ⇒ 명시 4(스튜디오 /llm·/agent·
#   llm-local 동시 요청 · 4 동시 166~190 t/s 실측). --script-filter auto = 프롬프트에 없는 문자 체계(한자·가나) 억제 —
#   같은 한국어 5문항에서 0.7.1 은 2/5 답에 한자가 섞였고 0.7.2+auto 는 0/5 · gpu2 실측.
#   🔴 `ban-cjk` 는 쓰지 말 것 — 한글까지 막아 한국어 질문에 영어로만 답했고(한글 0/61·0/162·0/259), --lazy 첫 응답은
#   깨진 글자였다(여러 호스트 운영에 올렸다가 되돌림, 2026-12-09).
#   0.7.2 디렉터리엔 .venv 가 없다(첫 요청에서 `No module named 'regex'` 로 죽음) ⇒ 두 설치기가 requirements.txt 로 만든다.
# [WHY 2026-12-11] 0.7.2 → 0.7.3(사용자 «basalt 0.7.3 업데이트할 만한지»). gpu2 같은 조건 A/B: 9천 토큰 읽기 6.7k ↔ 6.8k t/s(같음) ·
#   생성 ~80 ↔ ~82 t/s · 동시 4요청 7.1 ↔ 6.4초(짧은 프롬프트가 생성 창에 끼는 변경) · GPU 메모리 21.97 ↔ 22.05GB · Qwen 끝-대-끝 정답.
#   플래그·팩 형식 그대로(v2). 되돌림 = 이 줄을 0.7.2 로 + hosts/gpu2-llm-install · hosts/gpu1-services-install.
# [WHY 2026-12-16] 0.7.3 → 0.8.0(사용자 «basalt 0.8 … 올릴만한 가치가 있는지» → «올려»). gpu2 번갈아 A/B(0.7.3·0.8·0.7.3·0.8 · 백테 부하 중):
#   생성 +13~19%(코드 116~145 → 141~153 t/s) · 동시 4요청 12.7~13.2 → 10.3~10.9초 · 읽기 같음 · 메모리 같음(GPU 21.4GB) ·
#   수학 high 33/36 ↔ 34/36 · 코딩 10/12 ↔ 10/12 · 도구 호출 5/5 ↔ 5/5. 우리 인자 중 0.8 에서 없어진 것 없음 · 팩 형식 v2 그대로.
#   한국어 답의 중국어 섞임은 두 판 다 남는다(생각 high · 6/32 ↔ 10/32 · 못 가름). 0.8 은 requirements.txt 가 없다 → 두 설치기의 venv 줄.
#   받은 묶음은 서명된 release.json 의 SHA-256 으로 확인. 되돌림 = 이 줄을 0.7.3 으로 + 두 설치기.
# [WHY 2026-12-19] 0.8.0 → 0.9.0(사용자 «Basalt 0.9 … 확인해봐» → «옮겨 줘»). 0.9 는 미스트랄 5 나노를 공식 지원해 나노도 같은 묶음으로 돈다
#   (hosts/nano/nano-args.sh). Qwen4 쪽 변경 = 도구 호출 뒤 대화 이어 가기 4/8 → 8/8 · 32,768 칸 넘는 긴 입력 정확도 수정 · 긴 읽기 중 짧은
#   요청 먼저 · 리눅스 45% RAM 상한 없앰(릴리스 노트). serve 인자는 0.8 에 있던 것이 하나도 안 빠졌다(--pool-spread · --reasoning-wrap-up 만 새로) ·
#   팩 형식 v2 그대로 · 드라이버 580 이상(두 호스트 580.x). 받은 묶음은 release.json 의 SHA-256 으로 확인. 되돌림 = 이 줄을 0.8.0 으로 + 두 설치기.
# [WHY 2026-12-20] 0.9.0 → 0.10.0(사용자 «basalt 0.10 새버전 나왔는데 설치하고»). 0.10 = 나노 어텐션 · 드래프터 빨라짐 · 긴 프롬프트를 패스로 ·
#   Muse Glimmer 1.5 지원. 팩 형식 v2 · 설정 v2 그대로. 받은 묶음은 release.json 의 SHA-256 으로 확인. 되돌림 = 이 줄을 0.9.0 으로 + 두 설치기.
# [WHY 2026-12-23] 0.10.0 → 0.11.0(사용자 «basalt 0.11 이 나왔는데 올릴만 한가» → «시험하고 올려 줘»). 번갈아 두 판씩(gpu2 나노 · gpu1 Qwen4):
#   나노 한 요청 +24~29%(대화 38 → 48 · 코드 48 → 62 t/s) · 동시 4 합계 83 → 106 · Qwen4 한 요청 +6~10% · 동시 4 합계 199 → 213 t/s ·
#   도구 호출 5/5 그대로 · 18만~19만 토큰 입력과 그 뒤 짧은 요청 정상 · 메모리 같음. 빠진 인자 없음 · 팩 형식 v2 그대로.
#   🔴 `--kv-disk` 는 켜지 말 것 — 0.11.0 은 약 20만 토큰을 읽은 뒤 `verify: timed out` 으로 엔진이 죽는다(basalt 이슈 4161 · 4199 · Windows 신고).
#   받은 묶음은 release.json 의 SHA-256 으로 확인. 되돌림 = 이 줄을 0.10.0 으로 + nano-args.sh 의 커밋 + 세 설치기.
BASALT_VERSION_DIR='basalt/basalt-v0.11.0-linux-arm64'
BASALT_PACK='basalt-models/Qwen4-35B-A3B-NVFP4.basalt'
# [WHY 2026-12-10] 사용자 «1M 안 쓸 이유가 없다» — KV 는 공용 풀(elastic)이라 세션이 실제로 쓴 만큼만 잡는다(실측 128K 때 `kv 0.1/6.1GiB elastic
#   slots=4 ceiling=524288`). 1M = 상한만 올라간다: 짧은 작업은 메모리 그대로, 네 슬롯이 다 차는 최악은 ~50GiB(128K 실측 비례 · 잡 대기열이
#   규약 밖 실측으로 예산에서 뺀다). Qwen4-35B-A3B 문서 상한 = 1,048,576(docs/models/qwen4-35b-a3b.md). 짝 = bin/llm-local 의 CLAUDE_CODE_* 창.
BASALT_ARGS='--port 8091 --max-context 1048576 --kv int8 --ple-io ram --resident-budget-gib 4 --fit-max-tokens --vision dynamic --alias qwen4-35b-a3b --lazy --idle-unload 300 --max-running 4 --script-filter auto'
