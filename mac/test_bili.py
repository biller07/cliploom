"""Offline tests. The transport only serves locally generated tones and frames."""
from contextlib import redirect_stdout
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import bili

SAMPLE = 'BV1234567890'
URL = 'https://www.bilibili.com/video/' + SAMPLE
SPACE = 'https://space.bilibili.com/42'
CDN = 'https://mock.bilivideo.com/'


def sample(page=''):
    return {
        '_type': 'video', 'id': SAMPLE + ('_p' + page if page else ''),
        'uploader_id': '42', 'extractor_key': 'BiliBili', 'extractor': 'bilibili',
        'title': '../remote-title', 'uploader': '../remote-name',
        'formats': [
            {'url': CDN + 'video', 'ext': 'mp4', 'format_id': '16', 'acodec': 'none', 'vcodec': 'avc1'},
            {'url': CDN + 'audio', 'ext': 'm4a', 'format_id': '30280', 'acodec': 'mp4a', 'vcodec': 'none'},
        ],
    }


class Safety(unittest.TestCase):
    def test_space(self):
        for extra in ['', '/', '/upload/video', '/video/', '?order=click', '/video?x=y#user']:
            self.assertEqual(bili.canonical(SPACE + extra), (SPACE + '/upload/video', '42'))

    def test_video(self):
        self.assertEqual(bili.canonical(URL + '/?token=hidden&p=3#x'), (URL + '?p=3', None))
        self.assertEqual(bili.canonical('https://bilibili.com/video/av12'), ('https://www.bilibili.com/video/av12', None))

    def test_bad_links(self):
        for raw in ['http://www.bilibili.com/video/' + SAMPLE, 'https://b23.tv/123',
                    'https://space.bilibili.com.invalid/42', 'https://test@space.bilibili.com/42',
                    SPACE + '/lists/1', URL + '?p=0', URL + '?p=-1', URL + '?p=1&p=1',
                    URL + '?p=../', URL + '%2f', URL + '/..', URL + '\n', 'file:///test']:
            with self.subTest(raw=raw), self.assertRaises(bili.Stop):
                bili.canonical(raw)

    def test_ownership_and_metadata(self):
        self.assertEqual(bili.validate(sample('2'), URL + '?p=2', '42'), ('42', SAMPLE + '_p2'))
        for delta in [{'uploader_id': '43'}, {'uploader_id': '../42'}, {'id': '../file'},
                      {'availability': 'premium_only'}, {'_type': 'url'}, {'extractor_key': 'Generic'},
                      {'formats': [{'url': 'https://fakebilivideo.com/file'}]},
                      {'formats': [{'url': CDN + 'audio', 'format_id': '../oops'}]}]:
            with self.subTest(delta=delta), self.assertRaises(bili.Stop):
                bili.validate({**sample(), **delta}, URL, '42')

    def test_no_secrets_in_messages(self):
        for msg in ['HTTP Error 412', 'Request is rejected by server (352)', 'captcha', 'rate limit', 'login required', 'other']:
            buffer = io.StringIO()
            with patch.object(bili, 'environment', side_effect=ValueError(msg + '?token=secret')), redirect_stdout(buffer):
                self.assertEqual(bili.main(['--url', URL, '--output', '.']), 1)
            self.assertNotIn('secret', buffer.getvalue())
            self.assertEqual(len(buffer.getvalue().splitlines()), 1)
        with self.assertRaises(bili.Stop):
            bili.Quiet().warning('supporter-only video, only the preview will be extracted')
        with self.assertRaises(bili.Stop):
            bili.Quiet().warning('Extracting videos in anthology: error')

    def test_limits(self):
        def listing():
            for i in range(1, 4):
                yield {'url': URL[:-1] + str(i), 'ie_key': 'BiliBili'}
        for limit, n in [(0, 3), (1, 1), (2, 2), (5, 3)]:
            with patch.object(bili, 'extract', return_value={
                    '_type': 'playlist', 'id': '42', 'entries': listing()}):
                self.assertEqual(len(list(bili.uploads(None, SPACE, '42', limit))), n)
        self.assertEqual(list(bili.uploads(None, URL, None, 1)), [URL])


class Integration(unittest.TestCase):
    def test_merge_and_resume(self):
        from yt_dlp.networking import Response
        driver, ffmpeg = bili.environment()
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / '测试 100%'
            inputs = {}
            for file, source, codec in [('video.mp4', 'color=c=green:s=128x96:r=10', 'mpeg4'),
                                        ('audio.m4a', 'sine=frequency=330', 'aac')]:
                media = Path(tmp) / file
                subprocess.run([str(ffmpeg), '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', source,
                                '-t', '0.5', '-c', codec, str(media)], check=True)
                inputs[CDN + media.stem] = media.read_bytes()
            with self.assertRaises(bili.Stop):
                bili.verify(ffmpeg, Path(tmp) / 'video.mp4')
            calls = []

            def transport(_self, request):
                data = inputs[request.url]
                calls.append(request.url)
                return Response(io.BytesIO(data), request.url, {'Content-Length': str(len(data))})

            def metadata(_self, url, **kwargs):
                self.assertFalse(kwargs['process'])
                if url == SPACE + '/upload/video':
                    return {'_type': 'playlist', 'id': '42', 'entries': [
                        {'url': URL, 'ie_key': 'BiliBili'}, {'url': URL[:-1] + '1', 'ie_key': 'BiliBili'}]}
                if url == URL:
                    return {'_type': 'playlist', 'id': SAMPLE, 'entries': [
                        {'url': URL + '?p=1'}, {'url': URL + '?p=2'}]}
                self.assertIn(url, (URL + '?p=1', URL + '?p=2'))
                return sample(url[-1])

            with patch.object(driver, 'urlopen', transport), patch.object(driver, 'extract_info', metadata):
                bili.archive(SPACE, dest, 1, driver, ffmpeg)
                folder = dest / 'UID_42'
                names = [SAMPLE + '_p1.mp4', SAMPLE + '_p2.mp4']
                self.assertEqual(sorted(f.name for f in folder.glob('*.mp4')), names)
                self.assertEqual(len(calls), 4)
                bili.archive(URL, dest, 1, driver, ffmpeg)
                self.assertEqual(len(calls), 4)
                (folder / names[1]).unlink()
                bili.archive(URL + '?p=2', dest, 1, driver, ffmpeg)
                self.assertEqual(len(calls), 6)
                self.assertTrue((folder / names[1]).exists())
                (folder / 'alias').symlink_to(Path(tmp))
                with self.assertRaises(bili.Stop):
                    bili.archive(URL, dest, 0, driver, ffmpeg)
                self.assertEqual(len(calls), 6)


if __name__ == '__main__':
    unittest.main()
