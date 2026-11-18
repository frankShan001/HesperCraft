import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts/backup-personal-node.py'
spec = importlib.util.spec_from_file_location('personal_backup', SCRIPT)
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


@unittest.skipUnless(sys.platform == 'linux', 'requires Linux ownership and permissions')
class PersonalBackupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.sources = {key:self.root/key for key in backup.SOURCES}
        for path in self.sources.values():
            path.mkdir()
        self.dest = self.root/'backups'
        backup.setup_dest(self.dest)
        (self.sources['control']/'state.json').write_text('{"jobs": []}')
        (self.sources['etc']/'foreman.env').write_text('FACTORY_TASK_DIR='+str(self.sources['jobs-v2'])+'\n')
        (self.sources['jobs-v2']/'tasks.json').write_text('{"tasks": []}')
        (self.sources['signing']/'identity').write_text('private material')
        (self.sources['workspaces']/'src').mkdir()
        (self.sources['workspaces']/'src'/'main.ets').write_text('source')
        (self.sources['workspaces']/'build').mkdir()
        (self.sources['workspaces']/'build'/'generated').write_text('generated')

    def tearDown(self):
        self.tmp.cleanup()

    def test_backup_verify_and_isolated_drill(self):
        result = backup.backup(self.sources, self.dest)
        self.assertEqual(result['status'], 'created')
        archive = backup.latest(self.dest)
        verified = backup.verify_archive(archive, self.sources)
        self.assertEqual(verified['sha256'], result['sha256'])
        self.assertEqual(backup.drill(self.dest, archive, self.sources)['status'], 'verified')
        self.assertEqual([p for p in self.dest.iterdir() if p.name.startswith('.restore-drill-')], [])
        self.assertEqual((self.sources['signing']/'identity').read_text(), 'private material')
        self.assertNotIn('workspaces/build/generated', {x['path'] for x in backup.inventory(self.sources)})

    def test_busy_and_bad_state_fail_closed(self):
        (self.sources['control']/'state.json').write_text('{"jobs":[{"state":"running"}]}')
        self.assertEqual(backup.backup(self.sources, self.dest)['status'], 'skipped')
        self.assertFalse(list(self.dest.iterdir()))
        (self.sources['control']/'state.json').write_text('{"jobs":[{}]}')
        with self.assertRaises(backup.BackupError):
            backup.backup(self.sources, self.dest)

    def test_change_discards_archive(self):
        original = backup.inventory
        count = 0
        def changed(sources):
            nonlocal count
            count += 1
            if count == 2:
                (self.sources['signing']/'identity').write_text('changed')
            return original(sources)
        with patch.object(backup, 'inventory', side_effect=changed):
            with self.assertRaises(backup.BackupError):
                backup.backup(self.sources, self.dest)
        self.assertFalse(list(self.dest.iterdir()))

    @unittest.skipUnless(hasattr(os, 'symlink') and os.name != 'nt', 'requires native links')
    def test_rejects_symlinks_and_hardlinks(self):
        link = self.sources['signing']/'link'
        link.symlink_to(self.sources['signing']/'identity')
        with self.assertRaises(backup.BackupError):
            backup.inventory(self.sources)
        link.unlink()
        os.link(self.sources['signing']/'identity', link)
        with self.assertRaises(backup.BackupError):
            backup.inventory(self.sources)

    def test_corrupt_archive_is_not_deleted(self):
        backup.backup(self.sources, self.dest)
        archive = backup.latest(self.dest)
        with archive.open('ab') as f:
            f.write(b'corrupt')
        with self.assertRaises(backup.BackupError):
            backup.verify_archive(archive, self.sources)
        self.assertTrue(archive.exists())

    def test_custom_task_path_rejected(self):
        (self.sources['etc']/'foreman.env').write_text('FACTORY_TASK_DIR=/elsewhere\n')
        with self.assertRaises(backup.BackupError):
            backup.backup(self.sources, self.dest)

    def test_retention_leaves_unknown_and_damaged_pairs(self):
        unknown = self.dest/'operator-note'
        unknown.write_text('keep')
        backup.backup(self.sources, self.dest)
        broken = backup.latest(self.dest)
        with broken.open('ab') as stream:
            stream.write(b'broken')
        for _ in range(15):
            backup.backup(self.sources, self.dest)
        self.assertTrue(unknown.exists())
        self.assertTrue(broken.exists())
        valid = 0
        for archive in backup.candidates(self.dest):
            try:
                backup.verify_archive(archive, self.sources)
                valid += 1
            except backup.BackupError:
                pass
        self.assertEqual(valid, 14)


if __name__ == '__main__':
    unittest.main()
