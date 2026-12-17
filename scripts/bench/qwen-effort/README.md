# Qwen 생각 단계 · 모델 비교 측정

로컬 Qwen4(Basalt)의 생각 단계(`reasoning_effort` = none · low · medium · high · xhigh · max)를 지능(정답률)과 속도로 비교한다. 결과와 결정은 [TRIED](../../../docs/wiki/TRIED.md) «생각 단계 비교» 행.

| 파일 | 무엇 | 돌리는 법(Basalt 가 도는 GPU 호스트에서 — `localhost:8091`) |
| :--- | :--- | :--- |
| `qbench.py` | 쉬운 수학·코드 읽기 12문제 · 1회 | `python3 qbench.py none,low,medium,high 1` |
| `qbench_hard.py` | 경시 수준 수학 12문제 · 1회 | `python3 qbench_hard.py none,low,medium,high,xhigh,max 1` |
| `qbench3r.py` | 더 어려운 수학 18문제 · 반복 | `python3 qbench3r.py medium,high,xhigh,max 4 3`(동시 4 · 3회) |
| `qcode_set.py` | 코딩 12문제 + 참조 해답 + 숨긴 테스트 생성기 | `qcode_bench.py` 가 읽는다 |
| `qcode_bench.py` | 코딩 측정 · 채점 | `python3 qcode_bench.py build` → `python3 qcode_bench.py qwen medium,high,xhigh,max 4 3` · 다른 모델 답 채점 = `python3 qcode_bench.py grade <답.md>`(`## cN` 제목 + 파이썬 블록) |

- 수학 채점 = 마지막 줄 `ANSWER: <답>` 완전 일치. 답은 파이썬으로 미리 계산해 두었다 — 모델이 쓴 코드는 실행하지 않는다.
- 코딩 채점 = 하위 프로세스에서 숨긴 테스트(문제당 7~76개 · 경계값 · 큰 입력)를 모두 통과해야 정답 · 시간 상한 90초. `qcode_tests.json`(약 10MB)은 `build` 가 만들고 커밋하지 않는다.
- 결과 줄은 표준 출력 JSON 한 줄씩(단계 · 문제 · 정답 여부 · 생각 토큰 · 응답 시간). 속도를 재려면 동시 1 로, 정답률만 보려면 동시 4 로 돌린다.
- ⚠ 같은 호스트에서 다른 무거운 일이 돌면 tok/s 가 내려간다 — 그 조건을 결과와 함께 적는다.
