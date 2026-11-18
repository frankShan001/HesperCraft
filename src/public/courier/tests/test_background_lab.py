import sys
import shutil
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from background_lab import BUNDLE, FIXTURE, prepare


class PrepareTest(unittest.TestCase):
    def test_public_only_unsigned_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = prepare(root / 'lab', workspace_root=root)
            self.assertIn(BUNDLE, (target / 'AppScope/app.json5').read_text(encoding='utf-8'))
            self.assertIn('"signingConfigs": []', (target / 'build-profile.json5').read_text(encoding='utf-8'))
            self.assertFalse((target / 'entry/src/main/resources/rawfile/relay-trust.json').exists())
            self.assertFalse((target / 'local.properties').exists())
            with self.assertRaisesRegex(ValueError, 'E_LAB_EXISTS'):
                prepare(target, workspace_root=root)

    def test_fixture_symlink_and_unlisted_file_are_rejected_before_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / 'fixture'
            shutil.copytree(FIXTURE, fixture)
            secret = root / 'private-marker'
            secret.write_text('private marker', encoding='utf-8')
            target = root / 'lab'
            link = fixture / 'entry/src/main/ets/pages/Index.ets'
            link.unlink()
            try:
                link.symlink_to(secret)
            except OSError:
                shutil.copyfile(secret, link)
                original = Path.is_symlink
                with patch.object(Path, 'is_symlink', lambda item: item == link or original(item)):
                    with self.assertRaisesRegex(ValueError, 'E_LAB_SOURCE'):
                        prepare(target, workspace_root=root, fixture_root=fixture)
            else:
                with self.assertRaisesRegex(ValueError, 'E_LAB_SOURCE'):
                    prepare(target, workspace_root=root, fixture_root=fixture)
            self.assertFalse(target.exists())
            link.unlink()
            shutil.copyfile(FIXTURE / 'entry/src/main/ets/pages/Index.ets', link)
            (fixture / 'unexpected.txt').write_text('unlisted', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'E_LAB_SOURCE'):
                prepare(target, workspace_root=root, fixture_root=fixture)
            self.assertFalse(target.exists())

    def test_reject_outside_workspace_and_reserved_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for target in (root, root.parent / 'outside-lab'):
                with self.assertRaisesRegex(ValueError, 'E_LAB_PATH'):
                    prepare(target, workspace_root=root)
            for name in ('com.example.courier', 'com.harmonyfactory.personallab'):
                with self.assertRaisesRegex(ValueError, 'E_LAB_BUNDLE'):
                    prepare(root / 'lab', name, workspace_root=root)


if __name__ == '__main__':
    unittest.main()
