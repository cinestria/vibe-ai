# Qwen4(Basalt · GPU 호스트 :8091 — 그 호스트에서 돌린다) 생각 단계별 지능·속도 측정 — 사용자 12-15 «생각 단계별로 어느 정도 차이가 나는지 · 지능과 토큰 속도»
# 문제 = 답을 파이썬으로 미리 계산해 둔 것만(채점 = 마지막 줄 «ANSWER: x» 완전 일치). 모델이 쓴 코드는 실행하지 않는다.
import json, time, sys, urllib.request, concurrent.futures as cf, itertools, math, datetime

URL = "http://localhost:8091/v1/chat/completions"
EFFORTS = sys.argv[1].split(",") if len(sys.argv) > 1 else ["none", "low", "medium", "high", "xhigh", "max"]
CONC = int(sys.argv[2]) if len(sys.argv) > 2 else 4

def a_mod():  return sum(1 for n in range(1, 1001) if (n*n + n + 41) % 43 == 0)
def a_pow():  return pow(7, 2026, 1000)
def a_dice(): # P(max+min == 7) for 3 dice → 분수
    from fractions import Fraction
    c = sum(1 for t in itertools.product(range(1, 7), repeat=3) if max(t) + min(t) == 7); return str(Fraction(c, 216))
def a_bits():
    return sum(1 for b in range(1 << 12) if "111" not in format(b, "012b"))
def a_day(): return datetime.date(2031, 3, 17).strftime("%A")
def a_mdd():
    eq = [100, 112, 105, 98, 120, 90, 95, 130, 117, 140]; pk = eq[0]; m = 0
    for v in eq: pk = max(pk, v); m = max(m, (pk - v) / pk)
    return f"{m*100:.1f}"
def a_code():
    x = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5]; s = 0
    for i, v in enumerate(x):
        if i % 3 == 0: s += v * i
        elif v % 2: s -= v
        else: s += v // 2
    return s
def a_lis():
    a = [10, 9, 2, 5, 3, 7, 101, 18, 4, 8, 6, 12, 15, 1, 16]
    d = []
    import bisect
    for v in a:
        i = bisect.bisect_left(d, v); d[i:i+1] = [v]
    return len(d)
def a_coins():
    coins = [1, 7, 10, 22]; N = 100; INF = 10**9; dp = [0] + [INF]*N
    for n in range(1, N+1): dp[n] = min(dp[n-c] + 1 for c in coins if c <= n)
    return dp[N]
def a_paths():  # 6x6 격자 (0,0)→(6,6) 오른쪽·위만 · (2,2)와 (4,3) 통과 금지
    from functools import lru_cache
    bad = {(2, 2), (4, 3)}
    @lru_cache(None)
    def f(x, y):
        if (x, y) in bad: return 0
        if (x, y) == (0, 0): return 1
        return (f(x-1, y) if x else 0) + (f(x, y-1) if y else 0)
    return f(6, 6)
def a_kelly(): # 승률 0.55 · 이익 1.2배 · 손실 1배 → 켈리 비중 %
    p, b = 0.55, 1.2; return f"{(p*b - (1-p))/b*100:.2f}"
def a_cagr(): return f"{((2.5)**(1/3.5) - 1)*100:.2f}"

Q = [
 ("mod",   "1 이상 1000 이하의 정수 n 가운데 n^2 + n + 41 이 43 으로 나누어떨어지는 n 은 몇 개인가?", a_mod),
 ("pow",   "7^2026 을 1000 으로 나눈 나머지는?", a_pow),
 ("dice",  "공정한 주사위 3개를 던질 때 (최댓값 + 최솟값) = 7 일 확률을 기약분수 a/b 로 답하라.", a_dice),
 ("bits",  "길이 12 의 0/1 문자열 가운데 1 이 세 번 연속으로 나오지 않는 것은 몇 개인가?", a_bits),
 ("day",   "2031년 3월 17일은 무슨 요일인가? 영어 요일 이름(예: Monday)으로 답하라.", a_day),
 ("mdd",   "자산 곡선이 [100, 112, 105, 98, 120, 90, 95, 130, 117, 140] 일 때 최대낙폭(MDD, 직전 고점 대비 %)은? 소수 첫째 자리까지 숫자만.", a_mdd),
 ("code",  "다음 파이썬 코드의 출력은?\nx=[3,1,4,1,5,9,2,6,5,3,5]\ns=0\nfor i,v in enumerate(x):\n    if i%3==0: s+=v*i\n    elif v%2: s-=v\n    else: s+=v//2\nprint(s)", a_code),
 ("lis",   "수열 [10, 9, 2, 5, 3, 7, 101, 18, 4, 8, 6, 12, 15, 1, 16] 의 최장 순증가 부분수열 길이는?", a_lis),
 ("coins", "동전 액면이 1, 7, 10, 22 일 때 100 을 만드는 최소 동전 수는?", a_coins),
 ("paths", "격자점 (0,0) 에서 (6,6) 까지 오른쪽(+x)·위쪽(+y) 한 칸씩만 이동한다. 점 (2,2) 와 (4,3) 은 지날 수 없다. 경로의 수는?", a_paths),
 ("kelly", "승률 55%, 이기면 베팅액의 1.2배를 벌고 지면 베팅액을 모두 잃는 내기의 켈리 최적 베팅 비중(%)은? 소수 둘째 자리까지 숫자만.", a_kelly),
 ("cagr",  "3.5년 동안 자산이 2.5배가 되었다. 연복리 성장률(CAGR, %)은? 소수 둘째 자리까지 숫자만.", a_cagr),
]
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
    json.dump(out, open("/tmp/qbench.json", "w"), ensure_ascii=False)
