"""Local preview contract. Only known synthetic bytes in a private temporary root."""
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

A, B = 'BVDEMO000001', 'BVDEMO000002'


class PreviewTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root / 'UID_42'
        self.folder.mkdir()
        self.paths = [self.folder / (vid + '.mp4') for vid in
                      (A + '_p1', A + '_p2', A + '_p3', A + '_p10', B + '_p2', A)]
        self.rows = {}
        for p in self.paths:
            data = (p.stem.encode() + b'!') * 4
            self.rows[p.name] = dict(name=p.name, bytes=len(data), sha256=sha256(data).hexdigest())
        self.full = self.save(range(6))

    def save(self, indices):
        return bili.save_receipt(self.root, '42', {
            self.paths[i].name: self.rows[self.paths[i].name] for i in indices})

    def create(self, *indices, altered=False):
        for i in indices:
            p = self.paths[i]
            data = (p.stem.encode() + b'!') * 4
            with p.open('xb') as out:
                out.write(data[:-1] + b'?' if altered else data)
            os.utime(p, (1704067200,1704067200))

    def check(self, receipt, status, extra=(), flag='--preview-receipt'):
        out = io.StringIO()
        with redirect_stdout(out), patch.object(bili, 'environment') as setup, \
                patch.object(bili, 'archive') as transfer, patch.object(bili, 'save_receipt') as save:
            code = bili.main([flag,str(receipt),*extra])
        for call in (setup,transfer,save):
            call.assert_not_called()
        self.assertEqual(code,status)
        self.assertNotIn(str(self.root),out.getvalue())
        self.assertNotIn('UID_',out.getvalue())
        if status not in (0,2):
            self.assertNotIn('仅限此回执',out.getvalue())
        return out.getvalue().splitlines()

    def test_real_subset_and_sparse_numeric_suffixes(self):
        self.create(1,3,4)
        for indices in [(1,), (1,3), (1,3,4)]:
            doc = self.save(indices)
            names = sorted(self.paths[i].name for i in indices)
            with patch.object(bili,'file_record',wraps=bili.file_record) as read:
                result = self.check(doc,0)
                self.assertEqual([x.args[0].name for x in read.call_args_list],names)
            self.assertEqual(result[:-1],[f'只读核对 · {i} / {len(names)} · {name}'
                                          for i,name in enumerate(names,1)])
            self.assertEqual(len(result),len(indices)+1)

    def test_mixed_results_same_part_number_and_untagged(self):
        self.create(1,3,5)
        self.create(2,altered=True)
        self.paths[4].mkdir()
        result = self.check(self.full,2)
        self.assertEqual([line.split(' · ')[-1] for line in result[:6]],sorted(self.rows))
        self.assertEqual(set(result[6:-1]),{'缺失 · '+self.paths[0].name,'不符 · '+self.paths[2].name,
                                            '未确认 · '+self.paths[4].name})
        self.assertEqual(result[-1],'仅限此回执 · 一致 3，不符 1，缺失 1，未确认 1')
        original = self.check(self.full,2,flag='--verify-receipt')
        self.assertEqual(original[6:],result[6:])
        self.assertEqual(original[0],'只读核对 · 1 / 6')

    def test_link_is_not_missing_or_followed(self):
        self.create(0)
        self.paths[1].symlink_to(self.paths[0])
        with patch.object(bili,'file_record') as read:
            self.assertIn('未确认 · '+self.paths[1].name,self.check(self.save([1]),2))
            read.assert_not_called()

    def test_invalid_or_ambiguous_identity_rejected_before_hash(self):
        row = self.rows[self.paths[0].name]
        for suffix in ['_p0','_p01','_p1000000','_p1/other','_P2','_p2.1','_p1']:
            rows = [row,dict(row,name=A+suffix+'.mp4')]
            raw = (json.dumps(dict(version=1,files=rows),indent=2)+'\n').encode()
            receipt = self.full.parent / ('UID_42-'+sha256(raw).hexdigest()[:20]+'.json')
            with receipt.open('xb') as out:
                out.write(raw)
            with patch.object(bili,'file_record') as read:
                self.check(receipt,1)
                read.assert_not_called()

    def test_reappearing_file_cannot_be_a_missing_candidate(self):
        self.create(1)
        original = bili.file_record
        def appear(path, stamp):
            self.create(0)
            return original(path,stamp)
        with patch.object(bili,'file_record',side_effect=appear):
            report = self.check(self.save([0,1]),2)
        self.assertIn('未确认 · '+self.paths[0].name,report)
        self.assertNotIn('缺失 · '+self.paths[0].name,report)

    def test_preview_cannot_enter_transfer_or_environment_mode(self):
        for extra in [('--url','synthetic'),('--limit','1'),('--check',),('--output','x'),
                      ('--verify-receipt',str(self.full))]:
            with patch.object(bili,'inspect_receipt') as inspect:
                self.check(self.full,1,extra)
                inspect.assert_not_called()

    def test_cancel_has_no_final_result_and_retry_is_fresh(self):
        self.create(1)
        doc = self.save([1])
        with patch.object(bili,'file_record',side_effect=KeyboardInterrupt):
            self.check(doc,130)
        self.assertIn('一致 1',self.check(doc,0)[-1])

    def test_missing_uid_directory_is_not_missing_every_part(self):
        other = bili.save_receipt(self.root,'43',self.rows)
        self.assertFalse(any('缺失' in line for line in self.check(other,1)))


if __name__ == '__main__':
    unittest.main()
