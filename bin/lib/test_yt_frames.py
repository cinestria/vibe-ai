"""yt_frames 시험 — 네트워크 · ffmpeg 없이(병합 전 검사 샌드박스에서도 돈다). python3 -m unittest bin/lib/test_yt_frames.py"""

import io
import os
import sys
import unittest
from contextlib import redirect_stderr

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import yt_frames as yf  # noqa: E402


class ParseTime(unittest.TestCase):
    def test_모양(self):
        self.assertEqual(yf.parse_time('3:12'), 192)
        self.assertEqual(yf.parse_time('0:05'), 5)
        self.assertEqual(yf.parse_time('1:02:03'), 3723)
        self.assertEqual(yf.parse_time('192'), 192)
        self.assertEqual(yf.parse_time('99:00'), 5940)

    def test_틀린_모양(self):
        for s in ['3:60', '1:60:00', '3:1', 'a', '-5', '1:2:3:4', '3m12s', '']:
            self.assertIsNone(yf.parse_time(s), s)


class Gaps(unittest.TestCase):
    def test_짧은_영상은_하한(self):
        self.assertEqual(yf.gaps(27), (2.0, 15.0))
        self.assertEqual(yf.gaps(0), (2.0, 15.0))

    def test_긴_영상은_길이에_비례(self):
        lo, hi = yf.gaps(3600)
        self.assertEqual((lo, hi), (18.0, 225.0))

    def test_select_식에_두_간격(self):
        e = yf.select_expr(922)
        self.assertIn('gt(scene\\,0.3)', e)
        self.assertIn('gte(t-prev_selected_t\\,57.6)', e)
        self.assertIn('eq(n\\,0)', e)


class Thin(unittest.TestCase):
    def test_고르게_처음과_끝(self):
        self.assertEqual(yf.thin(list(range(10)), 4), [0, 3, 6, 9])
        self.assertEqual(yf.thin([1, 2], 5), [1, 2])
        self.assertEqual(yf.thin([1, 2, 3], 1), [1])


class SheetTable(unittest.TestCase):
    def test_칸_순서대로_행과_그림_이름(self):
        t = yf.sheet_table([1.5, 18.9, 31.9, 95.0, 102.4, 3723.0], cols=4, rows=1)
        self.assertEqual(t, [
            '- sheet-1.jpg (4열 · 왼쪽→오른쪽, 위→아래)',
            '  1행: 0:01 · 0:18 · 0:31 · 1:35',
            '- sheet-2.jpg (4열 · 왼쪽→오른쪽, 위→아래)',
            '  1행: 1:42 · 1:02:03',
        ])


class FfInput(unittest.TestCase):
    def test_머리글을_모두_싣고_줄바꿈_섞인_값은_뺀다(self):
        a = yf.ff_input({'url': 'https://x/v', 'http_headers': {'User-Agent': 'UA', 'Accept': '*/*', 'X-Bad': 'a\r\nb'}})
        self.assertEqual(a, ['-user_agent', 'UA', '-headers', 'Accept: */*\r\n', '-i', 'https://x/v'])
        self.assertEqual(yf.ff_input({'url': 'u'}), ['-i', 'u'])


class Main(unittest.TestCase):
    def test_인자가_틀리면_네트워크_없이_2(self):
        for argv in [[], ['https://evil.example/x'], ['q5xSvnvrmcY', '3:99'], ['q5xSvnvrmcY'] + ['1:00'] * (yf.FRAME_MAX + 1)]:
            with redirect_stderr(io.StringIO()):
                self.assertEqual(yf.main(argv), 2, argv)


if __name__ == '__main__':
    unittest.main()
