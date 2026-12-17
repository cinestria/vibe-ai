# qwen-relays.sh — 샌드박스 밖 중계 3종(읽기 전용 DB · 원격 작업 · 시험 DB 소켓)의 기동·내림 정본.
#   읽는 곳: bin/qwen-local(대화형 런처) · bin/qwen-local-bg(백그라운드 작업 실행기 — 스튜디오 /agent 가 등록한 잡).
# [WHY 2026-12-10] 백그라운드 작업(bin/agent-bg 로 등록)도 돌는 동안 원격 중계·DB 읽기 중계·시험 DB 소켓이 필요하다. 그 기동부는
#   예전엔 bin/qwen-local 안에만 있었다 — 두 곳에 복사하면 소켓 경로·토큰 넘김·ready 판정 중 한쪽만 고쳐져 갈라진다 ⇒ 한 곳에 두고
#   두 호출자가 source 한다(복사 금지).
# 🔑 호출자가 정할 것(함수 부르기 전에): ROOT(런처가 있는 저장소 — scripts/src 의 중계 스크립트) · WORKDIR(원격 중계의 git 폴더) ·
#   DBSOCK · ROPSOCK · PGSOCK(유닉스 소켓 경로 — 빈 값이면 그 중계는 끔) · PGDIR(시험 DB 소켓 폴더 · 빈 값이면 없음) ·
#   QWEN_LOCAL_PG_DB(시험 DB 이름) · GPORT(원격 중계 exec 3단 판정의 Granite 주소) · QWEN_LOCAL_RUN_ID(기록용).
#   끄는 손잡이도 예전 그대로: QWEN_LOCAL_NO_DB=1 · QWEN_LOCAL_NO_REMOTE=1.
# 🔑 qwen_relays_start 가 세우는 것: DB_ENV · ROP_ENV(실행 명령에 실을 K=V 배열) · DBRO_OK · ROP_OK · PG_OK · RELAY_PIDS(내릴 pid 들).
#   qwen_relays_stop = RELAY_PIDS 를 죽이고 PGDIR 을 지운다 — 두 호출자 모두 끝날 때 부른다(qwen-local 의 trap · qwen-local-bg 의 trap).
#   중계 스스로도 부모 pid 를 보고 죽는다(각 중계 스크립트의 setInterval) — 이건 그 위의 안전판이다.
# 사용: source bin/lib/qwen-relays.sh && qwen_relays_start && … 명령 … && qwen_relays_stop
DB_ENV=(); DBRO_OK=""; ROP_ENV=(); ROP_OK=""; PG_OK=""; RELAY_PIDS=()

qwen_relays_start() {
  # [WHY 2026-12-11] 샌드박스 밖 런처의 임시 파일(샌드박스 프로필·설정·중계 출력)은 모델이 쓸 수 없는 곳에 둔다 — TMPDIR 은
  #   모델 쓰기 범위(실행 폴더 tmp/ · /private/var/folders)라, 런처가 만든 뒤 sandbox-exec·claude 가 읽기 전에 바꿔치기하면
  #   샌드박스 규칙 자체를 모델이 정한다. qwen-local/.priv(0700)는 어느 샌드박스의 쓰기 범위에도 없다(실행 폴더·워크트리 밖).
  local PRIV="$QBASE/.priv"; mkdir -p -m 700 "$PRIV"
  # ── 읽기 전용 DB 중계 ─────────────────────────────────────────────────
  # [WHY 2026-12-07] 사용자 「Db 읽기는 가능해야 할거 같은데 그래야 스스로 디버깅이 가능하니깐」 — 모델 쪽 겹(.env 거부·env -i·네트워크)은
  #   그대로 두고, 비밀값을 가진 중계가 127.0.0.1 에서 SQL 만 받는다(대상 설정 relays.db_read.broker). 모델은 bin/db-ro-agent 로 부른다.
  if [ -z "${QWEN_LOCAL_NO_DB:-}" ] && [ -n "${DBSOCK:-}" ]; then
    DBTOK="$(openssl rand -hex 16)"
    DBOUT="$(mktemp "$PRIV/qwen-local-db.XXXXXX")"
    # [WHY 2026-12-11] 중계 본체는 대상 저장소의 것(대상 설정 relays.db_read.broker · 비밀값 .env 도 거기) — 그 저장소에서 띄운다.
    (cd "$VIBE_AI_TARGET" && DB_RO_BROKER_TOKEN="$DBTOK" DB_RO_BROKER_SOCKET="$DBSOCK" exec bun run "$VA_DB_BROKER") >"$DBOUT" 2>&1 &
    RELAY_PIDS+=($!)
    for _ in $(seq 1 80); do [ -s "$DBOUT" ] && break; sleep 0.1; done
    if [ "$(head -1 "$DBOUT")" = ready ]; then
      # 토큰은 경로에 — 이름에 TOKEN 이 든 변수는 CLAUDE_CODE_SUBPROCESS_ENV_SCRUB 가 셸에서 지웠다(실측)
      DB_ENV=(QWEN_LOCAL_DB="http://db/$DBTOK" QWEN_LOCAL_DB_SOCK="$DBSOCK"); DBRO_OK=1
      echo "🗄  DB 읽기 중계 $DBSOCK (읽기 전용 · bin/db-ro-agent)"
    else
      echo "⚠ DB 중계 기동 실패 — DB 읽기 없이 진행: $(head -c 300 "$DBOUT")" >&2
    fi
    rm -f "$DBOUT"
  fi
  # ── 원격 작업 중계 ───────────────────────────────────────────────────
  # [WHY 2026-12-11] 사용자 설계 — Qwen 이 gpu2·gpu1 에서 대상 저장소의 연구 잡을 돌리되 일반 ssh 는 없다. 모델은 bin/remote-op-agent 의
  #   고정 동사(대상 설정이 정한 것 — 예 jobs·log·result·submit·cancel·sync·push·exec)만 부르고, ssh 키·ssh 실행은 이 샌드박스 밖 중계만 쥔다.
  #   exec 의 3단 판정(Granite)은 GPORT 터널을 쓴다 — 터널이 없으면 그 단계는 전부 거부.
  if [ -n "${ROPSOCK:-}" ]; then
    ROPTOK="$(openssl rand -hex 16)"
    ROPOUT="$(mktemp "$PRIV/qwen-local-rop.XXXXXX")"
    # [WHY 2026-12-11] 중계 틀 = 이 저장소 relay/ · 동사 정의 = 대상 설정 relays.remote_op.core(REMOTE_OP_CORE) · 정책 = 대상 설정 settings.json.
    REMOTE_OP_CORE="$VA_ROP_CORE" REMOTE_OP_POLICY="$VIBE_AI_TARGET_CONFIG/settings.json" REMOTE_OP_TARGET="$VIBE_AI_TARGET" REMOTE_OP_DATA="$QBASE" \
    REMOTE_OP_BROKER_TOKEN="$ROPTOK" REMOTE_OP_BROKER_SOCKET="$ROPSOCK" REMOTE_OP_GIT_DIR="$WORKDIR" REMOTE_OP_GUARD_URL="http://127.0.0.1:${GPORT:-18434}" \
      QWEN_LOCAL_RUN_ID="${QWEN_LOCAL_RUN_ID:-}" bun run "$ROOT/relay/remote-op-broker.mjs" >"$ROPOUT" 2>&1 &
    RELAY_PIDS+=($!)
    for _ in $(seq 1 80); do [ -s "$ROPOUT" ] && break; sleep 0.1; done
    if [ "$(head -1 "$ROPOUT")" = ready ]; then
      ROP_ENV=(QWEN_LOCAL_REMOTE="http://rop/$ROPTOK" QWEN_LOCAL_REMOTE_SOCK="$ROPSOCK"); ROP_OK=1
      echo "🛰  원격 작업 중계 $ROPSOCK (고정 동사 · bin/remote-op-agent · 기록 remote.jsonl)"
    else
      echo "⚠ 원격 중계 기동 실패 — 원격 작업 없이 진행: $(head -c 300 "$ROPOUT")" >&2
    fi
    rm -f "$ROPOUT"
  fi
  # ── 로컬 시험 DB 중계 ─────────────────────────────────────────────────
  # [WHY 2026-12-07] 사용자 「맥에만 테스트 db 두는게 맞긴하네」 — PG 통합 시험(`cargo test … -- --ignored` · *.pg.test.ts)을 모델이 직접 돌려
  #   스스로 디버깅하게 한다. 샌드박스는 루프백 TCP 를 막으므로 유닉스 소켓 → 127.0.0.1:54322(로컬 docker) 로 잇는다.
  #   DB 는 런 전용(bin/db-local run-db) — 표를 비우는 시험이 다른 런·사람의 행을 지우지 않는다. 주소는 LOCAL_PG_URL 하나.
  if [ -n "${PGSOCK:-}" ]; then
    PGOUT="$(mktemp "$PRIV/qwen-local-pg.XXXXXX")"
    bun run "$ROOT/relay/pg-sock-forward.mjs" "$PGSOCK" >"$PGOUT" 2>&1 &
    RELAY_PIDS+=($!)
    for _ in $(seq 1 80); do [ -s "$PGOUT" ] && break; sleep 0.1; done
    if [ "$(head -1 "$PGOUT")" = ready ]; then
      # [WHY 2026-12-07] 자격(userinfo) 없는 꼴로 넘긴다 — CLAUDE_CODE_SUBPROCESS_ENV_SCRUB 가 값에 `사용자:비번@` 가 든 변수를
      #   모델의 Bash 에서 지운다(실측: 길이 0). 엔진 local_test_pg_url() 이 로컬 컨테이너 자격을 붙인다(test_pg.rs ③).
      #   ⚠ 스튜디오 *.pg.test.ts(postgres.js)는 소켓에 path 옵션이 필요하고 자격도 못 채워 모델 셸에서는 안 붙는다 — 확인 명령(TCP)이 돌린다.
      DB_ENV+=(LOCAL_PG_URL="postgresql://localhost/$QWEN_LOCAL_PG_DB?host=$PGDIR")
      PG_OK=1
      echo "🐘 시험 DB $QWEN_LOCAL_PG_DB (로컬 컨테이너 · 소켓 중계 $PGSOCK)"
    else
      echo "⚠ 시험 DB 중계 기동 실패 — PG 시험 없이 진행: $(head -c 300 "$PGOUT")" >&2
    fi
    rm -f "$PGOUT"
  fi
}

qwen_relays_stop() {
  local p
  for p in ${RELAY_PIDS[@]+"${RELAY_PIDS[@]}"}; do kill "$p" 2>/dev/null; done
  RELAY_PIDS=()
  [ -n "${PGDIR:-}" ] && rm -rf "$PGDIR"
  PGDIR=""
}