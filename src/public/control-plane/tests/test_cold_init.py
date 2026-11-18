import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import importlib.util
from types import SimpleNamespace
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'cold-init.py'


class ColdInitTests(unittest.TestCase):
    def call(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True)

    def test_digest_and_tampering(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            artifact = root / 'node.tar'
            artifact.write_bytes(b'trusted input')
            manifest = root / 'manifest.json'
            manifest.write_text(json.dumps({'version': 1, 'artifacts': [{'kind': 'node', 'path': str(artifact), 'sha256': hashlib.sha256(artifact.read_bytes()).hexdigest()}]}))
            ok = self.call('verify-artifacts', '--manifest', str(manifest))
            self.assertEqual(ok.returncode, 0, ok.stderr)
            self.assertEqual(json.loads(ok.stdout)['artifacts'][0]['status'], 'hash-matched')
            artifact.write_bytes(b'changed')
            bad = self.call('verify-artifacts', '--manifest', str(manifest))
            self.assertNotEqual(bad.returncode, 0)
            self.assertEqual(json.loads(bad.stderr)['error'], 'E_ARTIFACT_HASH')

    def test_check_does_not_assert_ready(self):
        response = self.call('check')
        self.assertEqual(response.returncode, 0)
        report = json.loads(response.stdout)
        self.assertFalse(report['ready'])
        statuses = {x['code']: x['status'] for x in report['checks']}
        self.assertEqual(statuses['DEVICE'], 'unverified')
        self.assertEqual(statuses['NODE_RUNTIME'], 'missing')

    def test_invalid_manifest_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / 'manifest.json'
            manifest.write_text('{"version":1,"artifacts":[]}')
            response = self.call('verify-artifacts', '--manifest', str(manifest))
            self.assertNotEqual(response.returncode, 0)
            self.assertEqual(json.loads(response.stderr)['error'], 'E_MANIFEST_SCHEMA')

    def test_check_accepts_runtime_root_or_its_bin_directory(self):
        spec=importlib.util.spec_from_file_location('cold_init',SCRIPT)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);binary=root/'bin'/'node';binary.parent.mkdir();binary.write_text('fixture')
            with patch.object(module,'command_ok',return_value=True):
                for directory in (root,root/'bin'):
                    report=module.check(SimpleNamespace(runtime_bin=str(directory),java_home=None,sdk_home=None))
                    status=next(item['status'] for item in report['checks'] if item['code']=='NODE_RUNTIME')
                    self.assertEqual(status,'present')


if __name__ == '__main__':
    unittest.main()
