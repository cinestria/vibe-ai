# 코딩 벤치: qcode_set 의 12문제를 모델에 묻고 숨긴 테스트로 채점.
#   python3 qcode_bench.py build                         → tests.json(기대값) 생성·참조 해답 자기검증
#   python3 qcode_bench.py qwen <efforts> <conc> <reps>  → Basalt(localhost:8091) 에 묻고 채점 · 한 줄 = 한 결과(JSON)
#   python3 qcode_bench.py grade <file.md>               → 응답 텍스트에서 «## cN» 별 코드 블록을 뽑아 채점(Opus 용)
import json, os, re, subprocess, sys, tempfile, time, urllib.request, concurrent.futures as cf
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from qcode_set import P
TESTS = os.path.join(HERE, "qcode_tests.json")
# [WHY 2026-12-18] 사용자 «Qwen 에게 냈던 코딩 · 수학 문제를 미스트랄에게 넣어 비교» — 다른 서버 · 모델도 같은 문제로 잰다:
#   QBENCH_URL(기본 Basalt localhost:8091) · QBENCH_MODEL(기본 qwen4-35b-a3b) · QBENCH_EXTRA(요청 본문에 더할 JSON — 예 나노 권장 샘플링).
import os as _os
QURL = _os.environ.get("QBENCH_URL", "http://localhost:8091/v1/chat/completions")
QMODEL = _os.environ.get("QBENCH_MODEL", "qwen4-35b-a3b")
QEXTRA = json.loads(_os.environ.get("QBENCH_EXTRA") or "{}")

def norm(x): return json.loads(json.dumps(x))

def build():
    out = {}
    for pid, entry, prompt, ref, tests in P:
        cases = []
        for args in tests():
            try: exp = ref(*args)
            except ValueError: exp = "ValueError"
            cases.append([norm(list(args)), norm(exp)])
        out[pid] = {"entry": entry, "cases": cases}
    json.dump(out, open(TESTS, "w"))
    print({k: len(v["cases"]) for k, v in out.items()})

RUNNER = r'''
import json, sys, time
T = json.load(open(sys.argv[1])); pid = sys.argv[2]; t = T[pid]; entry = t["entry"]
ns = {}
exec(open(sys.argv[3]).read(), ns)
def norm(x): return json.loads(json.dumps(x))
fails = 0; first = None
for args, exp in t["cases"]:
    try:
        if pid == "c5":
            o = ns[entry](args[0]); got = []
            for op in args[1]:
                if op[0] == "get": got.append(o.get(op[1]))
                else: o.put(op[1], op[2]); got.append(None)
        elif pid == "c2":
            got = ns[entry]([tuple(x) for x in args[0]], args[1])
        elif pid in ("c6",):
            got = ns[entry](args[0], [tuple(x) for x in args[1]], *args[2:])
        elif pid == "c8":
            got = ns[entry](args[0], [tuple(x) for x in args[1]])
        else:
            got = ns[entry](*args)
        got = norm(got)
    except ValueError:
        got = "ValueError"
    except Exception as e:
        got = "EXC:" + type(e).__name__
    ok = got == exp
    if pid in ("c12", "c1") and not ok and isinstance(got, (list, float, int)) and isinstance(exp, (list, float, int)):
        a = got if isinstance(got, list) else [got]; b = exp if isinstance(exp, list) else [exp]
        ok = len(a) == len(b) and all(abs(float(x) - float(y)) < 1e-6 for x, y in zip(a, b))
    if not ok:
        fails += 1
        if first is None: first = str(got)[:80]
print(json.dumps({"n": len(t["cases"]), "fails": fails, "first": first}))
'''

def grade(pid, code, timeout=90):
    with tempfile.TemporaryDirectory() as d:
        open(os.path.join(d, "cand.py"), "w").write(code); open(os.path.join(d, "run.py"), "w").write(RUNNER)
        t = time.time()
        try:
            p = subprocess.run([sys.executable, "-I", os.path.join(d, "run.py"), TESTS, pid, os.path.join(d, "cand.py")],
                               capture_output=True, text=True, timeout=timeout, cwd=d)
        except subprocess.TimeoutExpired:
            return {"ok": False, "why": "timeout", "sec": timeout}
        sec = round(time.time() - t, 1)
        try:
            r = json.loads(p.stdout.strip().splitlines()[-1]); return {"ok": r["fails"] == 0, "why": f'{r["fails"]}/{r["n"]} fail {r["first"]}' if r["fails"] else "", "sec": sec}
        except Exception:
            return {"ok": False, "why": "crash " + (p.stderr.strip().splitlines() or ["?"])[-1][:100], "sec": sec}

def extract(text):
    bl = re.findall(r"```(?:python|py)?\s*\n(.*?)```", text, re.S)
    return bl[-1] if bl else ""

SYS = "You are an expert Python programmer. Reply with exactly one ```python code block``` containing the complete, self-contained implementation (standard library only, no input/print, no tests). Put any reasoning before the code block."

def ask(eff, prompt):
    body = {"model": QMODEL, "messages": [{"role": "system", "content": SYS}, {"role": "user", "content": "다음을 파이썬으로 구현하라.\n\n" + prompt}],
            "stream": True, "stream_options": {"include_usage": True}, "max_tokens": 32768, **QEXTRA}
    if eff != "none": body["reasoning_effort"] = eff
    else: body["reasoning_effort"] = "none"
    req = urllib.request.Request(QURL, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    t = time.time(); txt = ""; usage = {}
    with urllib.request.urlopen(req, timeout=3600) as r:
        for line in r:
            line = line.decode().strip()
            if not line.startswith("data:") or line == "data: [DONE]": continue
            j = json.loads(line[5:])
            if j.get("usage"): usage = j["usage"]
            for ch in j.get("choices") or []:
                txt += (ch.get("delta") or {}).get("content") or ""
    ct = usage.get("completion_tokens", 0); rt = ((usage.get("completion_tokens_details") or {}).get("reasoning_tokens")) or 0
    return txt, ct, rt, round(time.time() - t, 1)

def qwen(efforts, conc, reps):
    jobs = [(e, pid, prompt) for rep in range(reps) for e in efforts for pid, _, prompt, _, _ in P]
    def one(j):
        e, pid, prompt = j
        try: txt, ct, rt, wall = ask(e, prompt)
        except Exception as ex: return {"eff": e, "q": pid, "ok": False, "why": "req " + str(ex)[:80], "ct": 0, "rt": 0, "wall": 0}
        g = grade(pid, extract(txt))
        return {"eff": e, "q": pid, "ok": g["ok"], "why": g["why"], "ct": ct, "rt": rt, "wall": wall, "test_sec": g["sec"]}
    with cf.ThreadPoolExecutor(conc) as ex:
        for r in ex.map(one, jobs): print(json.dumps(r, ensure_ascii=False), flush=True)

def grade_file(path):
    text = open(path).read(); parts = re.split(r"(?m)^##\s*(c\d+)\b.*$", text)
    got = {parts[i]: parts[i + 1] for i in range(1, len(parts) - 1, 2)}
    for pid, *_ in P:
        g = grade(pid, extract(got.get(pid, "")))
        print(json.dumps({"q": pid, **g}, ensure_ascii=False))

if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "build": build()
    elif cmd == "qwen": qwen(sys.argv[2].split(","), int(sys.argv[3]), int(sys.argv[4]))
    elif cmd == "grade": grade_file(sys.argv[2])
