#!/usr/bin/env python3
"""pty-bridge — 명령 하나를 의사 터미널(pty)에 띄우고 파이프로 잇는다(스튜디오 /agent 터미널 패널).

[WHY 2026-12-07] 사용자 「오른쪽에 터미널 창」 — 셸이 대화형으로 돌려면(프롬프트 · 줄 편집 · 색 · 화면 크기) pty 가 필요한데,
  node 의 pty 모듈(node-pty)은 네이티브 빌드라 dev 서버를 bun/node 판에 묶는다. 표준 라이브러리 pty 로 다리만 놓는다.
쓰기:  pty-bridge.py <rows> <cols> -- <명령> [인자...]
  fd 0 → pty 입력 · pty 출력 → fd 1 · fd 3 = 제어 줄("rows cols\\n" = 크기 바꾸기). 자식이 끝나면 그 종료 코드로 끝난다.
"""
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios


def set_size(fd: int, rows: int, cols: int) -> None:
    # TIOCSWINSZ 를 걸면 커널이 앞단 프로세스 그룹에 SIGWINCH 를 보낸다 — 셸·less 가 다시 그린다.
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def main() -> int:
    a = sys.argv[1:]
    if len(a) < 4 or a[2] != "--":
        print("쓰기: pty-bridge.py <rows> <cols> -- <명령> [인자...]", file=sys.stderr)
        return 2
    rows, cols, cmd = int(a[0]), int(a[1]), a[3:]
    # [WHY] 제어 fd 3 은 fork «전에» 본다 — 3 이 비어 있으면 pty.fork 의 마스터가 3 번을 받아, 마스터를 제어 줄로 읽어 버렸다
    #   (실측: 입력이 셸에 안 닿고 출력이 사라졌다). 자식에게는 넘기지 않는다.
    try:
        os.fstat(3)
        ctl = 3
        os.set_inheritable(3, False)
    except OSError:
        ctl = None
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(cmd[0], cmd)
    set_size(fd, rows, cols)
    srcs = [0, fd] + ([ctl] if ctl is not None else [])
    ctl_buf = b""
    while True:
        try:
            ready, _, _ = select.select(srcs, [], [])
        except InterruptedError:
            continue
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except OSError:  # EIO = 자식 쪽 pty 가 닫혔다(셸 종료)
                data = b""
            if not data:
                break
            os.write(1, data)
        if 0 in ready:
            data = os.read(0, 65536)
            if not data:  # 서버가 입력을 닫았다 = 세션 종료
                # [WHY] 마스터를 닫는 것만으로는 셸이 끝나지 않았다(실측: bash -i 가 프롬프트에 남아 waitpid 가 멈춤) — 세션 전체에 HUP.
                try:
                    os.killpg(pid, signal.SIGHUP)
                except OSError:
                    pass
                os.close(fd)
                break
            os.write(fd, data)
        if ctl is not None and ctl in ready:
            data = os.read(ctl, 4096)
            if not data:
                srcs.remove(ctl)
                ctl = None
                continue
            ctl_buf += data
            while b"\n" in ctl_buf:
                line, ctl_buf = ctl_buf.split(b"\n", 1)
                try:
                    r, c = (int(x) for x in line.split())
                    set_size(fd, max(r, 2), max(c, 10))
                except (ValueError, OSError):
                    pass
    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)


if __name__ == "__main__":
    sys.exit(main())
