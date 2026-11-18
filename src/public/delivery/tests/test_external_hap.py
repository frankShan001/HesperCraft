import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace
from harmony_delivery.external_hap import ExternalHapError, verify_external_hap

class ExternalHapTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.home = root / 'sdk'
        for item in ('jbr/bin/java.exe', 'jbr/bin/java', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar', 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar'):
            p = self.home / item
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b'tool')
        self.baseline = root / 'baseline.hap'
        self.candidate = root / 'candidate.hap'
        self.baseline.write_bytes(b'baseline')
        self.candidate.write_bytes(b'candidate')
        self.options = dict(baseline=str(self.baseline), baseline_sha256=hashlib.sha256(b'baseline').hexdigest(), candidate=str(self.candidate), candidate_sha256=hashlib.sha256(b'candidate').hexdigest(), bundle_name='org.example.demo', version_name='1.0.1', version_code=2, deveco_home=str(self.home), private_root=str(root), runner=self.runner)
        self.mismatch = None
    def tearDown(self):
        self.tmp.cleanup()
    def runner(self, command, **kwargs):
        folder = Path(kwargs['cwd'])
        candidate = folder.name == '1'
        if 'verify-app' in command:
            (folder / 'chain.cer').write_bytes(b'other' if candidate and self.mismatch == 'cert' else b'chain')
            (folder / 'profile.p7b').write_bytes(b'profile')
        elif 'verify-profile' in command:
            (folder / 'profile.json').write_text(json.dumps({'bundle-info': {'bundle-name': 'org.example.bad' if candidate and self.mismatch == 'bundle' else 'org.example.demo', 'app-identifier': 'other' if candidate and self.mismatch == 'id' else 'app-id'}, 'validity': {'not-before': 1, 'not-after': 4102444800}, 'type': 'debug'}))
        elif '--mode' in command:
            out = folder / 'unpacked'
            out.mkdir()
            (out / 'pack.info').write_text(json.dumps({'summary': {'app': {'bundleName': 'org.example.demo', 'version': {'name': '1.0.1' if candidate else '1.0.0', 'code': 2 if candidate else 1}}}}))
            atomic = candidate and self.mismatch == 'type'
            (out / 'module.json').write_text(json.dumps({'app': {'bundleName': 'org.example.demo', 'bundleType': 'atomicService' if atomic else 'app'}, 'module': {'installationFree': atomic}}))
        return SimpleNamespace(returncode=0)
    def check_error(self, code):
        with self.assertRaises(ExternalHapError) as caught:
            verify_external_hap(**self.options)
        self.assertEqual(caught.exception.code, code)
    def test_valid_pair(self):
        self.assertTrue(verify_external_hap(**self.options)['verified'])
    def test_atomic_bundle_input_is_accepted_without_widening_ordinary_names(self):
        from harmony_delivery.external_hap import BUNDLE
        self.assertIsNotNone(BUNDLE.fullmatch('com.atomicservice.123456'))
        self.assertIsNone(BUNDLE.fullmatch('com.example.123456'))
        self.assertIsNone(BUNDLE.fullmatch('com.atomicservice.123x'))
    def test_identity_rejection(self):
        for mismatch in ('cert', 'bundle', 'id', 'type'):
            with self.subTest(mismatch=mismatch):
                self.mismatch = mismatch
                self.check_error('E_EXTERNAL_IDENTITY')
    def test_hash_and_metadata_rejection(self):
        self.candidate.write_bytes(b'tampered')
        self.check_error('E_EXTERNAL_ARTIFACT')
        self.candidate.write_bytes(b'candidate')
        self.options['version_code'] = 3
        self.check_error('E_EXTERNAL_METADATA')
    def test_courier_rejected(self):
        for bundle in ('com.example.courier', 'com.harmonyfactory.courier.firstconnect'):
            with self.subTest(bundle=bundle):
                self.options['bundle_name'] = bundle
                self.check_error('E_EXTERNAL_INPUT')
    def test_private_root_and_tool_failure(self):
        self.options['private_root'] = str(self.home)
        self.check_error('E_EXTERNAL_ARTIFACT')
        self.options['private_root'] = str(self.candidate.parent)
        self.options['runner'] = lambda *a, **kw: SimpleNamespace(returncode=1)
        self.check_error('E_EXTERNAL_VERIFY_TOOL')
    def test_symlink_rejected(self):
        try:
            link = self.candidate.parent / 'link.hap'
            link.symlink_to(self.candidate)
        except OSError:
            self.skipTest('symlink creation not permitted')
        self.options['candidate'] = str(link)
        self.check_error('E_EXTERNAL_ARTIFACT')

if __name__ == '__main__':
    unittest.main()

