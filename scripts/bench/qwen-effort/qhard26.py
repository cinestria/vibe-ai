# 2026년 경시 수학(AIME 2026 I·II 30문제 + HMMT 2026 2월 중 정수 답 16문제)으로 모델을 잰다 — qbench3r 보다 어려운 판.
# [WHY 2026-12-18] 사용자 «Qwen 에게 냈던 문제를 미스트랄에게 넣어 비교 · 구분점이 없으면 인터넷에서 더 어려운 문제를».
#   예전 18문제는 Qwen high 52/54 라 위가 막혀 있다. 2026년 2월 대회 문제라 두 모델이 학습 때 봤을 가능성이 낮다.
#   문제 · 정답 = MathArena 공개 데이터셋(huggingface MathArena/aime_2026 · hmmt_feb_2026) — 저장소에 넣지 않고 처음 돌 때 받아
#   qhard26_set.json 에 둔다(커밋 안 함). 채점 = 마지막 줄 «ANSWER: <정수>» 완전 일치.
#   python3 qhard26.py fetch                → 문제 받기(인터넷 되는 곳에서 — 받은 파일을 GPU 호스트로 옮겨도 된다)
#   python3 qhard26.py run <efforts> <conc> <reps>   → QBENCH_URL · QBENCH_MODEL · QBENCH_EXTRA(qbench3r 과 같은 뜻)
import json, os, re, sys, time, urllib.request, concurrent.futures as cf

HERE = os.path.dirname(os.path.abspath(__file__))
SET = os.path.join(HERE, "qhard26_set.json")
QURL = os.environ.get("QBENCH_URL", "http://localhost:8091/v1/chat/completions")
QMODEL = os.environ.get("QBENCH_MODEL", "qwen4-35b-a3b")
QEXTRA = json.loads(os.environ.get("QBENCH_EXTRA") or "{}")
SYS = "문제를 풀고 맨 마지막 줄에 정확히 `ANSWER: <답>` 한 줄만 써라. 단위·설명 없이 답만."
INT = re.compile(r"-?\d+")


def fetch():
    out = []
    for ds, tag in (("aime_2026", "aime"), ("hmmt_feb_2026", "hmmt")):
        u = f"https://datasets-server.huggingface.co/rows?dataset=MathArena/{ds}&config=default&split=train&offset=0&length=100"
        rows = [r["row"] for r in json.load(urllib.request.urlopen(u, timeout=60))["rows"]]
        for r in rows:
            a = str(r["answer"]).strip()
            if INT.fullmatch(a):  # 채점을 완전 일치로 — 정수 답만
                out.append({"id": f"{tag}{r['problem_idx']}", "problem": r["problem"], "answer": a})
    json.dump(out, open(SET, "w"), ensure_ascii=False)
    print(len(out), "문제")


def ask(eff, q):
    body = {"model": QMODEL, "messages": [{"role": "system", "content": SYS}, {"role": "user", "content": q["problem"]}],
            "max_tokens": 32768, "reasoning_effort": eff, "stream": True, "stream_options": {"include_usage": True}, **QEXTRA}
    req = urllib.request.Request(QURL, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    t0 = time.time(); content = ""; usage = {}; fin = ""
    try:
        with urllib.request.urlopen(req, timeout=7200) as r:
            for line in r:
                line = line.decode().strip()
                if not line.startswith("data:") or line == "data: [DONE]": continue
                j = json.loads(line[5:])
                if j.get("usage"): usage = j["usage"]
                for ch in j.get("choices") or []:
                    content += (ch.get("delta") or {}).get("content") or ""
                    fin = ch.get("finish_reason") or fin
    except Exception as e:
        return dict(eff=eff, q=q["id"], ok=False, got="", want=q["answer"], why="req " + str(e)[:80], ct=0, wall=round(time.time() - t0, 1))
    got = ""
    for l in content.strip().splitlines()[::-1]:
        # 모델이 붙이는 꾸밈(**굵게** · `코드` · $수식$ · \boxed{})을 걷는다 — 첫 측정에서 «393**» 이 오답으로 잡혔다
        if "ANSWER:" in l: got = re.sub(r"\\boxed\{([^}]*)\}", r"\1", l.split("ANSWER:", 1)[1]).strip().strip("`$* ").strip(); break
    return dict(eff=eff, q=q["id"], ok=got == q["answer"], got=got[:30], want=q["answer"], fin=fin,
                ct=usage.get("completion_tokens", 0), wall=round(time.time() - t0, 1))


def run(efforts, conc, reps):
    qs = json.load(open(SET))
    jobs = [(e, q) for rep in range(reps) for e in efforts for q in qs]
    with cf.ThreadPoolExecutor(conc) as ex:
        for r in ex.map(lambda a: ask(*a), jobs): print(json.dumps(r, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "fetch": fetch()
    elif sys.argv[1] == "run": run(sys.argv[2].split(","), int(sys.argv[3]), int(sys.argv[4]))
