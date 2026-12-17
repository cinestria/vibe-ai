# 코딩 벤치 문제 세트 — 문제 문구(모델에게 보냄) + 참조 해답(테스트 기대값 생성용) + 테스트 생성기.
# 채점 = 숨긴 테스트 전부 통과(시간 제한 포함). 표준 라이브러리만.
import random, heapq, bisect, re
from collections import OrderedDict, defaultdict

P = []  # (id, entry, prompt, ref, tests)

def add(pid, entry, prompt, ref, tests):
    P.append((pid, entry, prompt.strip(), ref, tests))

# c1 — MDD (직전 봉까지의 고점 기준)
def r_c1(eq):
    if not eq: return 0.0
    peak = eq[0]; mdd = 0.0
    for v in eq:
        if peak > 0: mdd = max(mdd, (peak - v) / peak)
        peak = max(peak, v)
    return round(mdd * 100, 6)
def t_c1():
    rnd = random.Random(1); T = [([],), ([100.0],), ([100, 90, 95, 80, 120, 60],), ([1, 2, 3, 4],), ([5, 4, 3, 2, 1],)]
    for _ in range(30):
        n = rnd.randint(1, 300); v = 100.0; s = []
        for _ in range(n): v *= 1 + rnd.gauss(0, 0.03); s.append(v)
        T.append((s,))
    return T
add("c1", "max_drawdown_pct", """
def max_drawdown_pct(equity: list[float]) -> float
자산 곡선(양수 실수 리스트)의 최대 낙폭을 퍼센트로 반환한다. 낙폭 = (그 시점까지의 최고점 − 현재값) / 그 최고점.
빈 리스트는 0.0. 결과는 round(x, 6) 으로 반올림한다(예: [100, 90, 95, 80, 120, 60] → 50.0).
""", r_c1, t_c1)

# c2 — 가까운 구간 병합
def r_c2(iv, gap):
    iv = sorted(map(tuple, iv)); out = []
    for a, b in iv:
        if out and a - out[-1][1] <= gap: out[-1][1] = max(out[-1][1], b)
        else: out.append([a, b])
    return [tuple(x) for x in out]
def t_c2():
    rnd = random.Random(2); T = [([], 0), ([(1, 3)], 0), ([(1, 3), (4, 5)], 1), ([(1, 3), (5, 6)], 1), ([(5, 6), (1, 10)], 0)]
    for _ in range(40):
        n = rnd.randint(0, 60); iv = []
        for _ in range(n):
            a = rnd.randint(-50, 200); iv.append((a, a + rnd.randint(0, 15)))
        T.append((iv, rnd.randint(0, 4)))
    return T
add("c2", "merge_close", """
def merge_close(intervals: list[tuple[int, int]], gap: int) -> list[tuple[int, int]]
닫힌 정수 구간 (start, end) 목록(start <= end, 정렬 안 됨, 겹칠 수 있음)을 병합한다. 두 구간은 겹치거나,
다음 구간의 start − 앞 구간의 end <= gap 이면 하나로 합친다(gap >= 0). 결과는 start 오름차순 튜플 리스트.
""", r_c2, t_c2)

# c3 — 역전쌍 수 (큰 입력)
def r_c3(a):
    def rec(x):
        if len(x) <= 1: return x, 0
        m = len(x) // 2; L, cl = rec(x[:m]); R, cr = rec(x[m:]); i = j = 0; c = cl + cr; o = []
        while i < len(L) and j < len(R):
            if L[i] <= R[j]: o.append(L[i]); i += 1
            else: o.append(R[j]); c += len(L) - i; j += 1
        o += L[i:]; o += R[j:]; return o, c
    return rec(list(a))[1]
def t_c3():
    rnd = random.Random(3); T = [([],), ([1],), ([2, 1],), ([3, 1, 2],), ([1, 1, 1],)]
    for n in (10, 100, 1000): T.append(([rnd.randint(-5, 5) for _ in range(n)],))
    T.append(([rnd.randint(-10**9, 10**9) for _ in range(200000)],))
    T.append((list(range(150000, 0, -1)),))
    return T
add("c3", "count_inversions", """
def count_inversions(a: list[int]) -> int
i < j 이고 a[i] > a[j] 인 쌍의 수를 반환한다. len(a) 는 최대 200,000 — 한 입력당 수 초 안에 끝나야 한다.
""", r_c3, t_c3)

# c4 — 기간 문자열 파싱
def r_c4(s):
    if not isinstance(s, str) or not re.fullmatch(r"(?:\d+d)?(?:\d+h)?(?:\d+m)?(?:\d+s)?", s) or s == "":
        return "ValueError"
    tot = 0
    for n, u in re.findall(r"(\d+)([dhms])", s): tot += int(n) * {"d": 86400, "h": 3600, "m": 60, "s": 1}[u]
    return tot
def t_c4():
    return [(x,) for x in ["1h30m15s", "2d", "45s", "0s", "1d0h0m1s", "90m", "1m1h", "", "1h 30m", "h", "10x", "1H", "3d4h", "7s7s", "12m", "-1s", "001s"]]
add("c4", "parse_duration", """
def parse_duration(s: str) -> int
"1d2h3m4s" 꼴 문자열을 초로 바꾼다. 단위 d·h·m·s(소문자)는 각각 최대 한 번, 반드시 d → h → m → s 순서, 각 단위 앞엔
음이 아닌 정수(앞자리 0 허용). 적어도 단위 하나는 있어야 한다. 그 밖의 모든 입력(빈 문자열 · 공백 · 순서 위반 · 중복 · 대문자 ·
부호 등)은 ValueError 를 일으킨다.
""", r_c4, t_c4)

# c5 — LRU 캐시 (연산 시퀀스로 채점)
class _LRU:
    def __init__(self, cap): self.c = cap; self.d = OrderedDict()
    def get(self, k):
        if k not in self.d: return -1
        self.d.move_to_end(k); return self.d[k]
    def put(self, k, v):
        if self.c <= 0: return
        if k in self.d: self.d.move_to_end(k)
        self.d[k] = v
        if len(self.d) > self.c: self.d.popitem(last=False)
def r_c5(cap, ops):
    o = _LRU(cap); out = []
    for op in ops:
        if op[0] == "get": out.append(o.get(op[1]))
        else: o.put(op[1], op[2]); out.append(None)
    return out
def t_c5():
    rnd = random.Random(5); T = [(2, [("put", 1, 1), ("put", 2, 2), ("get", 1), ("put", 3, 3), ("get", 2), ("put", 4, 4), ("get", 1), ("get", 3), ("get", 4)]), (0, [("put", 1, 1), ("get", 1)]), (1, [("put", 1, 1), ("put", 1, 5), ("get", 1)])]
    for cap in (1, 3, 10, 1000):
        ops = []
        for _ in range(3000 if cap < 1000 else 200000):
            k = rnd.randint(0, cap * 2)
            ops.append(("get", k) if rnd.random() < 0.5 else ("put", k, rnd.randint(0, 99)))
        T.append((cap, ops))
    return T
add("c5", "LRUCache", """
class LRUCache:
    def __init__(self, capacity: int): ...
    def get(self, key: int) -> int: ...      # 없으면 -1. 있으면 그 키를 가장 최근 사용으로.
    def put(self, key: int, value: int) -> None: ...  # 넣거나 갱신(가장 최근 사용으로). 용량 초과 시 가장 오래 안 쓴 키 제거.
capacity 가 0 이면 아무것도 저장하지 않는다. get·put 은 평균 O(1) 이어야 한다(연산 20만 번).
""", r_c5, t_c5)

# c6 — 최대 K 번 경유 최저가
def r_c6(n, flights, src, dst, k):
    INF = float("inf"); d = [INF] * n; d[src] = 0
    for _ in range(k + 1):
        nd = d[:]
        for u, v, w in flights:
            if d[u] + w < nd[v]: nd[v] = d[u] + w
        d = nd
    return -1 if d[dst] == INF else d[dst]
def t_c6():
    rnd = random.Random(6); T = [(3, [(0, 1, 100), (1, 2, 100), (0, 2, 500)], 0, 2, 1), (3, [(0, 1, 100), (1, 2, 100), (0, 2, 500)], 0, 2, 0), (2, [], 0, 1, 3), (1, [], 0, 0, 0)]
    for _ in range(40):
        n = rnd.randint(2, 40); fl = [(rnd.randrange(n), rnd.randrange(n), rnd.randint(1, 100)) for _ in range(rnd.randint(0, 150))]
        fl = [f for f in fl if f[0] != f[1]]
        T.append((n, fl, rnd.randrange(n), rnd.randrange(n), rnd.randint(0, 6)))
    return T
add("c6", "cheapest_within_k", """
def cheapest_within_k(n: int, flights: list[tuple[int, int, int]], src: int, dst: int, k: int) -> int
도시 0..n−1, 방향 있는 항공편 (from, to, price>0). src 에서 dst 까지 중간 경유 도시가 최대 k 개(=항공편 최대 k+1 개)인
경로의 최저 가격. 불가능하면 −1. src == dst 면 0.
""", r_c6, t_c6)

# c7 — 수식 계산기
def r_c7(s):
    toks = re.findall(r"\d+|[-+*/()]", s); pos = [0]
    def peek(): return toks[pos[0]] if pos[0] < len(toks) else None
    def take(): t = toks[pos[0]]; pos[0] += 1; return t
    def expr():
        v = term()
        while peek() in ("+", "-"):
            op = take(); r = term(); v = v + r if op == "+" else v - r
        return v
    def term():
        v = unary()
        while peek() in ("*", "/"):
            op = take(); r = unary()
            if op == "*": v *= r
            else:
                q = abs(v) // abs(r); v = q if (v >= 0) == (r > 0) else -q
        return v
    def unary():
        if peek() == "-": take(); return -unary()
        if peek() == "+": take(); return unary()
        return atom()
    def atom():
        t = take()
        if t == "(": v = expr(); take(); return v
        return int(t)
    return expr()
def t_c7():
    T = [(x,) for x in ["1+2*3", "(1+2)*3", "7/2", "-7/2", "7/-2", "-(3-10)/2", "2*-3", "--5", "1-2-3", "100/7/2", "((2))", " 3 + 4 * ( 2 - 1 ) ", "-(-(-1))", "8/3*3", "0-0", "2*(3+4)*(5-1)/3"]]
    rnd = random.Random(7)
    def gen(d):
        if d == 0 or rnd.random() < 0.3: return str(rnd.randint(1, 50))
        op = rnd.choice("+-*/"); a = gen(d - 1); b = gen(d - 1)
        e = f"({a}{op}{b})" if rnd.random() < 0.5 else f"{a}{op}{b}"
        return ("-" + e) if rnd.random() < 0.15 else e
    while len(T) < 76:
        e = gen(4)
        try: r_c7(e)
        except ZeroDivisionError: continue
        T.append((e,))
    return T
add("c7", "evaluate", """
def evaluate(s: str) -> int
정수 사칙연산 문자열을 계산한다. 토큰 = 음이 아닌 정수 · + − * / · 괄호 · 공백. 단항 +/−(여러 번 겹칠 수 있음, 예 "--5", "2*-3") 허용.
*, / 는 +, − 보다 먼저, 같은 우선순위는 왼쪽부터. 나눗셈은 0 쪽으로 버림(−7/2 = −3). 0 으로 나누는 입력은 주어지지 않는다.
eval() 같은 파이썬 식 평가 기능은 쓰지 않는다.
""", r_c7, t_c7)

# c8 — 사전순 최소 위상 정렬
def r_c8(n, edges):
    g = defaultdict(list); indeg = [0] * n
    for u, v in edges: g[u].append(v); indeg[v] += 1
    h = [i for i in range(n) if indeg[i] == 0]; heapq.heapify(h); out = []
    while h:
        u = heapq.heappop(h); out.append(u)
        for v in g[u]:
            indeg[v] -= 1
            if indeg[v] == 0: heapq.heappush(h, v)
    return out if len(out) == n else None
def t_c8():
    rnd = random.Random(8); T = [(3, [(0, 1), (1, 2)]), (3, [(2, 0), (2, 1)]), (2, [(0, 1), (1, 0)]), (0, []), (4, [(0, 1), (0, 1)])]
    for _ in range(30):
        n = rnd.randint(1, 60); perm = list(range(n)); rnd.shuffle(perm)
        ed = []
        for _ in range(rnd.randint(0, 120)):
            a, b = sorted(rnd.sample(range(n), 2)) if n > 1 else (0, 0)
            if a != b: ed.append((perm[a], perm[b]))
        if rnd.random() < 0.2 and n > 2: ed.append((perm[-1], perm[0]))
        T.append((n, ed))
    return T
add("c8", "lex_topo", """
def lex_topo(n: int, edges: list[tuple[int, int]]) -> list[int] | None
노드 0..n−1, 방향 간선 (u, v) = «u 가 v 보다 앞». 가능한 위상 순서 가운데 사전순으로 가장 작은 것을 반환한다.
순환이 있어 불가능하면 None. 중복 간선이 있을 수 있다.
""", r_c8, t_c8)

# c9 — 슬라이딩 창 요청 제한
def r_c9(ts, limit, window):
    acc = []; out = []
    for t in ts:
        i = bisect.bisect_right(acc, t - window)
        if len(acc) - i < limit: acc.append(t); out.append(True)
        else: out.append(False)
    return out
def t_c9():
    rnd = random.Random(9); T = [([1, 2, 3, 4], 2, 3), ([0, 0, 0], 2, 1), ([], 1, 1), ([1, 5, 9], 1, 4), ([1, 5, 9], 1, 5)]
    for _ in range(30):
        n = rnd.randint(0, 400); t = 0; ts = []
        for _ in range(n): t += rnd.choice([0, 0, 1, 1, 2, 5]); ts.append(t)
        T.append((ts, rnd.randint(1, 6), rnd.randint(1, 12)))
    return T
add("c9", "rate_limit", """
def rate_limit(timestamps: list[int], limit: int, window: int) -> list[bool]
요청 시각(오름차순 정수, 같은 값 가능)마다 허용 여부를 반환한다. 시각 t 의 요청은, 이미 «허용된» 요청 가운데 시각이
(t − window, t] 구간에 드는 것이 limit 개 미만일 때만 허용한다. 거절된 요청은 세지 않는다.
""", r_c9, t_c9)

# c10 — 단어 분할 방법 수
def r_c10(s, words):
    M = 10**9 + 7; ws = set(words); L = max((len(w) for w in ws), default=0); dp = [0] * (len(s) + 1); dp[0] = 1
    for i in range(1, len(s) + 1):
        for l in range(1, min(L, i) + 1):
            if s[i - l:i] in ws: dp[i] = (dp[i] + dp[i - l]) % M
    return dp[len(s)]
def t_c10():
    rnd = random.Random(10); T = [("catsanddog", ["cat", "cats", "and", "sand", "dog"]), ("", ["a"]), ("abc", []), ("aaaa", ["a", "aa"])]
    T.append(("a" * 3000, ["a", "aa", "aaa", "aaaa"]))
    for _ in range(20):
        al = "ab"; s = "".join(rnd.choice(al) for _ in range(rnd.randint(0, 200)))
        ws = list({"".join(rnd.choice(al) for _ in range(rnd.randint(1, 4))) for _ in range(rnd.randint(1, 8))})
        T.append((s, ws))
    return T
add("c10", "count_splits", """
def count_splits(s: str, words: list[str]) -> int
s 를 words 의 단어들(같은 단어 반복 사용 가능)을 이어 붙여 정확히 만드는 방법의 수를 10^9+7 로 나눈 나머지로 반환한다.
빈 문자열은 1가지. len(s) 최대 3000.
""", r_c10, t_c10)

# c11 — 양쪽 정렬
def r_c11(words, width):
    lines = []; cur = []; ln = 0
    for w in words:
        if cur and ln + len(cur) + len(w) > width:
            lines.append(cur); cur = []; ln = 0
        cur.append(w); ln += len(w)
    if cur: lines.append(cur)
    out = []
    for i, ln_ in enumerate(lines):
        if i == len(lines) - 1 or len(ln_) == 1:
            s = " ".join(ln_); out.append(s + " " * (width - len(s)))
        else:
            sp = width - sum(map(len, ln_)); g = len(ln_) - 1; q, r = divmod(sp, g); s = ""
            for j, w in enumerate(ln_[:-1]): s += w + " " * (q + (1 if j < r else 0))
            out.append(s + ln_[-1])
    return out
def t_c11():
    rnd = random.Random(11); T = [(["This", "is", "an", "example", "of", "text", "justification."], 16), (["a"], 1), (["What", "must", "be", "acknowledgment", "shall", "be"], 16), ([], 5)]
    for _ in range(25):
        W = rnd.randint(10, 40); ws = ["x" * rnd.randint(1, W) for _ in range(rnd.randint(1, 40))]
        T.append((ws, W))
    return T
add("c11", "justify", """
def justify(words: list[str], width: int) -> list[str]
단어들을 순서대로 줄에 탐욕적으로 담고(단어 사이 최소 공백 1) 각 줄을 정확히 width 글자로 맞춘다. 마지막 줄과 단어가 하나뿐인
줄은 왼쪽 정렬(단어 사이 공백 1, 오른쪽을 공백으로 채움). 나머지 줄은 공백을 단어 사이에 고르게 나누고, 나누어떨어지지 않으면
왼쪽 틈에 하나씩 더 준다. 모든 단어 길이 <= width. 단어가 없으면 빈 리스트.
""", r_c11, t_c11)

# c12 — 슬라이딩 창 중앙값
def r_c12(a, k):
    w = sorted(a[:k]); out = []
    for i in range(k, len(a) + 1):
        m = (w[k // 2] if k % 2 else (w[k // 2 - 1] + w[k // 2]) / 2)
        out.append(float(m))
        if i < len(a):
            w.pop(bisect.bisect_left(w, a[i - k])); bisect.insort(w, a[i])
    return out
def t_c12():
    rnd = random.Random(12); T = [([1, 3, -1, -3, 5, 3, 6, 7], 3), ([1, 2], 2), ([5], 1), ([2, 2, 2, 2], 2)]
    for _ in range(20):
        n = rnd.randint(1, 300); T.append(([rnd.randint(-20, 20) for _ in range(n)], rnd.randint(1, n)))
    T.append(([rnd.randint(-10**6, 10**6) for _ in range(100000)], 1000))
    return T
add("c12", "window_medians", """
def window_medians(a: list[int], k: int) -> list[float]
길이 k 인 모든 연속 창(왼쪽부터)의 중앙값을 float 리스트로 반환한다(k 짝수면 가운데 두 값의 평균). 1 <= k <= len(a) <= 100,000.
""", r_c12, t_c12)
