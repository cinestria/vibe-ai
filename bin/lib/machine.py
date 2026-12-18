#!/usr/bin/env python3
"""머신 묶음 설정(machine.json — 설정 자리 ~/.config/vibe-ai) 읽기 — 셸·파이썬 쪽. 앱 쪽 같은 읽기 = app/src/lib/server/machine.ts.

[WHY 2026-12-12] 대상 저장소 · 머신 고유 값은 저장소 밖 설정에 둔다.
  코드는 호스트를 역할 이름(gpu1 · gpu2 · mac)으로만 부르고, 바깥 이름(ssh 별칭 · 관문 경로 · 유닛 · 예산 장부 이름 · 주소)은
  커밋하지 않는 설정 자리의 machine.json 에서 읽는다. 없으면 견본 local.example/machine.json.
  자리 = $VIBE_AI_MACHINE(시험용) → 설정 자리(config_dirs)/machine.json → <도구 자리>/local.example/machine.json.
[WHY 2026-12-13] 사용자 «local 폴더 말고 사용자 폴더에» — 설정 자리 = 고정 판이면 얼린 사본 <판>/local 만,
  체크아웃이면 $VIBE_AI_CONFIG → 옛 <도구 자리>/local(옮기기 전 호환) → ~/.config/vibe-ai. 앱 쪽 같은 규칙 = target.ts configDirs.

쓰기:
  python3 -I bin/lib/machine.py shell        셸 변수(M_*)로 — eval "$(python3 -I "$ROOT/bin/lib/machine.py" shell)"
  python3 -I bin/lib/machine.py get <a.b.c>  값 하나(없으면 종료 1)
  python3 -I bin/lib/machine.py dirs         설정 자리 후보(찾는 순서 · 한 줄에 하나 — bin/lib/target.sh 가 쓴다)
  파이썬: import 해서 load() · host(id)
"""
import json, os, shlex, sys

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
HOST_IDS = ("gpu1", "gpu2")
HOST_KEYS = ("label", "ssh", "gate_route", "sched", "wg", "units")


def config_dirs():
    if os.path.exists(os.path.join(ROOT, ".vibe-ai-pinned")):
        return [os.path.join(ROOT, "local")]
    env = os.environ.get("VIBE_AI_CONFIG")
    env = os.path.join(ROOT, os.path.expanduser(env)) if env else ""
    return [d for d in (env, os.path.join(ROOT, "local"), os.path.expanduser("~/.config/vibe-ai")) if d]


def path():
    for p in (os.environ.get("VIBE_AI_MACHINE"), *[os.path.join(d, "machine.json") for d in config_dirs()], os.path.join(ROOT, "local.example/machine.json")):
        if p and os.path.isfile(p):
            return p
    raise SystemExit("❌ 머신 설정이 없다 — ~/.config/vibe-ai/machine.json(견본 local.example/machine.json)")


def load():
    p = path()
    try:
        m = json.load(open(p))
    except Exception as e:
        raise SystemExit(f"❌ 머신 설정을 못 읽었다({p}): {e}")
    for h in HOST_IDS:
        for k in HOST_KEYS:
            if not isinstance(m.get("hosts", {}).get(h, {}).get(k), str):
                raise SystemExit(f"❌ 머신 설정 {p}: hosts.{h}.{k} 가 없다")
    m["state_dir"] = os.path.expanduser(m.get("state_dir") or "~/.local/share/vibe-ai")
    return m


def host(h):
    return load()["hosts"][h]


def shell():
    m = load()
    out = {"M_FILE": path(), "M_STATE_DIR": m["state_dir"], "M_UNIT_PREFIX": m.get("unit_prefix", "vibe"),
           "M_WG_MAC": m["wg"]["mac"], "M_WG_PORT": str(m["wg"]["port"]), "M_WG_IFACE": m["wg"]["iface"]}
    for h in HOST_IDS:
        for k in HOST_KEYS + ("link", "nano"):
            v = m["hosts"][h].get(k)
            if v is not None:
                out[f"M_{h}_{k.upper()}"] = v
    return "\n".join(f"{k}={shlex.quote(str(v))}" for k, v in out.items())


if __name__ == "__main__":
    a = sys.argv[1:]
    if a == ["shell"]:
        print(shell())
    elif a == ["dirs"]:
        print("\n".join(config_dirs()))
    elif len(a) == 2 and a[0] == "get":
        v = load()
        for part in a[1].split("."):
            v = v.get(part) if isinstance(v, dict) else None
        if v is None:
            sys.exit(1)
        print(v)
    else:
        print(__doc__.split("쓰기:")[1].split("파이썬")[0].rstrip(), file=sys.stderr)
        sys.exit(2)
