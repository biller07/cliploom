"""Offline tests. The transport only serves locally generated tones and frames."""
from contextlib import redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import MagicMock, patch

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


class ReceiptTests(unittest.TestCase):
    def run_pair(self, root, between=lambda _: None, on_verify=lambda _: None):
        """Exercise the real archive loop with two existing synthetic parts."""
        folder = root / 'UID_42'
        folder.mkdir(exist_ok=True)
        first = folder / (SAMPLE + '_p1.mp4')
        for index in ('1', '2'):
            path = folder / (SAMPLE + '_p' + index + '.mp4')
            if not path.exists():
                path.write_bytes(b'sample-' + index.encode())

        def playlist(*args):
            yield URL + '?p=1', sample('1')
            between(first)
            yield URL + '?p=2', sample('2')

        output = io.StringIO()
        with patch.object(bili, 'parts', playlist), \
             patch.object(bili, 'verify', lambda _, p: on_verify(p)), redirect_stdout(output):
            try:
                bili.archive(URL, root, 1, MagicMock(), None)
            except bili.Stop:
                self.assertNotIn('本次回执', output.getvalue())
                self.assertNotIn('完成 ·', output.getvalue())
                raise
        self.assertIn('完成 ·', output.getvalue())

    @staticmethod
    def replace_part(path):
        before = path.stat()
        temp = path.with_suffix('.new')
        temp.write_bytes(b'changed!')
        os.utime(temp, ns=(before.st_atime_ns, before.st_mtime_ns))
        temp.replace(path)

    def test_early_part_changes_during_later_part(self):
        for action in ('replace', 'remove', 'append'):
            with self.subTest(action=action), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                def mutate(p):
                    if action == 'remove':
                        p.unlink()
                    elif action == 'append':
                        p.write_bytes(p.read_bytes() + b'!')
                    else:
                        self.replace_part(p)
                with self.assertRaises(bili.Stop):
                    self.run_pair(root, between=mutate)
                self.assertFalse(list((root / bili.RECEIPTS).glob('*.json')))
                self.run_pair(root)
                receipt, = (root / bili.RECEIPTS).glob('*.json')
                for row in json.loads(receipt.read_bytes())['files']:
                    actual = (root / 'UID_42' / row['name']).read_bytes()
                    self.assertEqual(row['sha256'], hashlib.sha256(actual).hexdigest())

    def test_no_reuse_of_stale_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.run_pair(root)
            original, = (root / bili.RECEIPTS).glob('*.json')
            data = original.read_bytes()
            with self.assertRaises(bili.Stop):
                self.run_pair(root, between=self.replace_part)
            self.assertEqual(original.read_bytes(), data)
            self.assertEqual(list((root / bili.RECEIPTS).glob('*.json')), [original])

    def test_change_during_decode(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaises(bili.Stop):
                self.run_pair(root, on_verify=self.replace_part)
            self.assertFalse(list((root / bili.RECEIPTS).glob('*.json')))

    def test_change_while_flushing_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            first = root / 'UID_42' / (SAMPLE + '_p1.mp4')
            flush = os.fsync
            def delayed(fd):
                flush(fd)
                self.replace_part(first)
            with patch.object(bili.os, 'fsync', delayed), self.assertRaises(bili.Stop):
                self.run_pair(root)
            self.assertEqual(list((root / bili.RECEIPTS).iterdir()), [])
            self.assertEqual(first.read_bytes(), b'changed!')

    def test_hash_boundaries_and_equal_length_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'fixture.mp4'
            for n in (1, bili.CHUNK - 1, bili.CHUNK, bili.CHUNK + 1, bili.CHUNK * 3 + 11):
                data = b'x' * n
                path.write_bytes(data)
                self.assertEqual(bili.file_record(path), {
                    'name': path.name, 'bytes': n, 'sha256': hashlib.sha256(data).hexdigest()})
            original = bili.file_record(path)
            path.write_bytes(b'y' + data[1:])
            self.assertNotEqual(original['sha256'], bili.file_record(path)['sha256'])
            self.assertEqual(original['bytes'], bili.file_record(path)['bytes'])

    def test_no_receipt_from_empty_replaced_or_linked_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'fixture.mp4'
            path.touch()
            with self.assertRaises(bili.Stop):
                bili.file_record(path)
            path.write_bytes(b'sample')
            alias = Path(tmp) / 'link.mp4'
            alias.symlink_to(path)
            with self.assertRaises(bili.Stop):
                bili.file_record(alias)
            other = Path(tmp) / 'unrelated.mp4'
            other.write_bytes(b'sample')
            with patch.object(Path, 'lstat', return_value=other.stat()), self.assertRaises(bili.Stop):
                bili.file_record(path)

    def test_stable_order_and_unchanged_old_snapshots(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            records = {}
            for name in ['b.mp4', 'a.mp4']:
                p = root / name
                p.write_bytes(b'abc')
                records[name] = bili.file_record(p)
            path = bili.save_receipt(root, '42', records)
            reverse = dict(reversed(list(records.items())))
            self.assertEqual(path, bili.save_receipt(root, '42', reverse))
            body = path.read_bytes()
            expected = {'version': 1, 'files': [records['a.mp4'], records['b.mp4']]}
            self.assertEqual(json.loads(body), expected)
            p.write_bytes(b'abd')
            records[p.name] = bili.file_record(p)
            self.assertNotEqual(path, bili.save_receipt(root, '42', records))
            self.assertEqual(path.read_bytes(), body)
            path.write_bytes(b'other')
            with self.assertRaises(bili.Stop):
                bili.save_receipt(root, '42', reverse)
            self.assertEqual(path.read_bytes(), b'other')

    def test_failed_receipt_write_preserves_media(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            p = root / 'sample.mp4'
            p.write_bytes(b'fixture')
            records = {p.name: bili.file_record(p)}
            for operation in ('fsync', 'replace'):
                with patch.object(bili.os, operation, side_effect=OSError), self.assertRaises(OSError):
                    bili.save_receipt(root, '42', records)
                self.assertEqual(list((root / bili.RECEIPTS).iterdir()), [])
                self.assertEqual(p.read_bytes(), b'fixture')

    def test_stopped_batch_has_no_success_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with patch.object(bili, 'parts', return_value=[(URL, sample()), (URL, sample())]), \
                 patch.object(bili.Downloads, 'save', side_effect=[None, bili.Stop('stop')]), \
                 patch.object(bili, 'save_receipt') as save, self.assertRaises(bili.Stop):
                bili.archive(URL, root, 1, MagicMock(), None)
            save.assert_not_called()
            self.assertFalse((root / bili.RECEIPTS).exists())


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
                receipts = dest / bili.RECEIPTS
                snapshot, = receipts.glob('*.json')
                rows = json.loads(snapshot.read_text())['files']
                self.assertEqual([item['name'] for item in rows], names)
                for row in rows:
                    data = (folder / row['name']).read_bytes()
                    self.assertEqual(row['sha256'], hashlib.sha256(data).hexdigest())
                    self.assertEqual(row['bytes'], len(data))
                bili.archive(URL, dest, 1, driver, ffmpeg)
                self.assertEqual(len(calls), 4)
                self.assertEqual(list(receipts.glob('*.json')), [snapshot])
                (folder / names[1]).unlink()
                bili.archive(URL + '?p=2', dest, 1, driver, ffmpeg)
                self.assertEqual(len(calls), 6)
                self.assertTrue((folder / names[1]).exists())
                single, = [p for p in receipts.glob('*.json') if p != snapshot]
                self.assertEqual([r['name'] for r in json.loads(single.read_text())['files']], names[1:])
                (folder / 'alias').symlink_to(Path(tmp))
                with self.assertRaises(bili.Stop):
                    bili.archive(URL, dest, 0, driver, ffmpeg)
                self.assertEqual(len(calls), 6)


if __name__ == '__main__':
    unittest.main()
