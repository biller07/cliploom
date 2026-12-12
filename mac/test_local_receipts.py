"""Synthetic local-only checks for archived Bilibili batches. No media libraries."""
from contextlib import redirect_stdout
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import bili


class LocalReceiptChecks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / '合成样本 #1'
        self.folder = self.root / 'UID_42'
        self.folder.mkdir(parents=True)
        self.paths = [self.folder / ('BV1234567890_p%d.mp4' % i) for i in range(1, 5)]
        for i, file in enumerate(self.paths):
            file.write_bytes(bytes([i]) * 17)
        self.rows = {p.name: bili.file_record(p) for p in self.paths}
        self.receipt = bili.save_receipt(self.root, '42', self.rows)

    def run_check(self, path, expected):
        out = io.StringIO()
        with patch.object(bili, 'environment') as setup, patch.object(bili, 'archive') as archive, \
                patch.object(bili, 'save_receipt') as writer, redirect_stdout(out):
            code = bili.main(['--verify-receipt', str(path)])
        self.assertEqual(code, expected, out.getvalue())
        setup.assert_not_called()
        archive.assert_not_called()
        writer.assert_not_called()
        self.assertNotIn(str(self.root), out.getvalue())
        return out.getvalue()

    def test_cancelled_check_has_no_result_or_download_advice(self):
        with patch.object(bili, 'file_record', side_effect=KeyboardInterrupt):
            report = self.run_check(self.receipt, 130)
        self.assertIn('已取消核对', report)
        self.assertNotIn('链接', report)
        self.assertNotIn('仅限此回执', report)
        self.assertIn('一致 4', self.run_check(self.receipt, 0))

    def test_check_rejects_mixed_modes_and_limiting_receipt(self):
        for extra in (['--check'], ['--url', 'example'], ['--output', ''], ['--limit', '1']):
            with self.subTest(extra=extra), patch.object(bili, 'environment') as setup, \
                    patch.object(bili, 'check_local') as check, patch.object(bili, 'archive') as archive, \
                    redirect_stdout(io.StringIO()):
                self.assertEqual(bili.main(['--verify-receipt', str(self.receipt), *extra]), 1)
                setup.assert_not_called()
                check.assert_not_called()
                archive.assert_not_called()

    def test_partial_selection_does_not_scan_other_files(self):
        first = self.paths[0]
        single = bili.save_receipt(self.root, '42', {first.name:self.rows[first.name]})
        self.paths[1].unlink()
        self.paths[2].write_bytes(b'other')
        with patch.object(bili, 'file_record', wraps=bili.file_record) as hash_file:
            self.assertIn('一致 1，不符 0，缺失 0，未确认 0', self.run_check(single, 0))
            self.assertEqual([c.args[0] for c in hash_file.call_args_list], [first])

    def test_same_size_and_time_change_missing_and_link_are_distinct(self):
        one, two, three, four = self.paths
        before = two.stat()
        two.write_bytes(b'x'*before.st_size)
        os.utime(two, ns=(before.st_atime_ns, before.st_mtime_ns))
        three.unlink()
        four.unlink()
        four.symlink_to(one)
        def snapshot():
            return {str(p.relative_to(self.root)):(p.lstat().st_mtime_ns,
                    os.readlink(p) if p.is_symlink() else p.read_bytes() if p.is_file() else None)
                    for p in self.root.rglob('*')}
        original = snapshot()
        report = self.run_check(self.receipt, 2)
        self.assertIn('一致 1，不符 1，缺失 1，未确认 1', report)
        self.assertIn('不符 · '+two.name, report)
        self.assertIn('缺失 · '+three.name, report)
        self.assertIn('未确认 · '+four.name, report)
        self.assertEqual(original, snapshot())
        self.assertEqual(self.run_check(self.receipt, 2), report)

    def test_changed_earlier_file_is_not_confirmed(self):
        read = bili.file_record
        def change(path, expected):
            if path == self.paths[-1]:
                self.paths[0].write_bytes(b'X'*17)
            return read(path,expected)
        with patch.object(bili, 'file_record', side_effect=change):
            self.assertIn('一致 3，不符 0，缺失 0，未确认 1', self.run_check(self.receipt, 2))

    def test_no_final_report_if_receipt_changes(self):
        read = bili.file_record
        def change(path, expected):
            self.receipt.write_bytes(b'changed')
            return read(path,expected)
        with patch.object(bili, 'file_record', side_effect=change):
            self.assertNotIn('仅限此回执', self.run_check(self.receipt, 1))

    def test_invalid_inputs_rejected_before_reading_any_media(self):
        row = self.rows[self.paths[0].name]
        for items in [[], [row,row], [row,{**row,'name':'../other.mp4'}],
                      [{**row,'bytes':True}], [{**row,'sha256':'f'*63}], [{**row,'name':'BV1234567890_p0.mp4'}]]:
            body = (json.dumps({'version':1,'files':items},indent=2)+'\n').encode()
            file = self.receipt.parent / ('UID_42-'+sha256(body).hexdigest()[:20]+'.json')
            file.write_bytes(body)
            with self.subTest(items=items), patch.object(bili,'file_record') as read:
                self.run_check(file, 1)
                read.assert_not_called()

    def test_stale_digest_and_foreign_locations_rejected(self):
        moved = self.root / self.receipt.name
        moved.write_bytes(self.receipt.read_bytes())
        self.run_check(moved, 1)
        self.receipt.write_bytes(b'{}')
        self.run_check(self.receipt, 1)
        self.receipt.unlink()
        self.receipt.symlink_to(moved)
        self.run_check(self.receipt, 1)

    def test_no_following_linked_uid_folder(self):
        other = self.root / 'other'
        self.folder.rename(other)
        self.folder.symlink_to(other, target_is_directory=True)
        with patch.object(bili,'file_record') as read:
            self.run_check(self.receipt, 1)
            read.assert_not_called()

    def test_unrelated_directory_changes_do_not_change_selection(self):
        read = bili.file_record
        def change(path, expected):
            (self.folder / 'not-in-selection.txt').write_bytes(b'other')
            return read(path,expected)
        with patch.object(bili, 'file_record', side_effect=change):
            self.assertIn('一致 4，不符 0，缺失 0，未确认 0', self.run_check(self.receipt, 0))


if __name__ == '__main__':
    unittest.main()
