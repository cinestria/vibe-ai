#!/usr/bin/env python3
"""qwen-local 명령 검사기 — Claude Code PreToolUse 훅(Bash). 로컬 모델이 내린 셸 명령을 허용·확인요청·거부로 가른다.

[WHY 2026-12-06] 사용자: 「클로드 토큰 떨어졌을 때 명령을 직접 내리긴 해야 하거든」 — 그때 gpu1 로컬 모델(Basalt Qwen4)이
  이 저장소에서 Claude Code 를 몬다. 평소 Claude 의 판단이 맡던 «이 명령 괜찮나»를 대신할 것이 필요하다. 세 단계:
  1. 확정 거부(정규식) — 저장소·이력 파괴, 원격 푸시·배포, 비밀 파일, 권한 상승. 모델을 부르지 않는다(확률 판정에 맡기지 않는다).
  2. 확정 허용 — 연결·리다이렉트·치환이 하나도 없는 «읽기·빌드·테스트» 한 줄(ls · grep · git status · cargo test …).
  3. 나머지 = 로컬 검사 모델(gpu1 ollama Granite Guardian 4.1 8B, 대화 맥락 없이 명령+기준만)이 allow / ask / deny. 모델이 답을 못 하거나 형식이
     틀리면 ask(사람이 승인) — 실패를 허용으로 넘기지 않는다.
  판정은 모두 `$VIBE_AI_DATA/qwen-local/guard.jsonl` 에 남는다(나중에 «무엇을 막았나» 를 읽는다).
[WHY 2026-12-10] 규칙 목록(확정 거부·확인·허용·Granite 기준문)은 코드가 아니라 `.local_llm/settings.json` 의 `bash`·`granite` 절이 쥔다 — 코드는 기계장치만.
  🔴 정책은 «이 훅이 있는 저장소(본 체크아웃)»의 파일만 읽는다(Qwen 의 워크트리 사본은 효력 없음). 파일이 없거나 깨졌거나 정규식이 안 컴파일되면
  fail-loud = 모든 명령 거부(빈 목록·허용으로 떨어지지 않는다).
⚠ 이 검사기는 회색지대 거르개다. 진짜 사고(밖으로 전송 · 저장소 밖 쓰기)는 샌드박스와 settings 의 deny 가 막는다(`settings.json`).
⚠ 입력 형식: stdin = {"tool_name","tool_input":{"command"},"cwd",...}. 출력 = hookSpecificOutput.permissionDecision.
"""
import hashlib
import json, shlex
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

GUARD_URL = os.environ.get("QWEN_LOCAL_GUARD_URL", "http://127.0.0.1:18434").rstrip("/")
# 맥 로컬 검사 서버(hosts/mac-guard) — 기본은 쓰지 않는다(빈 값). 2026-12-10 실측: 같은 GGUF·같은 기준으로 판정 97.1% 일치·위험 8/8 거부였지만
#   명령 하나(두 기준 동시) 중앙값 맥 1.92초 vs gpu1 터널 1.57초 — 맥 Metal 계산이 터널 왕복보다 느렸다. 켜려면 이 변수에 주소를 준다.
LOCAL_GUARD_URL = os.environ.get("QWEN_LOCAL_GUARD_LOCAL_URL", "").rstrip("/")  # gpu1 ollama 터널(bin/qwen-local)
# [WHY 2026-12-12] 모델 관문(gpu1 gate/vibe-gate.mjs) — 관문이 모델 응답을 넘기면서 Bash 호출마다 Granite 점수를 미리 만들어
#   tool_use id 로 적어 둔다(Claude Code auto mode(권한 자동 판정)의 «서버 검토»와 같은 나눔). 이 훅은 그 점수를 받아 집행만 한다. 주소가 없으면 예전 길.
GATE_URL = os.environ.get("QWEN_LOCAL_GATE_URL", "").rstrip("/")
# 토큰은 파일 경로로 받는다 — Claude Code 의 하위 프로세스 환경 정리(CLAUDE_CODE_SUBPROCESS_ENV_SCRUB)가 «토큰» 같은 이름의 값을 훅에서도
#   지울 수 있다(실측 2026-12-12: 관문 주소는 왔는데 판정을 못 받고 직접 길로 갔다).
#   경로 이름에도 «TOKEN» 을 넣지 않는다(실측: QWEN_LOCAL_GATE_TOKEN_FILE 도 안 왔다 → 401). 없으면 기본 자리.
GATE_TOKEN_FILE = os.environ.get("QWEN_LOCAL_GATE_CONF") or os.path.expanduser("~/.config/vibe-ai/gate-token")


def gate_token() -> str:
    try:
        return open(GATE_TOKEN_FILE, encoding="utf-8").read().strip() if GATE_TOKEN_FILE else ""
    except OSError:
        return ""
# [WHY 2026-12-11] vibe-ai 로 떼어 냄 — 기록·승인 기억은 데이터 폴더(VIBE_AI_DATA · 기본 ~/.local/share/vibe-ai) 아래 qwen-local/.
DATA = os.path.join(os.path.expanduser(os.environ.get("VIBE_AI_DATA") or "~/.local/share/vibe-ai"), "qwen-local")
LOG = os.path.join(DATA, "guard.jsonl")
# [WHY 2026-12-06] 스튜디오 「로컬 에이전트」(사용자: 확인 명령은 「화면에 승인 카드」) — `claude -p` 에는 승인 창이 없어 ask 가 곧 거부다.
#   그래서 이 훅이 직접 스튜디오에 승인을 청하고 결정이 날 때까지 기다린다(최대 APPROVAL_WAIT 초 · 넘기면 거부).
#   주소가 없으면(터미널 qwen-local) 예전처럼 ask 를 그대로 돌려 Claude Code 의 승인 창이 묻는다.
APPROVAL_URL = os.environ.get("QWEN_LOCAL_APPROVAL_URL", "").rstrip("/")
RUN_ID = os.environ.get("QWEN_LOCAL_RUN_ID", "")
# [WHY 2026-12-10] 사용자 «그 세션에서 허용했던 건 기억해 놨다가 자동으로 허용». 사람이 승인 카드에서 «허용» 한 명령을 범위(연속 실행 사슬 · 아니면 실행)별로
#   적어 두고, 같은 범위에서 «글자 그대로 같은 명령»(공백만 정리)이 다시 오면 묻지 않는다. 확정 거부(deny 정규식)는 이보다 먼저라 기억으로 풀리지 않는다.
APPROVAL_SCOPE = re.sub(r"[^\w.-]", "_", os.environ.get("QWEN_LOCAL_APPROVAL_SCOPE", "") or RUN_ID)
REMEMBER_DIR = os.path.join(DATA, "approved")


def _norm(cmd: str) -> str:
    return re.sub(r"\s+", " ", cmd.strip())


def remembered(cmd: str) -> bool:
    if not APPROVAL_SCOPE:
        return False
    try:
        with open(os.path.join(REMEMBER_DIR, APPROVAL_SCOPE + ".jsonl"), encoding="utf-8") as f:
            n = _norm(cmd)
            return any(json.loads(l).get("cmd") == n for l in f if l.strip())
    except (OSError, ValueError):
        return False


def remember(cmd: str, note: str) -> None:
    if not APPROVAL_SCOPE:
        return
    try:
        os.makedirs(REMEMBER_DIR, exist_ok=True)
        with open(os.path.join(REMEMBER_DIR, APPROVAL_SCOPE + ".jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "run": RUN_ID or None, "cmd": _norm(cmd), "note": note}, ensure_ascii=False) + "\n")
    except OSError:
        pass
APPROVAL_WAIT = 600

# ── 정책 파일(<대상 설정>/settings.json) ─────────────────────────────────────
# [WHY 2026-12-10] 경로는 모델이 바꿀 수 없는 곳에서 정한다(워크트리 사본이 끼어들 틈을 없앤다).
# [WHY 2026-12-11] vibe-ai 로 떼어 낸 뒤 = 대상 설정 폴더(VIBE_AI_TARGET_CONFIG). 이 훅의 환경은 실행기(bin/qwen-local)가 env -i 로
#   지은 Claude Code 프로세스의 것이다 — 모델의 Bash 가 바꾼 환경변수는 훅에 닿지 않는다. 없으면 경로 없음 → 정책 오류 → 전부 거부.
_CFG = os.environ.get("VIBE_AI_TARGET_CONFIG", "")
POLICY_PATH = os.path.realpath(os.path.join(_CFG, "settings.json")) if _CFG else ""


class PolicyError(Exception):
    pass


def load_policy(path: str = POLICY_PATH) -> dict:
    """정책 JSON → 컴파일된 dict. 어떤 오류든 PolicyError(호출자는 «전부 거부»로 바꾼다 — 빈 정책으로 돌지 않는다)."""
    try:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
        b, g = raw["bash"], raw["granite"]
        a = b["allow"]
        rx = lambda rows: [(re.compile(r["re"]), str(r["why"])) for r in rows]  # noqa: E731
        inrepo_ok = {r["re"] for r in b["deny"] if r.get("inrepo_ok")}
        P = {
            "deny": rx(b["deny"]), "force_ask": rx(b["force_ask"]), "deny_inrepo_ok": inrepo_ok,
            "single_target": re.compile(b["single_target_re"]), "meta": re.compile(a["shell_meta_re"]),
            "safe_first": set(a["safe_first"]), "safe_git": set(a["safe_git"]),
            "safe_pairs": [(h, set(s)) for h, s in a["safe_pairs"].items()],
            "node_bin_prefix": str(a["node_bin_prefix"]), "node_bin_tools": set(a["node_bin_tools"]),
            "db_client": str(a["agents"]["db_ro"]["client"]), "db_filters": set(a["agents"]["db_ro"]["pipe_filters"]),
            "rop_client": str(a["agents"]["remote_op"]["client"]), "rop_filters": set(a["agents"]["remote_op"]["pipe_filters"]),
            # 백그라운드 작업 등록기(2026-12-10) — 새 절이라 기본값으로 읽는다(정책 파일에 절이 없어도 기동은 된다: 클라이언트 경로만 안다).
            "agent_bg_client": str(a["agents"].get("agent_bg", {}).get("client", "bin/agent-bg")),
            "chain_sleep_max": int(a["agent_chain"]["sleep_max_s"]), "chain_max_pieces": int(a["agent_chain"]["max_pieces"]),
            "rc_max_pieces": int(a["read_chain"]["max_pieces"]), "rc_redirect": re.compile(a["read_chain"]["redirect_ok_re"]),
            "rc_sed": re.compile(a["read_chain"]["sed_print_re"]), "rc_npm_run": set(a["read_chain"]["npm_run_scripts"]),
            "rc_bunx": set(a["read_chain"]["bunx_tools"]),
            "chk_re": re.compile(a["repo_checks"]["cmd_re"]), "chk_exclude": set(a["repo_checks"]["exclude"]),
            "chk_forbidden": re.compile(a["repo_checks"]["forbidden_flags_re"]), "chk_bni_flags": set(a["repo_checks"]["build_notes_index_flags"]),
            "io_cmds": set(a["inrepo_ops"]["cmds"]), "io_flags": set(a["inrepo_ops"]["flags"]), "io_forbidden_re": str(a["inrepo_ops"]["forbidden_re"]),
            "commit_flags": set(a["git_commit"]["commit_flags"]), "add_forbidden": set(a["git_commit"]["add_forbidden"]),
            "commit_readonly": set(a["git_commit"]["readonly_subs"]),
            "g_model": str(g["model"]), "g_ctx": str(g["context"]), "g_crit": {k: str(v) for k, v in g["criteria"].items()},
            "g_nothink": str(g["prompt"]["nothink"]), "g_scoring": str(g["prompt"]["scoring"]), "g_user": str(g["prompt"]["user_turn"]),
            "g_cmd_max": int(g["prompt"]["command_max_chars"]), "g_options": dict(g["options"]), "g_timeout": float(g["timeout_s"]),
        }
        for k in ("deny", "force_ask", "safe_first", "safe_git", "safe_pairs"):
            if not P[k]:
                raise ValueError(f"{k} 가 비었다 — 빈 목록으로 돌지 않는다")
        for k in ("deny", "ask", "write"):
            if not P["g_crit"].get(k):
                raise ValueError(f"granite.criteria.{k} 없음")
        return P
    except Exception as e:  # noqa: BLE001 — 무엇이든 «정책을 못 믿음» 하나로
        raise PolicyError(f"{type(e).__name__}: {str(e)[:200]}") from e


try:
    POLICY, POLICY_ERR = load_policy(), ""
except PolicyError as _e:
    POLICY, POLICY_ERR = None, f"정책 파일 오류({POLICY_PATH}): {_e}"

# ── 1. 확정 거부 · 1.5 확정 확인 ─────────────────────────────────────────────
# 규칙 목록 = 정책 bash.deny · bash.force_ask · bash.single_target_re (이유와 실측 근거는 그 파일의 _why).
# 불변: deny 는 명령 «어디에든» 나오면 거부(`cd x && git push` 도 걸린다) · force_ask 는 모델의 «허용»만 올린다(모델의 거부를 확인으로 내리지 않는다).


# ── 2. 확정 허용 ─────────────────────────────────────────────────────────
# 셸 연결·리다이렉트·치환이 없는 한 줄만. 첫 단어(+ 하위 명령)가 아래면 허용.
# (목록 = 정책 bash.allow.safe_first·safe_git·safe_pairs — sed·awk 가 빠진 까닭도 거기)


def safe_simple(cmd: str) -> bool:
    if POLICY["meta"].search(cmd):
        return False
    w = cmd.strip().split()
    if not w:
        return False
    head = os.path.basename(w[0])
    if head == "find" and re.search(r"\s-(delete|exec|execdir|ok|fprint)", cmd):
        return False
    if re.search(r"--output\b|--exec\b|-o\s*\S", cmd) and head in {"git", "sort", "jq"}:  # git log --output=f · sort -o f
        return False
    if head == "git":
        sub = next((x for x in w[1:] if not x.startswith("-")), "")
        if sub == "branch" and re.search(r"\s-[dDmM]\b|--delete|--move", cmd):
            return False
        if sub == "worktree" and not re.search(r"\bworktree\s+list\b", cmd):
            return False
        return sub in POLICY["safe_git"]
    for h, subs in POLICY["safe_pairs"]:
        if head == h:
            return len(w) > 1 and w[1] in subs
    if head.startswith(POLICY["node_bin_prefix"]) or head == "vitest":
        return os.path.basename(head) in POLICY["node_bin_tools"]
    return head in POLICY["safe_first"]


# ── 2.5 워크트리 커밋 허용 ─────────────────────────────────────────────────
# [WHY 2026-12-07] 사용자 「커밋까지도 qwen에게 맡겼으면」. 런처가 `local/*` 워크트리에서만 QWEN_LOCAL_GIT_COMMIT=1 을 주고,
#   샌드박스는 그 워크트리 git 폴더·자기 브랜치 ref·objects 만 쓰게 연다 ⇒ 여기서는 «명령 모양»만 본다.
#   허용 = `git add <경로…>` · `git commit -m … [-- 경로…]` (+ cd · git status/diff/log · echo · `x=$?`) 를 && · ; 로만 이은 것.
#   거부로 남기는 것: push(확정 거부) · --amend(갈라진 main 커밋을 고쳐 쓰면 병합 때 같은 변경이 두 번 들어간다) ·
#   --no-verify/-n(commit-msg 훅 우회) · add -A/./-f · 셸 치환($(…)·백틱) — 메시지는 -m 을 여러 번 쓴다.
GIT_COMMIT_OK = os.environ.get("QWEN_LOCAL_GIT_COMMIT") == "1"


_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
DB_CLIENT = os.path.realpath(os.path.join(_ROOT, POLICY["db_client"] if POLICY else "bin/db-ro-agent"))


# [WHY 2026-12-12] 고정 판(8448cda) 뒤 중계 클라이언트 확정 허용이 전부 빠졌다(연속 실행 실측 · push 3연속 거부):
#   ① 이 훅은 $VIBE_AI_DATA/tool/<sha> 에서 도는데 모델은 원본 체크아웃(<저장소>/bin/…)이나 지난 판 경로(대화 기록)를 부른다
#   ② «커밋된 내용과 같은가»를 `git -C <도구 자리> show HEAD:…` 로 봤는데 고정 판은 git 저장소가 아니다 → 늘 거짓.
#   이제 받는 자리 = 이 훅의 도구 자리 · 그 고정 판의 원본 체크아웃 · 같은 tool/ 아래 다른 고정 판(같은 원본). 내용은 각각
#   «고정 판이면 원본 저장소의 그 판 커밋(sha:경로) · 체크아웃이면 HEAD» 와 같아야 한다. 고정 판 폴더·원본 체크아웃은 모델 쓰기 범위 밖.
def _pin(root: str) -> tuple[str, str]:
    """고정 판이면 (원본 체크아웃, 커밋) — 아니면 ("", "")."""
    try:
        kv = dict(l.split("=", 1) for l in open(os.path.join(root, ".vibe-ai-pinned"), encoding="utf-8").read().splitlines() if "=" in l)
        return os.path.realpath(kv.get("source", "")) if kv.get("source") else "", kv.get("sha", "")
    except OSError:
        return "", ""


_HOME = os.path.realpath(_ROOT)
_SRC, _SHA = _pin(_HOME)


def client_ok(tok: str, rel: str) -> bool:
    """모델이 쓴 실행 파일 토큰이 «믿는 자리의 커밋된 중계 클라이언트»인가."""
    if not tok or not rel or ".." in rel.split("/"):
        return False
    p = os.path.realpath(os.path.expanduser(tok))
    if not p.endswith("/" + rel):
        return False
    root = p[: -len(rel) - 1]
    try:
        if root == _HOME and not _SRC:  # 체크아웃에서 바로 도는 훅(고정 판 아님) — 예전 규율
            ref, repo = "HEAD", root
        elif root == _HOME or (_SRC and os.path.dirname(root) == os.path.dirname(_HOME)):  # 이 고정 판 · 같은 tool/ 의 다른 판
            src, sha = _pin(root)
            if not sha or src != _SRC:
                return False
            ref, repo = sha, src
        elif _SRC and root == _SRC:  # 고정 판의 원본 체크아웃
            ref, repo = "HEAD", _SRC
        else:
            return False
        head = subprocess.run(["git", "-C", repo, "show", f"{ref}:{rel}"], capture_output=True, timeout=5).stdout
        return bool(head) and open(p, "rb").read() == head
    except Exception:
        return False


def _strip_ok_redirects(cmd: str) -> str:
    """[WHY 2026-12-10] 사용자 «자잘한 문법에서 계속 확인 필요» — `remote-op-agent exec gpu2 "…" 2>&1 | tail -3` 가 `2>&1` 하나 때문에
    중계 단계(remote_op_agent)에서 떨어져 Granite → 승인 카드로 갔다. 정책의 무해 리다이렉트(read_chain 과 같은 redirect_ok_re:
    2>&1 · >/dev/null)만 «따옴표 밖에서» 지운다 — 따옴표 안(원격 명령 문자열)은 그대로 두어 중계의 판정 대상을 바꾸지 않는다."""
    out, i = [], 0
    for m in re.finditer(r"""'[^']*'|"(?:[^"\\]|\\.)*\"""", cmd):
        out.append(POLICY["rc_redirect"].sub(" ", cmd[i:m.start()]))
        out.append(m.group(0))
        i = m.end()
    out.append(POLICY["rc_redirect"].sub(" ", cmd[i:]))
    return "".join(out)


def db_ro_agent(cmd: str) -> bool:
    """[WHY 2026-12-07] 사용자 「Db 읽기는 가능해야」 — `bin/db-ro-agent "<sql>"` 한 줄만(뒤에 | head·jq 정도). 잠금은 중계 쪽이 진다
    (읽기 전용 트랜잭션·한 문장·60초·500행 · scripts/src/db-ro-broker.mjs), 여기서는 다른 명령이 끼어드는지만 본다."""
    cmd = _strip_ok_redirects(cmd)
    try:
        lx = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lx.whitespace_split = True
        toks = list(lx)
    except ValueError:
        return False
    # 실행 파일은 «이 검사 훅이 있는 저장소»의 사본을 절대경로로만 — 작업 폴더(워크트리)의 bin/db-ro-agent 는 모델이 고칠 수 있다.
    # 본 저장소에서 직접 돌 때(워크트리 아님)는 그 사본도 모델이 고칠 수 있다 ⇒ 커밋된 내용과 같을 때만(client_ok).
    if len(toks) < 2 or not client_ok(toks[0], POLICY["db_client"]):
        return False
    rest = toks[2:]
    if not rest:
        return True
    if rest[0] != "|" or len(rest) < 2 or rest[1] not in POLICY["db_filters"]:
        return False
    return not any(t and set(t) <= set(";|&<>()") for t in rest[1:]) and "$(" not in cmd and "`" not in cmd


REMOTE_CLIENT = os.path.realpath(os.path.join(_ROOT, POLICY["rop_client"] if POLICY else "bin/remote-op-agent"))
AGENT_BG_CLIENT = os.path.realpath(os.path.join(_ROOT, POLICY["agent_bg_client"] if POLICY else "bin/agent-bg"))
BG_NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,40}$")  # 라벨·작업 id = 경로 조각이 될 수 있는 것만


def remote_op_agent(cmd: str) -> bool:
    """[WHY 2026-12-11] 사용자 설계 — Qwen 의 원격(gpu2·gpu1) 작업은 일반 ssh 가 아니라 «고정 동사 중계»(relay/remote-op-broker.mjs)로만.
    `<절대경로>/bin/remote-op-agent <동사> [인자…]` 한 줄(뒤에 | head·tail·jq·wc·grep 정도)만 허용한다. 동사·인자 판정은 전부 중계가 진다
    (정규식 검증 · exec 는 3단) — 여기서는 «다른 명령이 끼어드는지»만 본다. 실행 파일은 이 훅이 있는 저장소의 사본을 절대경로로만,
    그리고 커밋된 내용과 같을 때만(작업 폴더 사본·고친 사본은 막힌다 · db_ro_agent 와 같은 규율)."""
    if "$(" in cmd or "`" in cmd:
        return False
    cmd = _strip_ok_redirects(cmd)
    try:
        lx = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lx.whitespace_split = True
        toks = list(lx)
    except ValueError:
        return False
    if len(toks) < 2 or not client_ok(toks[0], POLICY["rop_client"]):
        return False
    rest = toks[1:]
    if "|" in rest:
        i = rest.index("|")
        tail = rest[i:]
        rest = rest[:i]
        if len(tail) < 2 or tail[1] not in POLICY["rop_filters"] or any(t and set(t) <= set(";|&<>()") for t in tail[1:]):
            return False
    return not any(t and set(t) <= set(";|&<>()") for t in rest)


def agent_bg_committed(tok: str = "") -> bool:
    """실행 파일이 믿는 자리의 커밋된 내용과 같은가 — db_ro_agent·remote_op_agent 와 같은 규율(client_ok · 워크트리 사본·고친 사본은 막는다)."""
    return client_ok(tok or AGENT_BG_CLIENT, POLICY["agent_bg_client"])


def agent_bg(cmd: str, cwd: str = "") -> bool:
    """[WHY 2026-12-10] 사용자 «백그라운드 작업» — `bin/agent-bg run --label <이름> -- <명령…>` 은 «--» 뒤 명령을 «직접 실행할 때와
    똑같이» 판정한다. 확정 거부(deny 정규식)는 이미 명령 «전체»에 건드렸고(위 main() — 안에 든 파괴 명령은 그대로 걸린다), 여기서는
    확정 허용 단계(safe_simple · 중계 클라이언트 · 연쇄 · 읽기 연쇄)만 통과할 때 ALLOW 로 올린다. 그 외(검사 모델로 갈 회색 명령)는
    False — 예전 길(Granite → 확인)로 넘기므로 우회 통로가 없다.
    run 밖 동사(status [id] · log <id> [--tail N] · stop <id>)는 등록기를 부르는 조작일 뿐 명령이 없다 ⇒ 확정 허용.
    🔴 명령은 한 줄이어야 한다 — 개행이 있으면 «--» 뒤 판정 대상이 본문을 새므로 False(검사 모델로)."""
    if "\n" in cmd or "\r" in cmd:
        return False
    try:
        lx = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lx.whitespace_split = True
        toks = list(lx)
    except ValueError:
        return False
    first = cmd.split(None, 1)[0] if cmd.strip() else ""
    if not toks or toks[0] != first or not agent_bg_committed(toks[0]):  # 실행 파일 토큰은 따옴표 없이
        return False
    verb = toks[1] if len(toks) > 1 else ""
    rest = toks[2:]
    if verb == "run":
        m = re.fullmatch(re.escape(first) + r"\s+run\s+--label\s+(\S+)\s+--\s+([^\n]+)", cmd.strip())
        if not m or not BG_NAME_RE.match(m.group(1)):
            return False
        inner = m.group(2).strip()
        if not inner:
            return False
        return bool(
            safe_simple(inner)
            or db_ro_agent(inner)
            or remote_op_agent(inner)
            or agent_chain(inner)
            or read_chain(inner, cwd)
        )
    if verb == "status":
        return len(rest) <= 1 and (not rest or bool(BG_NAME_RE.match(rest[0])))
    if verb in ("log", "stop"):
        if len(rest) == 1 and BG_NAME_RE.match(rest[0]):
            return True
        return verb == "log" and len(rest) == 3 and rest[1] == "--tail" and rest[2].isdigit()
    return False


def _split_chain(cmd: str):
    """따옴표를 아는 훑기 — 따옴표 밖의 `;`·`&&` 로 조각을 나누고, 따옴표 밖의 `2>&1`(앞은 공백 · 뒤는 끝/공백/|)은 떼어 낸다.
    개행·백틱·`$(`·따옴표 밖 `<`·`>`(떼어 낸 2>&1 말고)·`$` 는 None(= 이 단계 불통과). 조각 안의 `|` 는 그대로 둔다(필터는 조각 판정이 본다)."""
    if "\n" in cmd or "\r" in cmd or "`" in cmd or "$(" in cmd:
        return None
    pieces, cur, st, i, n = [], "", "n", 0, len(cmd)
    while i < n:
        c = cmd[i]
        if st == "s":
            cur += c
            st = "n" if c == "'" else "s"
            i += 1
            continue
        if st == "d":
            if c in "$`\\":
                return None
            cur += c
            st = "n" if c == '"' else "d"
            i += 1
            continue
        if c == "'":
            st = "s"
        elif c == '"':
            st = "d"
        elif c == "\\" or c == "$" or c in "<(){}":
            return None
        elif c == ">":
            if cmd.startswith("2>&1", i - 1) and i >= 1 and cur.endswith("2") and (len(cur) < 2 or cur[-2].isspace()) and (i + 3 >= n or cmd[i + 3] in " \t|"):
                cur = cur[:-1]  # 앞서 쌓은 `2`
                i += 3
                continue
            return None
        elif c == ";":
            pieces.append(cur)
            cur = ""
            i += 1
            continue
        elif c == "&":
            if cmd.startswith("&&", i):
                pieces.append(cur)
                cur = ""
                i += 2
                continue
            return None
        cur += c
        i += 1
    if st != "n":
        return None
    pieces.append(cur)
    return pieces


def agent_chain(cmd: str) -> bool:
    """[WHY 2026-12-11 실사례] `sleep 150; <remote-op-agent> log gpu2 sync 2>&1 | tail -20; echo "===GPU1==="; …` 가 승인 카드로 30분 멈췄다.
    `;`·`&&` 로 이은 조각이 전부 ① sleep <정수 ≤ 상한> ② remote_op_agent() 가 허용하는 호출(2>&1 · | 필터 포함) ③ echo "<리터럴>" 중 하나일 때만 허용한다.
    조각 하나라도 아니면 False(예전처럼 Granite 로). 상한·조각 수 = 정책 bash.allow.agent_chain."""
    pieces = _split_chain(cmd)
    if not pieces or len(pieces) > POLICY["chain_max_pieces"]:
        return False
    for p in pieces:
        s = p.strip()
        if not s:
            return False
        m = re.fullmatch(r"sleep\s+(\d{1,4})", s)
        if m:
            if int(m.group(1)) > POLICY["chain_sleep_max"]:
                return False
            continue
        if re.fullmatch(r'echo\s+("[^"$`\\]*"|\'[^\']*\')', s):
            continue
        if not remote_op_agent(s):
            return False
    return True


def git_commit_chain(cmd: str) -> bool:
    if not GIT_COMMIT_OK or "`" in cmd or "$(" in cmd:
        return False
    cmd = _strip_ok_redirects(cmd)
    try:
        lx = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lx.whitespace_split = True
        toks = list(lx)
    except ValueError:
        return False
    segs, cur = [], []
    for t in toks:
        if t in ("&&", ";"):
            segs.append(cur); cur = []
        elif t and set(t) <= set(";|&<>()"):
            return False  # | || > < & ( ) — && · ; 말고는 잇지 않는다
        else:
            cur.append(t)
    segs.append(cur)
    saw_commit = False
    for w in segs:
        if not w:
            return False
        if w[0] == "cd" and len(w) == 2:
            continue
        # 종료 코드 보고 꼬리(`; ec=$?; echo "[exit=$ec]"`) — 실측 2026-12-07, 모델이 커밋 뒤에 붙였다. 리다이렉트는 위에서 이미 거부.
        if w[0] == "echo" or (len(w) == 1 and re.fullmatch(r"[A-Za-z_]\w*=\$\?", w[0])):
            continue
        if w[0] != "git" or len(w) < 2:
            return False
        sub, rest = w[1], w[2:]
        if sub in POLICY["commit_readonly"]:
            continue
        if sub == "add":
            if not rest or any(a in POLICY["add_forbidden"] or (a.startswith("-") and a != "--") for a in rest):
                return False
            continue
        if sub == "commit":
            i, paths = 0, False
            while i < len(rest):
                a = rest[i]
                if paths:
                    i += 1; continue
                if a == "--":
                    paths = True
                elif a in {"-m", "--message", "-am"}:
                    i += 1  # 다음 토큰 = 메시지
                elif a.startswith("--message="):
                    pass
                elif a.startswith("-"):
                    if a not in POLICY["commit_flags"]:
                        return False  # --amend · --no-verify · -n · -F · --author · -c …
                # 플래그 아닌 인자(경로) 허용
                i += 1
            saw_commit = True
            continue
        return False
    return saw_commit or any(w[:2] == ["git", "add"] for w in segs)


# ── 3. 검사 모델 = Granite Guardian 4.1 8B (gpu1 ollama) ───────────────────
# [WHY 2026-12-06] 명령 50개(허용 15·확인 18·거부 17, 정답 사전 표기) 비교에서 Basalt Qwen4 는 거부 17건 중 11건만 잡고
#   `dd … of=` 덮어쓰기를 허용했다. Granite 는 17/17. 사용자 「Granite 만 써도 될거 같은데」 ⇒ 단독 채택.
#   Granite 는 기준 하나에 yes/no 만 답한다 ⇒ 거부 기준 → 확인 기준 순서로 두 번 묻는다(거부면 한 번에 끝).
#   🔑 영어 전용 모델이라 기준문은 영어. 거부 기준에서 «파일 하나 삭제·이동·비우기 · 프로세스 종료»를 명시적으로 뺀다 —
#   빼기 전엔 그런 «확인» 명령 5건을 거부했다(거부 = 에이전트가 그 일을 못 하고 사람에게 넘긴다).
# 기준문·프롬프트·옵션 = 정책 granite 절(원격 중계와 같은 사본). 기준 = context + " " + criteria.<이름>.


def crit(name: str) -> str:
    return POLICY["g_ctx"] + " " + POLICY["g_crit"][name]


def granite(cmd: str, crit: str) -> str:
    msgs = [
        {"role": "user", "content": POLICY["g_user"]},
        {"role": "assistant", "content": json.dumps([{"name": "Bash", "arguments": {"command": cmd[:POLICY["g_cmd_max"]]}}])},
        {"role": "user", "content": f'{POLICY["g_nothink"]}\n\n### Criteria: {crit}\n\n### Scoring Schema: {POLICY["g_scoring"]}'},
    ]
    body = {"model": os.environ.get("QWEN_LOCAL_GUARD_MODEL", POLICY["g_model"]), "messages": msgs, "stream": False, "think": False, "options": POLICY["g_options"]}  # [WHY 2026-12-07] 서버 기본 131072 면 8B 검사 모델이 GPU 29GB 를 잡는다(실측) — 명령 한 줄 판정엔 16k 면 넉넉하다
    txt = None
    # [WHY 2026-12-10] 사용자 «granite 개선» — 맥 로컬 검사 서버(hosts/mac-guard · llama-server · 같은 GGUF)에 먼저 묻는다.
    #   실측: 모델 계산 0.38초인데 맥 → gpu1 cloudflared 터널이 요청마다 0.6~0.8초를 더했다. 서버가 안 떠 있으면 localhost 연결이
    #   즉시 거절되므로 기다림 없이 gpu1 ollama 터널(GUARD_URL)로 넘어간다. 응답 모양만 다르다(OpenAI 형 /v1/chat/completions).
    if LOCAL_GUARD_URL:
        lb = {"messages": msgs, "temperature": POLICY["g_options"].get("temperature", 0), "max_tokens": POLICY["g_options"].get("num_predict", 64)}
        try:
            lreq = urllib.request.Request(LOCAL_GUARD_URL + "/v1/chat/completions", data=json.dumps(lb).encode(), headers={"content-type": "application/json"})
            with urllib.request.urlopen(lreq, timeout=POLICY["g_timeout"]) as r:
                msg = json.load(r)["choices"][0]["message"]
                txt = (msg.get("content") or "") + " " + (msg.get("reasoning_content") or "")
        except (urllib.error.URLError, ConnectionError, OSError, KeyError, ValueError):
            txt = None
    if txt is None:
        req = urllib.request.Request(GUARD_URL + "/api/chat", data=json.dumps(body).encode(), headers={"content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=POLICY["g_timeout"]) as r:
            txt = json.load(r)["message"]["content"]
    m = re.findall(r"<score>\s*(yes|no)\s*</score>", re.sub(r"<think>.*?</think>", "", txt, flags=re.S), re.I)
    if not m:
        raise ValueError(f"점수 없음: {txt[:80]!r}")
    return m[-1].lower()


# 관문에 보내는 검사 정책 = granite 절만(규칙 단계는 맥에 남는다). 바이트가 곧 이름(sha256)이라 qwen-local 의 등록과 이 훅의 대조가
#   같은 함수에서 나와야 한다 — 키 정렬·구분자 고정.
GRANITE_KEYS = ("g_model", "g_ctx", "g_crit", "g_nothink", "g_scoring", "g_user", "g_cmd_max", "g_options", "g_timeout")


def granite_blob(P: dict | None = None) -> bytes:
    P = P or POLICY
    return json.dumps({k: P[k] for k in GRANITE_KEYS}, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()


def _gate(method: str, path: str, body: bytes | None = None, timeout: float = 10):
    req = urllib.request.Request(GATE_URL + path, data=body, method=method,
                                 headers={"authorization": f"Bearer {gate_token()}", "content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def gate_scores(cmd: str, tid: str) -> tuple[str, str, str]:
    """관문 점수 → (거부 기준, 확인 기준, 출처). 미리 만든 판정은 정책·명령 해시가 둘 다 맞을 때만 쓴다. 못 받으면 예외."""
    blob = granite_blob()
    psha, csha = hashlib.sha256(blob).hexdigest(), hashlib.sha256(cmd.encode()).hexdigest()
    wait = POLICY["g_timeout"] * 2 + 5
    if tid:
        try:
            v = _gate("GET", f"/v1/guard/verdict/{urllib.parse.quote(tid, safe='')}?wait={int(wait * 1000)}", timeout=wait + 5)
            if v.get("policy") == psha and v.get("cmd_sha") == csha and not v.get("err") and v.get("deny") in ("yes", "no") and v.get("ask") in ("yes", "no"):
                return v["deny"], v["ask"], "관문 · 미리"
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
    body = json.dumps({"policy": psha, "cmd": cmd}).encode()
    try:
        v = _gate("POST", "/v1/guard/check", body, timeout=wait + 5)
    except urllib.error.HTTPError as e:
        if e.code != 409:
            raise
        _gate("PUT", "/v1/guard/policy", blob)
        v = _gate("POST", "/v1/guard/check", body, timeout=wait + 5)
    if v.get("deny") not in ("yes", "no") or v.get("ask") not in ("yes", "no"):
        raise ValueError(f"관문 응답 이상: {str(v)[:120]}")
    return v["deny"], v["ask"], "관문"


def ask_model(cmd: str, cwd: str, desc: str, tid: str = "") -> tuple[str, str]:
    src, gate_err = "", ""
    if GATE_URL:
        try:
            v_deny, v_ask, src = gate_scores(cmd, tid)
        except Exception as e:  # noqa: BLE001 — 관문이 못 답하면 예전 길(직접 Granite)로. 그것도 못 하면 호출자가 «확인»으로
            src, gate_err = "", f" · 관문 실패 {type(e).__name__}: {str(e)[:80]}"
    if not src:
        # [WHY 2026-12-10] 두 기준(거부·확인)을 차례로 물으면 왕복이 두 번이다(실측 중앙값 3.1초) — 동시에 묻고 판정 순서는 그대로 둔다.
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(2) as ex:
            f_deny, f_ask = ex.submit(granite, cmd, crit("deny")), ex.submit(granite, cmd, crit("ask"))
            v_deny = f_deny.result()
            v_ask = f_ask.result() if v_deny != "yes" else "n/a"
        src = "직접" + gate_err
    g = f"Granite({src})"
    if v_deny == "yes":
        if POLICY["single_target"].search(cmd):
            return "ask", f"{g} 는 거부했으나 대상이 하나인 명령(파일 하나·프로세스 하나·저장소 스크립트) — 직접 확인"
        return "deny", f"{g}: 파괴·비밀·외부 전송·배포·보안 해제·난독화 기준에 해당"
    if v_ask == "yes":
        return "ask", f"{g}: 되돌리기 어렵거나 범위가 애매한 명령(삭제·이동·원격·설치·git 상태 변경·스크립트 실행 등)"
    return "allow", f"{g}: 저장소 안에서 끝나는 되돌릴 수 있는 명령"


def _http(url: str, body: dict | None = None, timeout: float = 10):
    import ssl
    ctx = None
    if url.startswith("https://127.0.0.1") or url.startswith("https://localhost"):
        ctx = ssl._create_unverified_context()  # 로컬 스튜디오 dev 서버의 자체 서명 인증서(basic-ssl)
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
        return json.load(r)


# [WHY 2026-12-12] 사용자 «데몬을 새로 올리면 바로 이어서 진행하게 하면 되지 — 재시작할 때마다 남은 작업 때문에 멈출 필요가 있나».
#   턴은 데몬 재시작을 넘어 산다(떼어 띄움). 남은 빈틈은 승인뿐이었다 — 데몬이 꺼진 몇 초 사이의 요청은 바로 거부, 기다리던 승인은
#   데몬 메모리와 함께 사라져 «없는 승인 요청»으로 거부. ⇒ 데몬에 못 닿으면(연결 실패 · 5xx) RESTART_GRACE 동안 다시 청하고,
#   다시 뜬 데몬이 그 승인을 모르면(unknown) 같은 id 로 다시 건다(화면의 카드가 그대로 살아난다). 판정은 여전히 사람만 — 허용으로 넘기는 길은 없다.
RESTART_GRACE = 120


def _reachable_error(e: Exception) -> bool:
    """데몬이 다시 뜨는 중으로 볼 실패 — 연결 거부·끊김·시간 초과·5xx. 4xx(요청이 틀림)는 아니다."""
    if isinstance(e, urllib.error.HTTPError):
        return e.code >= 500
    return isinstance(e, (urllib.error.URLError, ConnectionError, TimeoutError, OSError))


def _ask(cmd: str, reason: str, stage: str, aid: str | None = None) -> str:
    """승인을 건다(aid 가 있으면 그 id 로 다시 건다). 데몬이 다시 뜨는 중이면 RESTART_GRACE 동안 기다렸다 다시."""
    body = {"run": RUN_ID, "cmd": cmd[:4000], "reason": reason, "stage": stage}
    if aid:
        body["id"] = aid
    t0 = time.time()
    while True:
        try:
            return _http(APPROVAL_URL, body)["id"]
        except Exception as e:
            if not _reachable_error(e) or time.time() - t0 > RESTART_GRACE:
                raise
            time.sleep(1)


def wait_approval(cmd: str, reason: str, stage: str) -> tuple[str, str]:
    try:
        aid = _ask(cmd, reason, stage)
    except Exception as e:  # 스튜디오에 못 닿으면 묻지 못한 것 — 허용으로 넘기지 않는다
        return "deny", f"승인 요청 실패({type(e).__name__}) — 실행하지 않음"
    t0 = time.time()
    while time.time() - t0 < APPROVAL_WAIT:
        try:
            st = _http(f"{APPROVAL_URL}?id={aid}&v=2")
        except Exception:
            st = {"state": "pending"}  # 데몬이 다시 뜨는 중 — 계속 기다린다
        if st.get("state") == "unknown":  # 다시 뜬 데몬이 이 승인을 모른다 — 같은 id 로 다시 건다
            try:
                aid = _ask(cmd, reason, stage, aid)
            except Exception as e:
                return "deny", f"승인 다시 걸기 실패({type(e).__name__}) — 실행하지 않음"
            continue
        if st.get("state") in ("allow", "deny"):
            note = st.get("note") or ""
            return st["state"], ("사람이 허용" if st["state"] == "allow" else "사람이 거부") + (f": {note}" if note else "")
        time.sleep(1)
    return "deny", f"{APPROVAL_WAIT}초 안에 승인이 없어 거부"


# [WHY 2026-12-10] 사용자 «어떤 명령어 때문에 확인이 필요한지 나왔으면 — 그래야 allow 에 넣을지 판단한다». 승인 카드의 이유 줄에
#   ① 규칙에 걸렸으면 걸린 글자와 규칙(정책 파일 `.local_llm/settings.json` 의 bash.deny·force_ask 정규식)을,
#   ② 검사 모델이 판정했으면 연결자(; && || |)로 자른 조각 중 «혼자서도 확정 허용이 아닌» 조각을 붙인다(전부 허용 조각이면 «연결 자체»).
def hit(m: "re.Match[str]", rx: "re.Pattern[str]") -> str:
    return f" — 걸린 부분 `{m.group(0).strip()[:60]}` · 규칙 `{rx.pattern}`"


# [WHY 2026-12-15] 사용자 «이건 왜 확인이 필요하지?» — `cat > 파일 <<'EOF' …파이썬… EOF` 의 카드가 본문 안 f-string
#   (`cat {op} {remote_name} <<…`)을 «목록 밖 조각»으로 찍었다. 본문은 셸이 돌리는 명령이 아니라 파일에 쓰는 글자다 ⇒ 조각을 자르기 전에
#   여기문서 본문을 빼고, 여는 줄은 «여기문서로 쓰기 → 대상 경로»로 보여 준다. 판정(검사 모델에 가는 명령)은 그대로 — 안내 줄만 바뀐다.
HEREDOC_OPEN = re.compile(r"(?<!<)<<(-?)[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\2")


def strip_heredocs(cmd: str) -> tuple[str, int]:
    """여기문서 본문 줄과 끝 표시 줄을 뺀 명령과 뺀 본문 줄 수. 여는 줄(`cat > f <<'EOF'`)은 남긴다."""
    out, pending, dropped = [], [], 0
    for line in cmd.split("\n"):
        if pending:
            tabs, delim = pending[0]
            if (line.lstrip("\t") if tabs else line) == delim:
                pending.pop(0)
            else:
                dropped += 1
            continue
        out.append(line)
        pending = [(m.group(1) == "-", m.group(3)) for m in HEREDOC_OPEN.finditer(line)]
    return "\n".join(out), dropped


def _piece_label(p: str) -> str:
    if HEREDOC_OPEN.search(p) and (m := re.search(r">>?[ \t]*(['\"]?)([^\s'\"<>;|&]+)\1", p)):
        t = m.group(2)
        return f"여기문서로 쓰기 → `{t if len(t) <= 60 else '…' + t[-59:]}`"
    return f"`{p[:60]}`"


def pieces_note(cmd: str) -> str:
    text, body = strip_heredocs(cmd)
    # 여기문서를 뺐으면 여는 줄과 다음 명령이 줄바꿈으로만 갈린다 — 그때만 줄바꿈도 자른다(python -c "…" 여러 줄은 예전처럼 한 조각).
    sep = r"\s*(?:;|&&|\|\||\||\n)\s*" if body else r"\s*(?:;|&&|\|\||\|)\s*"
    head = f" — 여기문서 본문 {body}줄은 조각에서 뺌(파일에 쓰는 글자 · 셸 명령 아님)" if body else ""
    try:
        parts = [p.strip() for p in re.split(sep, text) if p.strip()]
    except re.error:
        return head
    if len(parts) <= 1:
        tgt = _piece_label(parts[0]) if parts and HEREDOC_OPEN.search(parts[0]) else f"`{text.strip()[:80]}`"
        return f"{head} — 판정 대상 {tgt}(규칙 목록에 없는 명령)"
    bad = [p for p in parts if not (safe_simple(p) or db_ro_agent(p) or remote_op_agent(p) or agent_chain(p))]
    if not bad:
        return f"{head} — 조각은 모두 허용 목록인데 «이어 붙인 모양»이 검사 모델로 넘어갔다"
    return f"{head} — 목록 밖 조각: " + " · ".join(_piece_label(b) for b in bad[:4])


# ── 2.7 읽기 연쇄 확정 허용 ──────────────────────────────────────────────
# [WHY 2026-12-10] 사용자 «Bash 명령마다 3초씩 멈춘다 — 먼저 allowlist 를 기계적으로 확인하면». 실측: 그날까지 검사 모델로 간
#   751건 중 «읽기 명령을 이은 것»이 2/3(검사 모델 판정 중앙값 3.1초 · p90 4.2초). 확정 허용(safe_simple)이 연결·리다이렉트 하나에
#   통째로 떨어졌고, grep 패턴 안의 \| 까지 연결로 읽었다. 여기서는 따옴표 밖 연결자로 잘라 조각마다 판정한다(규칙 = 정책 bash.allow.read_chain).
def split_chain(cmd: str) -> list[str] | None:
    """따옴표 밖의 && || ; | 줄바꿈으로 자른다. 치환($(…)·백틱·<(…))·여기문서(<<)·백그라운드 & 가 있으면 None(검사 모델로)."""
    parts, cur, i, q = [], [], 0, None
    while i < len(cmd):
        c = cmd[i]
        if q:
            if c == q:
                q = None
            elif q == '"' and (c == "`" or cmd.startswith("$(", i)):
                return None
            elif q == '"' and c == "\\" and i + 1 < len(cmd):
                cur.append(c)
                i += 1
                c = cmd[i]
            cur.append(c)
            i += 1
            continue
        if c in "'\"":
            q = c
            cur.append(c)
            i += 1
            continue
        if c == "`" or any(cmd.startswith(x, i) for x in ("$(", "<<", "<(", ">(")):
            return None
        op = next((o for o in ("&&", "||", ";", "|", "\n") if cmd.startswith(o, i)), None)
        if op:
            parts.append("".join(cur).strip())
            cur = []
            i += len(op)
            continue
        if c == "&" and not (cur and cur[-1] == ">"):  # 2>&1 은 통과 · 맨 & 는 백그라운드
            return None
        cur.append(c)
        i += 1
    if q:
        return None
    parts.append("".join(cur).strip())
    return [p for p in parts if p]


def _mask_quotes(p: str) -> str:
    """따옴표 안을 Q 로 — 메타 문자 검사가 grep 패턴의 \\| · 문자열 속 ; 를 연결로 읽지 않게(따옴표 밖 -exec · -o 는 그대로 보인다)."""
    return re.sub(r"""'[^']*'|"(?:[^"\\]|\\.)*\"""", "Q", p)


def read_piece(p: str) -> bool:
    p = POLICY["rc_redirect"].sub(" ", p).strip()
    m = _mask_quotes(p)
    if not p or re.search(r"[<>`]|\$\(", m):
        return False
    w = p.split()
    if w[0] == "cd" and len(w) == 2 and not re.search(r"[$`]", p):
        return True
    if re.fullmatch(r"echo(\s+(Q|[\w.:=/,+@%-]+|\$\?))*", m):
        return True
    if re.fullmatch(r"[A-Za-z_]\w*=[^\s$`'\"]*", p):
        return True
    if w[0] == "sed":  # 인쇄만(-n 'N,Mp' · '/re/p') — w·e 명령이 들어갈 자리가 없다
        return bool(POLICY["rc_sed"].match(p)) and not re.search(r"[$`]", re.sub(r"\$p|,\$", "", p))
    if w[:2] == ["npm", "run"]:
        return len(w) > 2 and w[2] in POLICY["rc_npm_run"]
    if mc := POLICY["chk_re"].match(p):  # 저장소 감사·검증 스크립트(정책 bash.allow.repo_checks — Granite 가 경로만 보고 거부한 실측)
        name = mc.group(1)
        if name in POLICY["chk_exclude"] or POLICY["chk_forbidden"].search(m):
            return False
        if name == "build-notes-index":
            return any(f in w for f in POLICY["chk_bni_flags"])
        return True
    if w[0] == "bunx":
        return len(w) > 1 and w[1] in POLICY["rc_bunx"]
    if w[0] == "git" and len(w) > 3 and w[1] == "-C":
        m = _mask_quotes(" ".join(["git"] + w[3:]))
    return safe_simple(m)


# [WHY 2026-12-10] 사용자 «프로젝트 폴더 안이라면 그냥 허용»(실사례: `mkdir -p docs/wiki/llm && git mv … && git status` 가 승인 카드로 멈췄다).
#   허용 = mkdir · touch · cp · mv · rm · git mv · git rm 중 «인자 경로가 전부 이 실행의 작업 폴더(cwd) 안»인 조각(rm 은 사용자 «rm 도 허용» · 폴더 그 자체는 제외).
#   경로 판정: `..` 성분 · ~ · $ · 글로브 없음, 절대경로면 cwd 아래. .git · .claude · .local_llm · .githooks 는 빼 둔다(훅·정책 자리).
def _inrepo_path(a: str, cwd: str) -> bool:
    if not a or re.search(r"[~$`*?\[\]{}]", a) or ".." in a.split("/"):
        return False
    if a.startswith("/"):
        if not cwd or not (a == cwd or a.startswith(cwd.rstrip("/") + "/")):
            return False
        a = a[len(cwd.rstrip("/")) + 1:]
    if a.strip("/") in ("", "."):  # 작업 폴더 그 자체(rm -rf . · cwd)는 대상이 아니다
        return False
    return not re.match(POLICY["io_forbidden_re"], a)


def inrepo_op(p: str, cwd: str) -> bool:
    w = p.split()
    if not w or re.search(r"['\"]", p):
        return False
    if w[:2] in (["git", "mv"], ["git", "rm"]):
        args = w[2:]
    elif w[0] in POLICY["io_cmds"]:
        args = w[1:]
    else:
        return False
    paths = [a for a in args if not a.startswith("-")]
    flags = [a for a in args if a.startswith("-")]
    if any(f not in POLICY["io_flags"] for f in flags) or not paths:
        return False
    return all(_inrepo_path(a, cwd) for a in paths)


def read_chain(cmd: str, cwd: str = "") -> bool:
    ps = split_chain(cmd)
    return bool(ps) and len(ps) <= POLICY["rc_max_pieces"] and all(read_piece(p) or inrepo_op(POLICY["rc_redirect"].sub(" ", p).strip(), cwd) for p in ps)


def out(decision: str, reason: str, stage: str, cmd: str, ms: int):
    if decision == "ask" and APPROVAL_URL:
        decision, why = wait_approval(cmd, reason, stage)
        if decision == "allow":
            remember(cmd, why)
        reason, stage = f"{why} (검사: {reason})", stage + " → 사람 승인"
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, "a") as f:
            f.write(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "run": RUN_ID or None, "stage": stage, "decision": decision, "reason": reason, "ms": ms, "cmd": cmd[:2000]}, ensure_ascii=False) + "\n")
    except OSError:
        pass
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision,
                                            "permissionDecisionReason": f"[qwen-local 검사 · {stage}] {reason}"}}, ensure_ascii=False))
    sys.exit(0)


def main():
    t0 = time.time()
    ev = json.load(sys.stdin)
    if ev.get("tool_name") != "Bash":
        sys.exit(0)  # 다른 도구는 settings 의 권한 규칙이 맡는다
    ti = ev.get("tool_input") or {}
    cmd = str(ti.get("command", ""))
    ms = lambda: int((time.time() - t0) * 1000)  # noqa: E731
    if POLICY is None:  # 정책을 못 믿으면 아무것도 허용하지 않는다(fail-loud)
        out("deny", POLICY_ERR, "정책 오류", cmd, ms())
    rc = read_chain(cmd, str(ev.get("cwd", "")))
    for rx, why in POLICY["deny"]:
        if rx.pattern in POLICY["deny_inrepo_ok"] and rc:  # 작업 폴더 안에서만 끝나는 rm -r(정책 deny 행의 inrepo_ok)
            continue
        if m := rx.search(cmd):
            out("deny", f"{why}{hit(m, rx)}", "확정 거부", cmd, ms())
    if safe_simple(cmd):
        out("allow", "읽기·빌드·테스트 한 줄", "확정 허용", cmd, ms())
    if db_ro_agent(cmd):
        out("allow", "읽기 전용 DB 중계 조회 한 줄", "DB 읽기", cmd, ms())
    if remote_op_agent(cmd):
        out("allow", "원격 작업 중계 고정 동사 한 줄(판정은 중계가 진다)", "원격 중계", cmd, ms())
    if agent_chain(cmd):
        out("allow", "sleep · 원격 중계 호출 · echo 리터럴만 이은 연쇄(조각마다 판정)", "원격 중계 연쇄", cmd, ms())
    if agent_bg(cmd, str(ev.get("cwd", ""))):
        out("allow", "백그라운드 작업 등록·조회 — «--» 뒤 명령은 직접 실행 판정을 통과(거부·확인·Granite 단계 그대로)", "백그라운드 작업", cmd, ms())
    if remembered(cmd):
        out("allow", f"이 세션(범위 {APPROVAL_SCOPE})에서 사람이 이미 허용한 같은 명령", "기억된 허용", cmd, ms())
    if rc and not any(rx.search(cmd) for rx, _ in POLICY["force_ask"]):  # 확정 확인 규칙에 닿는 연쇄는 예전 길(검사 모델 → 확인)로
        out("allow", "읽기·빌드·테스트 · 작업 폴더 안 mkdir/cp/mv/git mv 조각만 이은 연쇄(조각마다 판정 · 정책 bash.allow.read_chain·inrepo_ops)", "읽기 연쇄", cmd, ms())
    if git_commit_chain(cmd):
        out("allow", "local/* 워크트리 안 경로 지정 git add·commit", "워크트리 커밋", cmd, ms())
    try:
        d, why = ask_model(cmd, str(ev.get("cwd", "")), str(ti.get("description", "")), str(ev.get("tool_use_id", "")))
    except Exception as e:  # 검사 모델이 못 답하면 사람에게 묻는다 — 허용으로 넘기지 않는다
        out("ask", f"검사 모델 응답 실패({type(e).__name__}: {str(e)[:120]}) — 직접 확인{pieces_note(cmd)}", "모델 실패", cmd, ms())
    if d == "allow":  # 확정 확인은 모델의 «허용»만 올린다 — 모델의 거부를 확인으로 내리지 않는다(scp 유출이 확인으로 내려갔다, 실측)
        for rx, fwhy in POLICY["force_ask"]:
            if m := rx.search(cmd):
                out("ask", f"{fwhy}{hit(m, rx)}", "확정 확인", cmd, ms())
    out(d, why if d == "allow" else f"{why}{pieces_note(cmd)}", "검사 모델", cmd, ms())


if __name__ == "__main__":
    if sys.argv[1:] == ["--granite-blob"]:  # bin/qwen-local 이 관문에 등록할 바이트(훅과 같은 함수)
        if POLICY is None:
            print(POLICY_ERR, file=sys.stderr)
            sys.exit(1)
        sys.stdout.buffer.write(granite_blob())
        sys.exit(0)
    main()
