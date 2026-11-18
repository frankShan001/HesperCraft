import importlib.util
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile


@unittest.skipUnless(sys.platform == 'linux', 'Linux installer')
class SourceInstallTests(unittest.TestCase):
    def setUp(self):
        script = Path(__file__).resolve().parents[1] / 'scripts/setup-from-git.py'
        spec = importlib.util.spec_from_file_location('setup_from_git', script)
        self.subject = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.subject)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)

    def test_sdk_must_include_the_compiler_and_signing_tools(self):
        archive = self.base / 'sdk.zip'
        with zipfile.ZipFile(archive, 'w') as files:
            files.writestr('clt/hvigor/bin/hvigorw.js', '')
        with self.assertRaisesRegex(ValueError, 'SDK'):
            self.subject.clt_root(archive)
        with zipfile.ZipFile(archive, 'a') as files:
            for name in ('hap-sign-tool.jar', 'app_unpacking_tool.jar'):
                files.writestr('clt/sdk/default/openharmony/toolchains/lib/' + name, '')
        self.assertEqual(self.subject.clt_root(archive), 'clt')

    def test_retry_keeps_completed_inputs_bound_to_the_commit_and_sdk(self):
        args = SimpleNamespace(clt_sha256='1' * 64)
        with patch.object(self.subject, 'build_inputs', side_effect=OSError('offline')):
            with self.assertRaises(OSError):
                self.subject.source_inputs(self.base, args, 'rev1')
        self.assertEqual(list(self.base.iterdir()), [])

        def write_fixture(bundle, *_):
            (bundle / 'bundle-index.json').write_text('{}')

        with patch.object(self.subject, 'build_inputs', side_effect=write_fixture) as build:
            first = self.subject.source_inputs(self.base, args, 'rev1')
            self.assertEqual(self.subject.source_inputs(self.base, args, 'rev1'), first)
            with self.assertRaises(ValueError):
                self.subject.source_inputs(self.base, args, 'rev2')
            with self.assertRaises(ValueError):
                self.subject.source_inputs(self.base, SimpleNamespace(clt_sha256='2' * 64), 'rev1')
            build.assert_called_once()
