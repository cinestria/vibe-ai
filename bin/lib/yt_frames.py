"""yt_frames — 유튜브 영상의 화면을 그림으로 뽑는다. 부르는 곳 = bin/yt-frames.

  bin/yt-frames <주소>              한눈에 보기 — 화면이 크게 바뀌는 순간(+ 긴 구간은 일정 간격)을 작은 칸으로 모은 그림 1~2장 + 칸별 시각 표
  bin/yt-frames <주소> 3:12 5:40 …  크게 보기 — 고른 시각의 화면을 원래 크기(긴 변 ≤1920)로 한 장씩(최대 FRAME_MAX)

[WHY 2026-12-17] 사용자 «자막만이 아니라 중간중간 스크린샷을 찍어서 표나 그림 같은 내용을 분석하게» — 모델(Basalt Qwen4 · 비전)은 그림을
  Read 로 본다. 이 명령은 실행 데몬이 샌드박스 밖에서 돌리고(host_commands · ```host-cmd), 그림은 데몬이 준 빈 폴더 HOST_CMD_OUT 에 쓴다 →
  데몬이 검사해 실행 워크트리 .cache/host-cmd/ 로 옮긴다(app/src/lib/server/local-agent-host-cmd.ts). 그림 한 장이 글자 수천 토큰이라
  «한눈에 보기 → 대본과 맞춰 고른 시각만 크게» 두 단계로 쓴다.
  - 큰 영상을 통째로 받지 않는다: 한눈에 보기 = 360p 소리 없는 영상만 yt-dlp 로 받아(실측 15분 = 5MB) 키프레임만 디코드(1초) — ffmpeg 가
    원격 스트림을 직접 읽으면 403 이 나곤 했다 · 크게 보기 = yt-dlp -J 로 긴 변 ≤1920 스트림 주소만 얻고 ffmpeg 가 그 시각으로 건너뛰어 한 장(실측 3~5초).
    1080p 를 키프레임으로 훑는 길은 5분을 넘겨 버렸다(스트림을 거의 다 받는다).
  - 이 ffmpeg 에는 drawtext 가 없어 칸에 시각을 못 박는다 → 칸 순서(왼쪽→오른쪽, 위→아래)대로 시각 표를 글자로 찍는다.
"""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from yt_transcript import mmss, video_id, ytdlp  # noqa: E402

FRAME_MAX = 8  # 크게 보기 한 번에
SHEET_COLS, SHEET_ROWS = 4, 4
SHEETS_MAX = 2  # 한눈에 보기 = 칸 최대 32
SCENE = 0.3  # 장면 바뀜 점수 문턱(ffmpeg select scene)
SCAN_TIMEOUT_S = 240
TIME_RE = re.compile(r'^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$|^(\d{1,5})$')
OVERVIEW_FMT = 'bv*[height<=360][vcodec^=avc1]/bv*[height<=360]/b[height<=360]/wv*/w'
# 크게 보기 화질 = 긴 변 ≤1920(가로 영상 1080p · 세로 쇼츠 1080×1920). 예전 height<=1080 은 세로 쇼츠를 480×854 로 떨어뜨렸다(실측).
DETAIL_FMT = 'bv*[height<=1920][width<=1920][vcodec^=avc1]/bv*[height<=1920][width<=1920]/b[height<=1920][width<=1920]/bv*/b'


def parse_time(s: str) -> int | None:
    """'3:12' · '1:02:03' · '192' → 초. 모양이 아니면 None."""
    m = TIME_RE.match(s)
    if not m:
        return None
    if m.group(4) is not None:
        return int(m.group(4))
    h, mi, se = int(m.group(1) or 0), int(m.group(2)), int(m.group(3))
    return None if se >= 60 or (m.group(1) and mi >= 60) else h * 3600 + mi * 60 + se


def gaps(duration: float) -> tuple[float, float]:
    """(최소 간격, 최대 간격) 초 — 장면 바뀜이 몰리면 최소 간격으로 솎고, 바뀜이 없는 긴 구간은 최대 간격마다 한 칸을 넣는다."""
    d = max(duration, 1)
    return max(2.0, d / 200), max(15.0, d / 16)


def select_expr(duration: float) -> str:
    lo, hi = gaps(duration)
    return f"select='eq(n\\,0)+gte(t-prev_selected_t\\,{lo:.1f})*(gt(scene\\,{SCENE})+gte(t-prev_selected_t\\,{hi:.1f}))'"


def thin(items: list, k: int) -> list:
    """고르게 k 개(처음 · 끝 포함)."""
    if len(items) <= k:
        return list(items)
    return [items[round(i * (len(items) - 1) / (k - 1))] for i in range(k)] if k > 1 else items[:1]


def sheet_table(times: list[float], cols: int = SHEET_COLS, rows: int = SHEET_ROWS) -> list[str]:
    """칸 순서대로 시각 표 — 모음 그림마다 «n행: 시각 · 시각 …»."""
    out: list[str] = []
    per = cols * rows
    for si in range(math.ceil(len(times) / per)):
        part = times[si * per:(si + 1) * per]
        out.append(f'- sheet-{si + 1}.jpg ({cols}열 · 왼쪽→오른쪽, 위→아래)')
        for r in range(math.ceil(len(part) / cols)):
            row = part[r * cols:(r + 1) * cols]
            out.append(f'  {r + 1}행: ' + ' · '.join(mmss(int(t * 1000)) for t in row))
    return out


def stream(exe: str, vid: str, fmt: str) -> dict:
    p = subprocess.run([exe, '-J', '--no-playlist', '--no-warnings', '-f', fmt, '--', vid], capture_output=True, text=True, timeout=180)
    if p.returncode != 0:
        raise RuntimeError(f'yt-dlp 가 스트림 주소를 못 받았다(종료 {p.returncode}): {p.stderr.strip()[-1500:]}')
    info = json.loads(p.stdout)
    if not info.get('url'):
        raise RuntimeError('고른 화질에 단일 스트림 주소가 없다(합쳐야 하는 형식만 있다)')
    return info


def ff_input(info: dict) -> list[str]:
    """원격 스트림 입력 — yt-dlp 가 준 머리글을 모두 싣는다(User-Agent 만으로는 403 이 날 때가 있다)."""
    h = info.get('http_headers') or {}
    hdr = ''.join(f'{k}: {v}\r\n' for k, v in h.items() if k.lower() != 'user-agent' and '\n' not in f'{k}{v}')
    ua = h.get('User-Agent')
    return [*(['-user_agent', ua] if ua else []), *(['-headers', hdr] if hdr else []), '-i', info['url']]


def download_small(exe: str, vid: str, work: str) -> str:
    """한눈에 보기용 360p 영상만 받는다(소리 없음 · 실측 15분 = 5MB) — ffmpeg 가 원격 스트림을 직접 읽으면 403 이 나곤 해서 yt-dlp 가 받게 한다."""
    p = subprocess.run(
        [exe, '--no-playlist', '--no-warnings', '--no-part', '--max-filesize', '400M', '-f', OVERVIEW_FMT,
         '-o', os.path.join(work, 'v.%(ext)s'), '--', vid],
        capture_output=True, text=True, timeout=SCAN_TIMEOUT_S,
    )
    got = [f for f in os.listdir(work) if f.startswith('v.')]
    if p.returncode != 0 or not got:
        raise RuntimeError(f'yt-dlp 가 360p 영상을 못 받았다(종료 {p.returncode}): {p.stderr.strip()[-1500:]}')
    return os.path.join(work, got[0])


def ffmpeg() -> str | None:
    return shutil.which('ffmpeg') or next((p for p in ('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg') if os.access(p, os.X_OK)), None)


def overview(exe: str, ff: str, vid: str, info: dict, out: str) -> list[str]:
    dur = float(info.get('duration') or 0)
    work = tempfile.mkdtemp(prefix='yt-frames-scan-')
    try:
        src = download_small(exe, vid, work)
        cmd = [ff, '-hide_banner', '-nostdin', '-skip_frame', 'nokey', '-i', src, '-an',
               '-vf', f'{select_expr(dur)},showinfo,scale=320:-2', '-fps_mode', 'vfr', '-q:v', '4', os.path.join(work, 'k-%04d.jpg')]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=SCAN_TIMEOUT_S)
        if p.returncode != 0:
            raise RuntimeError(f'ffmpeg 훑기 실패(종료 {p.returncode}): {p.stderr.strip()[-1500:]}')
        times = [float(x) for x in re.findall(r'pts_time:([0-9.]+)', p.stderr)]
        files = sorted(f for f in os.listdir(work) if f.startswith('k-'))
        pairs = list(zip(times, files))  # showinfo 한 줄 = 내보낸 한 장
        pairs = thin(pairs, SHEET_COLS * SHEET_ROWS * SHEETS_MAX)
        if not pairs:
            raise RuntimeError('뽑힌 화면이 없다')
        portrait = (info.get('height') or 0) > (info.get('width') or 1)
        cw, ch = (180, 320) if portrait else (320, 180)
        per = SHEET_COLS * SHEET_ROWS
        for si in range(math.ceil(len(pairs) / per)):
            part = pairs[si * per:(si + 1) * per]
            lst = os.path.join(work, f'list-{si}.txt')
            with open(lst, 'w') as fh:
                fh.writelines(f"file '{os.path.join(work, f)}'\n" for _, f in part)
            rows = math.ceil(len(part) / SHEET_COLS)
            subprocess.run(
                [ff, '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'concat', '-safe', '0', '-i', lst,
                 '-vf', f'scale={cw}:{ch}:force_original_aspect_ratio=decrease,pad={cw}:{ch}:(ow-iw)/2:(oh-ih)/2,'
                        f'tile={SHEET_COLS}x{rows}:padding=4:margin=4',
                 '-frames:v', '1', '-q:v', '3', os.path.join(out, f'sheet-{si + 1}.jpg')],
                check=True, capture_output=True, timeout=120,
            )
        return sheet_table([t for t, _ in pairs])
    finally:
        shutil.rmtree(work, ignore_errors=True)


def detail(ff: str, info: dict, out: str, secs: list[int]) -> list[str]:
    lines: list[str] = []
    for s in secs:
        name = f'frame-{mmss(s * 1000).replace(":", "-")}.jpg'
        p = subprocess.run(
            [ff, '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', str(s), *ff_input(info), '-an',
             '-frames:v', '1', '-q:v', '2', os.path.join(out, name)],
            capture_output=True, text=True, timeout=120,
        )
        lines.append(f'- {name} ← {mmss(s * 1000)}' if p.returncode == 0 and os.path.exists(os.path.join(out, name))
                     else f'- {mmss(s * 1000)}: 못 뽑았다({p.stderr.strip()[-300:]})')
    return lines


def main(argv: list[str]) -> int:
    if not argv:
        print('쓰는 법: bin/yt-frames <유튜브 주소 또는 영상 ID> [시각 …]  (시각 = 3:12 · 1:02:03 · 192)', file=sys.stderr)
        return 2
    vid = video_id(argv[0])
    if not vid:
        print(f'유튜브 주소가 아니다: {argv[0]}', file=sys.stderr)
        return 2
    secs = [parse_time(a) for a in argv[1:]]
    if any(s is None for s in secs):
        print(f'시각 모양이 아니다: {" ".join(a for a, s in zip(argv[1:], secs) if s is None)}', file=sys.stderr)
        return 2
    if len(secs) > FRAME_MAX:
        print(f'시각은 한 번에 {FRAME_MAX}개까지다', file=sys.stderr)
        return 2
    exe, ff = ytdlp(), ffmpeg()
    if not exe or not ff:
        print('yt-dlp · ffmpeg 가 있어야 한다 — `uv tool install yt-dlp` · `brew install ffmpeg`', file=sys.stderr)
        return 1
    out = os.environ.get('HOST_CMD_OUT') or tempfile.mkdtemp(prefix='yt-frames-')
    try:
        info = stream(exe, vid, DETAIL_FMT if secs else OVERVIEW_FMT)
        dur = float(info.get('duration') or 0)
        print(f'# 유튜브 화면 — {info.get("title") or "?"}')
        print(f'- 주소: https://www.youtube.com/watch?v={vid} · 길이: {mmss(int(dur * 1000)) if dur else "?"} · 화질: {info.get("height", "?")}p')
        if secs:
            late = [s for s in secs if dur and s >= dur]
            if late:
                print(f'(영상 길이 밖 시각은 건너뛴다: {" · ".join(mmss(s * 1000) for s in late)})')
            lines = detail(ff, info, out, [s for s in secs if s not in late])
            print('\n## 크게 본 화면 — 원래 크기 한 장씩')
        else:
            lines = overview(exe, ff, vid, info, out)
            lo, hi = gaps(dur)
            print(f'\n## 한눈에 보기 — 화면이 크게 바뀌는 순간 + 바뀜이 없는 구간은 {hi:.0f}초마다(칸 사이 최소 {lo:.0f}초)')
            print('칸은 작다(320px) — 표 · 글씨를 읽으려면 시각을 골라 `yt-frames <주소> <시각> …` 로 크게 본다.')
    except (RuntimeError, subprocess.SubprocessError) as e:
        print(f'실패: {e}', file=sys.stderr)
        return 1
    print('\n'.join(lines))
    if not os.environ.get('HOST_CMD_OUT'):
        print(f'\n(그림 폴더: {out})')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
