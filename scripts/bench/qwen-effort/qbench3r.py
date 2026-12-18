# Qwen4(Basalt · GPU 호스트 :8091 — 그 호스트에서 돌린다) 생각 단계별 지능·속도 측정 — 사용자 12-15 «생각 단계별로 어느 정도 차이가 나는지 · 지능과 토큰 속도»
# 문제 = 답을 파이썬으로 미리 계산해 둔 것만(채점 = 마지막 줄 «ANSWER: x» 완전 일치). 모델이 쓴 코드는 실행하지 않는다.
import json, time, sys, urllib.request, concurrent.futures as cf, itertools, math, datetime

# [WHY 2026-12-18] 사용자 «Qwen 에게 냈던 코딩 · 수학 문제를 미스트랄에게 넣어 비교» — 다른 서버 · 모델도 같은 문제로 잰다:
#   QBENCH_URL(기본 Basalt localhost:8091) · QBENCH_MODEL(기본 qwen4-35b-a3b) · QBENCH_EXTRA(요청 본문에 더할 JSON — 예 나노 권장 샘플링).
import os as _os
QURL = _os.environ.get("QBENCH_URL", "http://localhost:8091/v1/chat/completions")
QMODEL = _os.environ.get("QBENCH_MODEL", "qwen4-35b-a3b")
QEXTRA = json.loads(_os.environ.get("QBENCH_EXTRA") or "{}")
URL = QURL
EFFORTS = sys.argv[1].split(",") if len(sys.argv) > 1 else ["none", "low", "medium", "high", "xhigh", "max"]
CONC = int(sys.argv[2]) if len(sys.argv) > 2 else 4

import itertools, math
from fractions import Fraction
from functools import lru_cache
def x1():  # {1..15} 부분집합 중 합이 5의 배수(공집합 포함)
    return sum(1 for m in range(1<<15) if sum(i+1 for i in range(15) if m>>i&1)%5==0)
def x2():  # 1..10^6 중 완전제곱·완전세제곱·완전오제곱 중 하나 이상
    s=set()
    for k in (2,3,5):
        b=1
        while b**k<=10**6: s.add(b**k); b+=1
    return len(s)
def x3():  # 1..10 순열 중 사이클이 정확히 3개
    @lru_cache(None)
    def c(n,k):
        if n==0 and k==0: return 1
        if n==0 or k==0: return 0
        return c(n-1,k-1)+(n-1)*c(n-1,k)
    return c(10,3)
def x4():  # 100 을 서로 다른 양의 정수의 합으로 쓰는 방법 수
    dp=[1]+[0]*100
    for p in range(1,101):
        for s in range(100,p-1,-1): dp[s]+=dp[s-p]
    return dp[100]
def x5(): return sum(1 for m in range(1<<15) if "010" not in format(m,"015b"))
def x6():
    P=[p for p in range(2,1003) if all(p%q for q in range(2,int(p**.5)+1))]
    ps=set(P); return sum(p for p in P if p<1000 and p+2 in ps)
def x7():  # 6x6 판 · 대각선 칸 금지 · 서로 공격하지 않는 룩 5개
    c=0
    for rows in itertools.combinations(range(6),5):
        for cols in itertools.permutations(range(6),5):
            if all(r!=k for r,k in zip(rows,cols)): c+=1
    return c
def x8(): return sum(1 for a in range(1,101) for b in range(a,101) for cc in range(b,101) if a+b+cc==100 and a+b>cc)
def x9(): return sum(1 for n in range(1000,10000) if sum(map(int,str(n)))==20)
def x10():
    n=2**30-1; p=2; best=1
    while p*p<=n:
        while n%p==0: best=p; n//=p
        p+=1
    return max(best,n)
def x11():
    c=0; x,y=2,1
    while x<10**6: c+=1; x,y=2*x+3*y, x+2*y
    return c
def x12():  # 정육면체 면을 3색으로 칠하기(회전 동치)
    return (3**6+6*3**3+3*3**4+8*3**2+6*3**3)//24
def x13(): return sum(1 for n in range(1,2027) if math.gcd(n,2026*3)==1)
def x14():  # (0,0)→(8,8) 오른쪽·위 · 끝점 말고는 대각선 y=x 에 닿지 않고 늘 y<x
    @lru_cache(None)
    def f(x,y):
        if (x,y)==(8,8): return 1
        r=0
        if x<8 and (x+1>y or (x+1,y)==(8,8)): r+=f(x+1,y)
        if y<8 and (y+1<x or (x,y+1)==(8,8)): r+=f(x,y+1)
        return r
    return f(1,0)
def x15():  # 1..30 에서 서로 다른 세 수 a<b<c 가 등차수열인 경우 중 a+b+c 가 9의 배수
    return sum(1 for a in range(1,31) for d in range(1,30) if a+2*d<=30 and (3*a+3*d)%9==0)
def x16():  # 0..9 숫자 각 1번씩 쓰는 10자리 수(앞자리 0 불가) 중 11의 배수
    c=0
    for p in itertools.permutations(range(10)):
        if p[0] and (sum(p[0::2])-sum(p[1::2]))%11==0: c+=1
    return c
def x17():  # 무작위 순열(n=10) 에서 고정점 개수 X 의 E[X^3]
    return 5
def x18():  # 길이 10 문자열(문자 A,B,C) 중 같은 문자가 연속 안 나오고 첫·끝 문자가 다른 것
    return sum(1 for s in itertools.product("ABC",repeat=10) if all(s[i]!=s[i+1] for i in range(9)) and s[0]!=s[-1])
Q=[("x1","집합 {1,2,…,15} 의 부분집합(공집합 포함) 가운데 원소의 합이 5 의 배수인 것은 몇 개인가?",x1),
("x2","1 이상 1,000,000 이하의 정수 가운데 완전제곱수·완전세제곱수·완전오제곱수 중 적어도 하나인 수는 몇 개인가?",x2),
("x3","1~10 의 순열 가운데 사이클 분해했을 때 사이클이 정확히 3개인 순열은 몇 개인가?",x3),
("x4","100 을 서로 다른 양의 정수들의 합으로 나타내는 방법의 수는? (순서 무시, 100 자체도 한 가지)",x4),
("x5","길이 15 의 0/1 문자열 가운데 부분문자열 010 을 포함하지 않는 것은 몇 개인가?",x5),
("x6","p 와 p+2 가 모두 소수이고 p < 1000 인 모든 p 의 합은?",x6),
("x7","6×6 체스판에서 주대각선 6칸은 쓸 수 없다. 서로 공격하지 않는 룩 5개를 놓는 방법의 수는? (룩끼리 구별 없음)",x7),
("x8","세 변의 길이가 양의 정수이고 둘레가 100 인 (합동이 아닌) 삼각형의 개수는?",x8),
("x9","각 자리 숫자의 합이 20 인 네 자리 양의 정수는 몇 개인가?",x9),
("x10","2^30 − 1 의 가장 큰 소인수는?",x10),
("x11","x^2 − 3y^2 = 1 을 만족하는 양의 정수 해 (x, y) 가운데 x < 1,000,000 인 것은 몇 개인가?",x11),
("x12","정육면체의 6개 면을 3가지 색(같은 색 반복 가능)으로 칠하는 방법은 회전으로 겹치는 것을 같게 볼 때 몇 가지인가?",x12),
("x13","1 이상 2026 이하의 정수 가운데 6078 과 서로소인 수는 몇 개인가?",x13),
("x14","격자점 (0,0) 에서 (8,8) 까지 오른쪽·위쪽으로 한 칸씩 이동한다. 출발점과 도착점을 빼면 모든 점이 y < x 를 만족하는 경로의 수는?",x14),
("x15","1 이상 30 이하의 서로 다른 세 정수 a < b < c 가 등차수열을 이루고 a+b+c 가 9 의 배수인 경우의 수는?",x15),
("x16","0~9 를 한 번씩 모두 써서 만든 10자리 수(맨 앞자리 0 불가) 가운데 11 의 배수는 몇 개인가?",x16),
("x17","1~10 의 무작위 순열에서 고정점 개수를 X 라 할 때 E[X^3] 은?",x17),
("x18","문자 A, B, C 로 만든 길이 10 의 문자열 가운데 같은 문자가 연달아 오지 않고 첫 문자와 마지막 문자가 다른 것은 몇 개인가?",x18)]

ANS = {k: str(f()) for k, _, f in Q}
SYS = "문제를 풀고 맨 마지막 줄에 정확히 `ANSWER: <답>` 한 줄만 써라. 단위·설명 없이 답만."

def ask(eff, qid, text):
    body = {"model": QMODEL, "messages": [{"role": "system", "content": SYS}, {"role": "user", "content": text}],
            "max_tokens": 32768, "reasoning_effort": eff, "stream": True, "stream_options": {"include_usage": True}, **QEXTRA}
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
                if (d.get("content") or d.get("reasoning_content") or d.get("reasoning")) and first is None: first = time.time()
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
    REPS = int(sys.argv[3]) if len(sys.argv) > 3 else 3
    import collections, os
    done = collections.Counter()
    if os.path.exists("/tmp/qbench3.part1"):
        for l in open("/tmp/qbench3.part1"):
            if l.startswith("{"): j = json.loads(l); done[(j["eff"], j["q"])] += 1
    jobs = [(e, k, t) for rep in range(REPS) for e in EFFORTS for k, t, _ in Q if done[(e, k)] <= rep and not done.update({(e, k): 0})]
    out = []
    with cf.ThreadPoolExecutor(CONC) as ex:
        for r in ex.map(lambda a: ask(*a), jobs):
            out.append(r); print(json.dumps(r, ensure_ascii=False), flush=True)
    json.dump(out, open("/tmp/qbench3.json", "w"), ensure_ascii=False)
