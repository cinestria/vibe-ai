"""yt_transcript — 유튜브 주소 하나의 제목 · 설명 · 챕터 · 자막(대본)을 글자로 찍는다. 부르는 곳 = bin/yt-transcript.

[WHY 2026-12-17] 사용자 «유튜브를 링크하면 로컬 에이전트가 분석하게 하고 싶다» — 모델 샌드박스는 네트워크가 막혀 있고(crates.io · npm 만),
  «인터넷»(WebFetch)으로는 페이지의 제목 · 설명만 얻어 «영상에서 한 말»은 못 본다. 그래서 흔한 요약기들처럼 자막을 받아 글자로 넘긴다 —
  실행 데몬이 샌드박스 밖에서 이 명령을 돌리고(host_commands · 모델이 ```host-cmd 로 요청) 모델은 출력만 판독한다(SAFETY «샌드박스 밖 명령»).
  자막 고르기: 사람이 단 자막(영상 언어 → ko → en → 아무거나) → 자동 자막(원어 `<언어>-orig` → 영상 언어 → ko → en). 자동 번역 자막보다 원어를 먼저.
  자막이 없으면 받아쓰기(Whisper)는 하지 않고 «자막 없음»만 알린다(종료 3) — 몇 분씩 걸려 턴을 붙잡는다.
  나머지는 표준 라이브러리만 — yt-dlp 하나만 밖의 도구(`uv tool install yt-dlp` → ~/.local/bin · 데몬 PATH 에 없어 직접 찾는다).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

ID_RE = re.compile(r'^[A-Za-z0-9_-]{11}$')
HOSTS = ('youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be')
DESC_MAX = 4000  # 설명은 링크 · 해시태그 목록이 길다 — 앞만
CHUNK_S = 30  # 대본 한 줄에 묶는 길이(초) — 줄마다 시각을 달면 토큰이 시각에 샌다


def video_id(arg: str) -> str | None:
    """주소(watch?v= · youtu.be/ · shorts/ · live/ · embed/) 또는 ID 11자 → ID. 유튜브 주소가 아니면 None."""
    a = arg.strip()
    if ID_RE.match(a):
        return a
    m = re.match(r'^(?:https?://)?([^/?#]+)(/[^?#]*)?(\?[^#]*)?', a)
    if not m or m.group(1).lower() not in HOSTS:
        return None
    host, p, q = m.group(1).lower(), m.group(2) or '', m.group(3) or ''
    if host.endswith('youtu.be'):
        cand = p.strip('/').split('/')[0]
    elif p.rstrip('/') == '/watch':
        v = re.search(r'[?&]v=([^&]+)', q)
        cand = v.group(1) if v else ''
    else:
        s = re.match(r'^/(?:shorts|live|embed|v)/([^/]+)', p)
        cand = s.group(1) if s else ''
    return cand if ID_RE.match(cand) else None


def pick_track(info: dict) -> tuple[str, bool, str] | None:
    """(언어, 자동 생성인가, json3 주소) — 없으면 None."""
    lang = (info.get('language') or '').split('-')[0]
    manual = info.get('subtitles') or {}
    auto = info.get('automatic_captions') or {}

    def url(tracks: dict, k: str) -> str | None:
        return next((f.get('url') for f in tracks.get(k) or [] if f.get('ext') == 'json3' and f.get('url')), None)

    for k in [x for x in (lang, 'ko', 'en') if x] + sorted(manual):
        if k != 'live_chat' and (u := url(manual, k)):
            return k, False, u
    for k in [x for x in (f'{lang}-orig' if lang else '', lang, 'ko', 'en') if x] + sorted(k for k in auto if k.endswith('-orig')):
        if u := url(auto, k):
            return k, True, u
    return None


def mmss(ms: int) -> str:
    s = max(0, ms) // 1000
    return f'{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}' if s >= 3600 else f'{s // 60}:{s % 60:02d}'


def transcript_lines(j3: dict, chunk_s: int = CHUNK_S) -> list[str]:
    """json3 자막 → «[m:ss] 글자…» 줄들. 사건의 segs 를 잇고, 줄바꿈만 있는 사건(자동 자막의 aAppend)은 건너뛰고, chunk_s 초씩 한 줄로 묶는다."""
    out: list[str] = []
    cur: list[str] = []
    start = None
    for e in j3.get('events') or []:
        segs = e.get('segs')
        if not segs:
            continue
        text = re.sub(r'\s+', ' ', ''.join(s.get('utf8', '') for s in segs)).strip()
        if not text:
            continue
        t = int(e.get('tStartMs') or 0)
        if start is not None and t - start >= chunk_s * 1000:
            out.append(f'[{mmss(start)}] {" ".join(cur)}')
            cur, start = [], None
        if start is None:
            start = t
        if not cur or cur[-1] != text:  # 사람이 단 자막에 같은 줄이 겹쳐 오는 경우
            cur.append(text)
    if cur:
        out.append(f'[{mmss(start or 0)}] {" ".join(cur)}')
    return out


def header(info: dict, vid: str) -> list[str]:
    d = info.get('upload_date') or ''
    when = f'{d[:4]}-{d[4:6]}-{d[6:]}' if len(d) == 8 else '?'
    who = info.get('channel') or info.get('uploader') or '?'
    if info.get('uploader_id'):
        who += f' ({info["uploader_id"]})'
    dur = info.get('duration')
    lines = [
        f'# 유튜브 — {info.get("title") or "?"}',
        f'- 주소: https://www.youtube.com/watch?v={vid}',
        f'- 채널: {who} · 올린 날: {when} · 길이: {mmss(int(dur) * 1000) if dur else "?"} · 조회: {info.get("view_count", "?")}',
    ]
    desc = (info.get('description') or '').strip()
    if desc:
        cut = desc[:DESC_MAX] + (f'\n… (설명 {len(desc) - DESC_MAX}자 줄임)' if len(desc) > DESC_MAX else '')
        lines += ['', '## 설명', cut]
    ch = info.get('chapters') or []
    if ch:
        lines += ['', '## 챕터'] + [f'- [{mmss(int(c.get("start_time") or 0) * 1000)}] {c.get("title", "")}' for c in ch]
    return lines


def ytdlp() -> str | None:
    return shutil.which('yt-dlp') or next(
        (p for p in (os.path.expanduser('~/.local/bin/yt-dlp'), '/opt/homebrew/bin/yt-dlp') if os.access(p, os.X_OK)), None
    )


def fetch(url: str, headers: dict) -> bytes:
    for i in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 or i == 2:
                raise
            time.sleep(5 * (i + 1))  # 유튜브가 잦은 자막 요청을 429 로 끊는다
    raise RuntimeError('unreachable')


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print('쓰는 법: bin/yt-transcript <유튜브 주소 또는 영상 ID>', file=sys.stderr)
        return 2
    vid = video_id(argv[0])
    if not vid:
        print(f'유튜브 주소가 아니다: {argv[0]}', file=sys.stderr)
        return 2
    exe = ytdlp()
    if not exe:
        print('yt-dlp 가 없다 — `uv tool install yt-dlp` 로 설치한다', file=sys.stderr)
        return 1
    # 주소 대신 ID 만 넘긴다 — 모델이 준 글자가 yt-dlp 옵션 · 다른 사이트로 읽히지 않게(`--` 뒤 · 11자 검사를 지난 것).
    p = subprocess.run(
        [exe, '-J', '--skip-download', '--no-playlist', '--no-warnings', '--', vid],
        capture_output=True, text=True, timeout=180,
    )
    if p.returncode != 0:
        print(f'yt-dlp 가 영상 정보를 못 받았다(종료 {p.returncode}):\n{p.stderr.strip()[-2000:]}', file=sys.stderr)
        return 1
    info = json.loads(p.stdout)
    print('\n'.join(header(info, vid)))
    tr = pick_track(info)
    if not tr:
        print('\n## 대본\n(자막 없음 — 사람이 단 자막도 자동 자막도 없다. 위 제목 · 설명만으로 판단하고, 그렇다고 밝힌다)')
        return 3
    lang, is_auto, url = tr
    try:
        j3 = json.loads(fetch(url, info.get('http_headers') or {}))
    except (urllib.error.URLError, ValueError) as e:
        print(f'\n## 대본\n(자막 {lang} 을 받지 못했다: {e})')
        return 1
    lines = transcript_lines(j3)
    print(f'\n## 대본 — 자막 {lang}{" (자동 생성 · 오인식이 섞일 수 있다)" if is_auto else " (사람이 단 자막)"}')
    print('\n'.join(lines) if lines else '(자막이 비어 있다)')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
