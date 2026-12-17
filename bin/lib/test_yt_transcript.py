"""yt_transcript 시험 — 네트워크 없이(병합 전 검사 샌드박스에서도 돈다). python3 -m unittest bin/lib/test_yt_transcript.py"""

import io
import os
import sys
import unittest
from contextlib import redirect_stderr

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import yt_transcript as yt  # noqa: E402

ID = 'q5xSvnvrmcY'


class VideoId(unittest.TestCase):
    def test_주소_모양마다_ID(self):
        for a in [
            ID,
            f'https://www.youtube.com/watch?v={ID}',
            f'https://www.youtube.com/watch?feature=share&v={ID}&t=30s#x',
            f'https://m.youtube.com/watch?v={ID}',
            f'youtube.com/watch?v={ID}',
            f'https://youtu.be/{ID}?si=abc',
            f'https://www.youtube.com/shorts/{ID}',
            f'https://www.youtube.com/live/{ID}?feature=share',
            f'https://www.youtube.com/embed/{ID}',
        ]:
            self.assertEqual(yt.video_id(a), ID, a)

    def test_유튜브가_아니거나_ID_가_깨지면_None(self):
        for a in [
            f'https://evil.example/watch?v={ID}',
            f'https://youtube.com.evil.example/watch?v={ID}',
            'https://www.youtube.com/watch?v=short',
            'https://www.youtube.com/@channel',
            f'--exec={ID}',
            '',
        ]:
            self.assertIsNone(yt.video_id(a), a)


def tracks(*langs):
    return {k: [{'ext': 'vtt', 'url': f'v/{k}'}, {'ext': 'json3', 'url': f'j/{k}'}] for k in langs}


class PickTrack(unittest.TestCase):
    def test_사람이_단_자막이_먼저(self):
        info = {'language': 'en', 'subtitles': tracks('ko', 'en'), 'automatic_captions': tracks('en-orig')}
        self.assertEqual(yt.pick_track(info), ('en', False, 'j/en'))

    def test_자동_자막은_원어가_번역보다_먼저(self):
        info = {'language': 'en', 'automatic_captions': tracks('ko', 'en', 'en-orig')}
        self.assertEqual(yt.pick_track(info), ('en-orig', True, 'j/en-orig'))

    def test_언어를_모르면_ko_en_다음_아무_원어(self):
        self.assertEqual(yt.pick_track({'automatic_captions': tracks('ja', 'ko')})[0], 'ko')
        self.assertEqual(yt.pick_track({'automatic_captions': tracks('ja', 'fr-orig')})[0], 'fr-orig')

    def test_채팅_기록_json3_없음_자막_없음(self):
        self.assertIsNone(yt.pick_track({'subtitles': tracks('live_chat')}))
        self.assertIsNone(yt.pick_track({'subtitles': {'ko': [{'ext': 'vtt', 'url': 'v'}]}}))
        self.assertIsNone(yt.pick_track({}))


class Transcript(unittest.TestCase):
    def test_세그먼트를_잇고_줄바꿈_사건은_건너뛰고_30초씩_묶는다(self):
        j3 = {'events': [
            {'tStartMs': 0, 'dDurationMs': 99999},  # 창 정의 — segs 없음
            {'tStartMs': 140, 'segs': [{'utf8': '요즘'}, {'utf8': ' 실리콘밸리'}]},
            {'tStartMs': 2049, 'aAppend': 1, 'segs': [{'utf8': '\n'}]},
            {'tStartMs': 2059, 'segs': [{'utf8': '꽂힌'}, {'utf8': ' 이유'}]},
            {'tStartMs': 31000, 'segs': [{'utf8': '[음악]'}]},
            {'tStartMs': 3_700_000, 'segs': [{'utf8': '끝'}]},
        ]}
        self.assertEqual(yt.transcript_lines(j3), ['[0:00] 요즘 실리콘밸리 꽂힌 이유', '[0:31] [음악]', '[1:01:40] 끝'])

    def test_겹친_줄은_한_번만(self):
        j3 = {'events': [{'tStartMs': 0, 'segs': [{'utf8': 'a'}]}, {'tStartMs': 1, 'segs': [{'utf8': 'a'}]}]}
        self.assertEqual(yt.transcript_lines(j3), ['[0:00] a'])

    def test_빈_자막(self):
        self.assertEqual(yt.transcript_lines({}), [])


class Header(unittest.TestCase):
    def test_머리와_긴_설명_줄임(self):
        info = {'title': 'T', 'channel': 'C', 'uploader_id': '@c', 'upload_date': '20261214', 'duration': 27,
                'view_count': 5, 'description': 'x' * (yt.DESC_MAX + 10), 'chapters': [{'start_time': 65, 'title': '둘'}]}
        s = '\n'.join(yt.header(info, ID))
        self.assertIn(f'watch?v={ID}', s)
        self.assertIn('C (@c) · 올린 날: 2026-12-14 · 길이: 0:27', s)
        self.assertIn('설명 10자 줄임', s)
        self.assertIn('- [1:05] 둘', s)


class Main(unittest.TestCase):
    def test_인자가_틀리면_네트워크_없이_2(self):
        for argv in [[], ['a', 'b'], ['https://evil.example/x']]:
            with redirect_stderr(io.StringIO()):
                self.assertEqual(yt.main(argv), 2)


if __name__ == '__main__':
    unittest.main()
