# Codeforces 2024년 말 대회(난이도 1600~2300) 21문제로 모델의 코딩을 잰다 — qcode_bench(12문제 · 위가 막힘)보다 어려운 판.
# [WHY 2026-12-18] 사용자 «Qwen 에게 냈던 문제를 미스트랄에게 · 구분점이 없으면 인터넷에서 더 어려운 문제를». 예전 12문제는
#   Qwen high 33/36 · 나노 high 36/36 이라 위가 막혀 있다.
#   문제 · 공식 테스트 = huggingface open-r1/codeforces(test 나눔 = 2024년 10~12월 대회) — 저장소에 넣지 않고 처음 돌 때 받아
#   qcf24_set.json 에 둔다(커밋 안 함). 고르는 조건: 난이도 1600~2300 · 표준 입출력 · 대화형 아님 · 채점기 없음(답이 하나) ·
#   공식 테스트 5개 이상(데이터셋은 아주 큰 테스트를 뺐다 — 그래서 속도보다 정답을 본다) · 답이 여럿인 2028/D 제외.
#   ⚠ 2024년 문제라 두 모델이 해설을 학습했을 수 있다 — 2026년 수학(qhard26)보다 오염 위험이 크다.
#   채점 = 모델 답의 마지막 ```python 블록을 각 테스트 입력으로 돌려 출력 낱말이 모두 같으면(대소문자 무시 — YES/NO) 정답.
#   시간 상한 = max(10초, 제한 × 5) — 파이썬이라 넉넉히.
#   python3 qcf24.py fetch · python3 qcf24.py run <efforts> <conc> <reps>   (QBENCH_URL · QBENCH_MODEL · QBENCH_EXTRA = qbench3r 과 같다)
import json, os, re, subprocess, sys, tempfile, time, urllib.request, concurrent.futures as cf

HERE = os.path.dirname(os.path.abspath(__file__))
SET = os.path.join(HERE, "qcf24_set.json")
QURL = os.environ.get("QBENCH_URL", "http://localhost:8091/v1/chat/completions")
QMODEL = os.environ.get("QBENCH_MODEL", "qwen4-35b-a3b")
QEXTRA = json.loads(os.environ.get("QBENCH_EXTRA") or "{}")
SYS = ("You are an expert competitive programmer. Solve the problem in Python 3. Read from standard input and write to standard output. "
       "Reply with exactly one ```python code block``` containing the complete program (standard library only). Put any reasoning before the code block.")
SKIP = {"2028/D"}  # 답이 여럿 — 채점기가 필요


def fetch():
    rows, off = [], 0
    while True:
        u = f"https://datasets-server.huggingface.co/rows?dataset=open-r1/codeforces&config=default&split=test&offset={off}&length=100"
        rr = [r["row"] for r in json.load(urllib.request.urlopen(u, timeout=120)).get("rows", [])]
        rows += rr; off += 100
        if len(rr) < 100: break
    sel = [r for r in rows if r.get("rating") and 1600 <= r["rating"] <= 2300 and not r.get("generated_checker") and not r.get("interaction_format")
           and r.get("input_mode") == "stdio" and len(r.get("official_tests") or []) >= 5 and r["id"] not in SKIP]
    out = []
    for r in sel:
        ex = "\n\n".join(f"Example input:\n{e['input']}\nExample output:\n{e['output']}" for e in (r.get("examples") or []))
        text = (f"# {r['title']}\nTime limit: {r['time_limit']} s · Memory limit: {r['memory_limit']} MB\n\n{r['description']}\n\n"
                f"## Input\n{r['input_format']}\n\n## Output\n{r['output_format']}\n\n## Examples\n{ex}\n\n## Note\n{r.get('note') or ''}")
        out.append({"id": r["id"], "rating": r["rating"], "tl": r["time_limit"], "prompt": text, "tests": r["official_tests"]})
    json.dump(out, open(SET, "w"), ensure_ascii=False)
    print(len(out), "문제", [(q["id"], q["rating"], len(q["tests"])) for q in out])


def extract(txt):
    bl = re.findall(r"```(?:python|py)?\s*\n(.*?)```", txt, re.S)
    return bl[-1] if bl else ""


def toks(s): return s.lower().split()


def grade(q, code):
    if not code.strip(): return False, "코드 없음", 0
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as f: f.write(code); path = f.name
    lim = max(10.0, q["tl"] * 5); t0 = time.time()
    try:
        for i, t in enumerate(q["tests"]):
            try:
                p = subprocess.run([sys.executable, "-I", path], input=t["input"].replace("\r\n", "\n"), capture_output=True, text=True, timeout=lim)
            except subprocess.TimeoutExpired:
                return False, f"시간 초과 {i + 1}번", round(time.time() - t0, 1)
            if p.returncode != 0: return False, f"오류 {i + 1}번 {p.stderr.strip().splitlines()[-1][:60] if p.stderr.strip() else ''}", round(time.time() - t0, 1)
            if toks(p.stdout) != toks(t["output"]): return False, f"틀림 {i + 1}번", round(time.time() - t0, 1)
        return True, "", round(time.time() - t0, 1)
    finally:
        os.unlink(path)


def ask(eff, q):
    body = {"model": QMODEL, "messages": [{"role": "system", "content": SYS}, {"role": "user", "content": q["prompt"]}],
            "max_tokens": 32768, "reasoning_effort": eff, "stream": True, "stream_options": {"include_usage": True}, **QEXTRA}
    req = urllib.request.Request(QURL, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    t0 = time.time(); txt = ""; usage = {}
    try:
        with urllib.request.urlopen(req, timeout=7200) as r:
            for line in r:
                line = line.decode().strip()
                if not line.startswith("data:") or line == "data: [DONE]": continue
                j = json.loads(line[5:])
                if j.get("usage"): usage = j["usage"]
                for ch in j.get("choices") or []: txt += (ch.get("delta") or {}).get("content") or ""
    except Exception as e:
        return dict(eff=eff, q=q["id"], rating=q["rating"], ok=False, why="req " + str(e)[:80], ct=0, wall=round(time.time() - t0, 1))
    wall = round(time.time() - t0, 1)
    ok, why, sec = grade(q, extract(txt))
    return dict(eff=eff, q=q["id"], rating=q["rating"], ok=ok, why=why, ct=usage.get("completion_tokens", 0), wall=wall, test_sec=sec)


def run(efforts, conc, reps):
    qs = json.load(open(SET))
    jobs = [(e, q) for rep in range(reps) for e in efforts for q in qs]
    with cf.ThreadPoolExecutor(conc) as ex:
        for r in ex.map(lambda a: ask(*a), jobs): print(json.dumps(r, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "fetch": fetch()
    elif sys.argv[1] == "run": run(sys.argv[2].split(","), int(sys.argv[3]), int(sys.argv[4]))
