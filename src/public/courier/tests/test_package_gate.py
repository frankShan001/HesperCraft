"""Pure local package checks; no SDK, account, server or phone required."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('package_gate', Path(__file__).parents[1]/'scripts/package_gate.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class PackageGateTests(unittest.TestCase):
    def test_large_hap_retains_trust_gate_without_a_fixed_package_cap(self):
        trust = json.dumps({'version':2,'host':'node.example.org','port':9100,'serverName':'node.example.org',
                            'ca':'-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----',
                            'serverCertSha256':'a'*64}).encode()
        with tempfile.TemporaryDirectory() as directory:
            hap = Path(directory)/'large.hap'
            with zipfile.ZipFile(hap,'w',compression=zipfile.ZIP_STORED) as archive:
                archive.writestr('pack.info',json.dumps({'summary':{'app':{'bundleName':'org.example.courier','version':{'code':2,'name':'2'}}}}))
                archive.writestr(gate.TRUST,trust)
                with archive.open('payload','w') as stream:
                    for _ in range(65): stream.write(b'\0' * (1024 * 1024))
            self.assertGreater(hap.stat().st_size,64*1024*1024)
            self.assertTrue(gate.check_hap(hap,trust)['verified'])
            with self.assertRaises(ValueError): gate.check_hap(hap,trust+b' ')

    def test_exact_public_trust_is_required_and_package_members_are_unambiguous(self):
        trust = json.dumps({'version':2,'host':'node.example.org','port':9100,'serverName':'node.example.org',
                            'ca':'-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----',
                            'serverCertSha256':'a'*64}).encode()
        with tempfile.TemporaryDirectory() as directory:
            hap = Path(directory)/'candidate.hap'
            def make(raw=trust, missing=False):
                with zipfile.ZipFile(hap,'w') as archive:
                    archive.writestr('pack.info',json.dumps({'summary':{'app':{'bundleName':'org.example.courier','version':{'code':2,'name':'2'}}}}))
                    if not missing: archive.writestr(gate.TRUST,raw)
            make();self.assertTrue(gate.check_hap(hap,trust)['verified'])
            for raw,missing in [(trust,True),(trust+b' ',False),(b'{}',False)]:
                make(raw,missing)
                with self.subTest(raw=raw[:8],missing=missing), self.assertRaises(ValueError): gate.check_hap(hap,trust)
            with self.assertRaises(ValueError): gate.checked_trust(b'{}')


if __name__ == '__main__': unittest.main()
