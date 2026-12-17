# Qwen4(Basalt · GPU 호스트 :8091 — 그 호스트에서 돌린다) 생각 단계별 지능·속도 측정 — 사용자 12-15 «생각 단계별로 어느 정도 차이가 나는지 · 지능과 토큰 속도»
# 문제 = 답을 파이썬으로 미리 계산해 둔 것만(채점 = 마지막 줄 «ANSWER: x» 완전 일치). 모델이 쓴 코드는 실행하지 않는다.
import json, time, sys, urllib.request, concurrent.futures as cf, itertools, math, datetime

URL = "http://localhost:8091/v1/chat/completions"
EFFORTS = sys.argv[1].split(",") if len(sys.argv) > 1 else ["none", "low", "medium", "high", "xhigh", "max"]
CONC = int(sys.argv[2]) if len(sys.argv) > 2 else 4

import itertools, math
from fractions import Fraction
from functools import lru_cache
def h1(): return sum(1 for a in range(1,21) for b in range(a,21) for c in range(b,21) if a+b+c==20)
def h2(): return sum(1 for n in range(1,10001) if sum(n%d==0 for d in (3,5,7))==2)
def h3():
    def v(p,n):
        s=0
        while n: n//=p; s+=n
        return s
    return min(v(2,2026)//2, v(3,2026))
def h4(): return sum(1 for x in range(-10,11) for y in range(-10,11) if x*x+y*y<100)
def h5():
    n=1
    while True:
        f=math.factorial(n)
        if f%(2**20*3**10)==0: return n
        n+=1
def h6(): return sum(1 for p in itertools.permutations(range(1,9)) if all(p[i+1]!=p[i]+1 for i in range(7)))
def h7():
    from itertools import combinations
    c=0
    for h in combinations(range(52),4):
        if len({x//13 for x in h})==2: c+=1
    return str(Fraction(c, math.comb(52,4)))
def h8(): return sum(map(int,str(2**100)))
def h10(): return sum(1 for n in range(10000,100000) if str(n)==str(n)[::-1] and n%11==0)
def h11(): return 42
def h12():
    M=10**9+7; n=10; dp=[1,1,2,5]
    for i in range(4,n+1): dp.append(2*dp[-1]+dp[-3])
    return dp[n]
def h13():  # 1..100 중 서로 다른 세 수의 합이 100 이고 셋 다 홀수인 집합 수
    return sum(1 for a in range(1,100,2) for b in range(a+2,100,2) for c in range(b+2,100,2) if a+b+c==100)
Q=[("h1","양의 정수 a ≤ b ≤ c 가 a+b+c = 20 을 만족하는 순서쌍 (a,b,c) 의 개수는?",h1),
("h2","1 이상 10000 이하의 정수 가운데 3, 5, 7 중 정확히 두 수로만 나누어떨어지는 수의 개수는?",h2),
("h3","2026! 을 12진법으로 쓸 때 끝에 붙는 0 의 개수는?",h3),
("h4","x^2 + y^2 < 100 을 만족하는 정수 격자점 (x, y) 의 개수는?",h4),
("h5","n! 이 2^20 × 3^10 으로 나누어떨어지는 가장 작은 양의 정수 n 은?",h5),
("h6","1~8 의 순열 가운데 어떤 위치에서도 i 바로 다음에 i+1 이 오지 않는 순열의 개수는?",h6),
("h7","52장 카드에서 4장을 무작위로 뽑을 때 정확히 두 가지 무늬만 나올 확률을 기약분수 a/b 로 답하라.",h7),
("h8","2^100 의 각 자리 숫자의 합은?",h8),
("h10","다섯 자리 회문수(앞뒤로 읽어도 같은 수) 가운데 11 의 배수는 몇 개인가?",h10),
("h11","공정한 주사위를 6 이 두 번 연속으로 나올 때까지 던진다. 던지는 횟수의 기댓값은?",h11),
("h12","2×10 판을 도미노(2×1)와 L자 트로미노(회전 가능)로 빈틈없이 채우는 방법의 수는?",h12),
("h13","1 이상 99 이하의 서로 다른 홀수 세 개의 합이 100 이 되는 집합의 개수는?",h13)]

ANS = {k: str(f()) for k, _, f in Q}
SYS = "문제를 풀고 맨 마지막 줄에 정확히 `ANSWER: <답>` 한 줄만 써라. 단위·설명 없이 답만."

def ask(eff, qid, text):
    body = {"model": "qwen4-35b-a3b", "messages": [{"role": "system", "content": SYS}, {"role": "user", "content": text}],
            "max_tokens": 32768, "reasoning_effort": eff, "stream": True, "stream_options": {"include_usage": True}}
    req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    t0 = time.time(); first = None; content = ""; usage = {}
    with urllib.request.urlopen(req, timeout=3600) as r:
        for line in r:
            line = line.decode().strip()
            if not line.startswith("data:") or line == "data: [DONE]": continue
            j = json.loads(line[5:])
            if j.get("usage"): usage = j["usage"]
            for ch in j.get("choices") or []:
                d = ch.get("delta") or {}
                if (d.get("content") or d.get("reasoning_content")) and first is None: first = time.time()
                content += d.get("content") or ""
    t1 = time.time()
    got = ""
    for l in content.strip().splitlines()[::-1]:
        if "ANSWER:" in l: got = l.split("ANSWER:", 1)[1].strip().strip("`").strip(); break
    ct = usage.get("completion_tokens", 0)
    rt = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
    return dict(eff=eff, q=qid, ok=got.replace(" ", "") == ANS[qid].replace(" ", ""), got=got, want=ANS[qid],
                ct=ct, rt=rt, wall=round(t1 - t0, 1), ttft=round((first or t1) - t0, 2),
                tps=round(ct / max(1e-6, t1 - (first or t0)), 1))

if __name__ == "__main__":
    jobs = [(e, k, t) for e in EFFORTS for k, t, _ in Q]
    out = []
    with cf.ThreadPoolExecutor(CONC) as ex:
        for r in ex.map(lambda a: ask(*a), jobs):
            out.append(r); print(json.dumps(r, ensure_ascii=False), flush=True)
    json.dump(out, open("/tmp/qbench_hard.json", "w"), ensure_ascii=False)
