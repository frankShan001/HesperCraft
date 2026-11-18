"""Pure substitutes for the HDC transport; no device or server is contacted."""

import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from harmony_delivery.secure_install import CHUNK_BYTES, COURIER_BUNDLE, InstallError, install_signed_hap

PHONE_HAP = './data/storage/el2/base/haps/entry/files/install-packages/' + 'a' * 64 + '.hap'


class Result:
    def __init__(self, stdout='', returncode=0):
        self.stdout = stdout
        self.returncode = returncode


class FakeHdc:
    def __init__(self, version_code=2, corrupt_part=False, install_success=True,
                 app_bundle='com.example.approved', dump_override=None,
                 install_output=None, stale_echoes=0, probe_offline=False,
                 remove_no_connection=False):
        self.calls = []
        self.remote = {}
        self.version_code = version_code
        self.corrupt_part = corrupt_part
        self.install_success = install_success
        self.app_bundle = app_bundle
        self.dump_override = dump_override
        self.install_output = install_output
        self.stale_echoes = stale_echoes
        self.probe_offline = probe_offline
        self.remove_no_connection = remove_no_connection

    def __call__(self, argv):
        self.calls.append(argv)
        assert argv[0] == 'hdc-fixture'
        if argv[1:2] == ['tconn']:
            if len(argv) > 3 and argv[3] == '-remove' and self.remove_no_connection:
                return Result('[Fail] no existing connection', 1)
            return Result()
        assert argv[1:3] == ['-t', '127.0.0.1:7101']
        operation = argv[3:]
        if operation[:2] == ['shell', 'echo']:
            if self.probe_offline or self.stale_echoes:
                if self.stale_echoes:
                    self.stale_echoes -= 1
                return Result('[Fail] Device not found')
            return Result(operation[2] + '\n')
        if operation[:2] == ['shell', 'mkdir']:
            return Result()
        if operation[:2] == ['file', 'send']:
            data = Path(operation[2]).read_bytes()
            assert len(data) <= CHUNK_BYTES
            self.remote[operation[3]] = data + (b'bad' if self.corrupt_part else b'')
            return Result()
        if operation[:2] == ['shell', 'sha256sum']:
            data = self.remote[operation[2]]
            return Result(hashlib.sha256(data).hexdigest() + '  ' + operation[2] + '\n')
        if operation[:3] == ['shell', 'stat', '-c']:
            return Result(str(len(self.remote[operation[4]])) + '\n')
        if operation[:4] == ['shell', '-b', COURIER_BUNDLE, 'cp']:
            self.remote[operation[5]] = self.remote[operation[4]]
            return Result()
        if operation[0] == 'shell' and operation[1].startswith('cat '):
            directory = operation[1].split('/part-*')[0].split('cat ')[1]
            destination = operation[1].split(' > ')[1]
            parts = sorted((name, data) for name, data in self.remote.items()
                           if name.startswith(directory + '/part-'))
            self.remote[destination] = b''.join(data for _, data in parts)
            return Result()
        if operation[:3] == ['shell', 'bm', 'install']:
            assert operation[3:5] == ['-r', '-p']
            if self.install_output is not None:
                return Result(self.install_output)
            return Result('install success' if self.install_success else 'install failed')
        if operation[:3] == ['shell', 'bm', 'dump']:
            if self.dump_override is not None:
                return Result(self.dump_override)
            document = {
                'applicationInfo': {
                    'bundleName': self.app_bundle,
                    'moduleInfos': [{'bundleName': self.app_bundle, 'versionCode': 0,
                                     'versionName': ''}],
                    'versionCode': self.version_code,
                    'versionName': '2.0.0',
                },
                'hapModuleInfos': [{'versionCode': 0, 'versionName': ''}],
                'versionCode': 0,
                'versionName': '',
            }
            return Result('com.example.approved:\n' + json.dumps(document, indent=2) + '\n')
        if operation[:3] == ['shell', 'rm', '-r']:
            return Result()
        raise AssertionError('unexpected HDC call')


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.hap = Path(self.temp.name) / 'entry-default-signed.hap'
        self.hap.write_bytes(b'app artifact' * 5000)
        self.sha = hashlib.sha256(self.hap.read_bytes()).hexdigest()
        self.events = []

    def install(self, runner, **kwargs):
        return install_signed_hap(self.hap, hdc_executable='hdc-fixture',
                                  target='127.0.0.1:7101', bundle_name='com.example.approved',
                                  version_code=2, version_name='2.0.0', expected_sha256=self.sha,
                                  runner=runner,
                                  on_stage=lambda stage, evidence: self.events.append((stage, evidence)),
                                  **kwargs)

    def test_phone_local_copy_checks_size_and_hash_without_upload(self):
        fake=FakeHdc();fake.remote[PHONE_HAP]=self.hap.read_bytes()
        def run(path=PHONE_HAP,size=None):
            return install_signed_hap(None,hdc_executable='hdc-fixture',target='127.0.0.1:7101',
                                      bundle_name='com.example.approved',version_code=2,version_name='2.0.0',
                                      expected_sha256=self.sha,phone_hap_path=path,
                                      phone_size_bytes=size if size is not None else self.hap.stat().st_size,
                                      runner=fake,on_stage=lambda stage,evidence:self.events.append(stage))
        self.assertEqual(run()['installedVersionCode'],2)
        self.assertEqual(self.events,['installing','verifying'])
        self.assertFalse(any(call[3:5]==['file','send'] for call in fake.calls))
        self.assertTrue(any(call[3:7]==['shell','-b',COURIER_BUNDLE,'cp'] for call in fake.calls))
        self.events.clear();fake.calls.clear()
        with self.assertRaisesRegex(InstallError,'字节数不一致'):run(size=self.hap.stat().st_size+1)
        self.assertFalse(any(call[3:6]==['shell','bm','install'] for call in fake.calls))
        fake.calls.clear()
        with self.assertRaises(InstallError):run(path='./data/storage/el2/base/files/other.hap')
        self.assertEqual(fake.calls,[])
        with self.assertRaises(InstallError):run(path='./data/storage/el2/base/files/install-packages/'+'a'*64+'.hap')
        self.assertEqual(fake.calls,[])

    def test_transfer_checks_each_chunk_and_full_sha_before_install(self):
        fake = FakeHdc()
        result = self.install(fake)
        self.assertEqual(result['receivedSha256'], self.sha)
        self.assertEqual(result['installedVersionCode'], 2)
        self.assertEqual([event[0] for event in self.events], ['installing', 'verifying'])
        self.assertEqual(sum(call[3:5] == ['file', 'send'] for call in fake.calls), 3)
        self.assertTrue(all(call[1:3] == ['-t', '127.0.0.1:7101'] for call in fake.calls))

    def test_corrupt_chunk_stops_before_install(self):
        fake = FakeHdc(corrupt_part=True)
        with self.assertRaisesRegex(InstallError, 'SHA256') as caught:
            self.install(fake)
        self.assertEqual(caught.exception.code, 'E_DEVICE_HASH')
        self.assertFalse(any(call[3:6] == ['shell', 'bm', 'install'] for call in fake.calls))

    def test_version_mismatch_does_not_claim_success(self):
        fake = FakeHdc(version_code=1)
        with self.assertRaises(InstallError) as caught:
            self.install(fake)
        self.assertEqual(caught.exception.code, 'E_INSTALL_VERIFY')
        self.assertEqual([event[0] for event in self.events], ['installing', 'verifying'])

    def test_application_info_is_authoritative_despite_nested_placeholder_versions(self):
        result = self.install(FakeHdc())
        self.assertEqual((result['installedBundleName'], result['installedVersionCode'],
                          result['installedVersionName']), ('com.example.approved', 2, '2.0.0'))

    def test_matching_versions_elsewhere_cannot_override_wrong_application_identity(self):
        fake = FakeHdc(app_bundle='com.example.other')
        with self.assertRaises(InstallError) as caught:
            self.install(fake)
        self.assertEqual(caught.exception.code, 'E_INSTALL_VERIFY')
        self.assertFalse(any(stage == 'succeeded' for stage, _ in self.events))

    def test_matching_outer_version_cannot_override_application_version(self):
        document = {'applicationInfo': {'bundleName': 'com.example.approved',
                                        'versionCode': 1, 'versionName': '1.0.0'},
                    'versionCode': 2, 'versionName': '2.0.0',
                    'hapModuleInfos': [{'versionCode': 2, 'versionName': '2.0.0'}]}
        fake = FakeHdc(dump_override='com.example.approved:\n' + json.dumps(document))
        with self.assertRaises(InstallError) as caught:
            self.install(fake)
        self.assertEqual(caught.exception.code, 'E_INSTALL_VERIFY')

    def test_failed_install_never_queries_or_claims_version(self):
        fake = FakeHdc(install_success=False)
        with self.assertRaises(InstallError) as caught:
            self.install(fake)
        self.assertEqual(caught.exception.code, 'E_INSTALL_FAILED')
        self.assertFalse(any(call[3:6] == ['shell', 'bm', 'dump'] for call in fake.calls))

    def test_empty_install_output_is_verified_from_actual_application_info(self):
        result = self.install(FakeHdc(install_output=''))
        self.assertEqual(result['installedVersionCode'], 2)

    def test_stale_loopback_target_is_removed_and_reconnected_before_transfer(self):
        fake = FakeHdc(stale_echoes=1, remove_no_connection=True)
        self.install(fake, connect_target='127.0.0.1:7101')
        self.assertEqual(fake.calls[:5], [
            ['hdc-fixture', 'tconn', '127.0.0.1:7101'],
            ['hdc-fixture', '-t', '127.0.0.1:7101', 'shell', 'echo', 'FACTORY_HDC_PROBE_7c1e9a'],
            ['hdc-fixture', 'tconn', '127.0.0.1:7101', '-remove'],
            ['hdc-fixture', 'tconn', '127.0.0.1:7101'],
            ['hdc-fixture', '-t', '127.0.0.1:7101', 'shell', 'echo', 'FACTORY_HDC_PROBE_7c1e9a'],
        ])

    def test_offline_probe_stops_before_remote_preparation_or_install(self):
        fake = FakeHdc(probe_offline=True, remove_no_connection=True)
        with self.assertRaises(InstallError) as caught:
            self.install(fake, connect_target='127.0.0.1:7101')
        self.assertEqual(caught.exception.code, 'E_DEVICE_OFFLINE')
        self.assertFalse(any('mkdir' in call for call in fake.calls))
        self.assertFalse(any('bm' in call for call in fake.calls))

    def test_connect_target_must_be_explicit_loopback_and_usb_does_not_tconn(self):
        fake = FakeHdc()
        with self.assertRaises(InstallError) as caught:
            self.install(fake, connect_target='192.0.2.4:7101')
        self.assertEqual(caught.exception.code, 'E_DEVICE_TARGET')
        self.assertEqual(fake.calls, [])
        usb_fake = FakeHdc()
        self.install(usb_fake)
        self.assertFalse(any(call[1:2] == ['tconn'] for call in usb_fake.calls))

    def test_zero_exit_permission_denied_is_rejected_before_hash_parsing(self):
        fake = FakeHdc()
        original = fake.__call__
        def denied(argv):
            result = original(argv)
            if argv[3:5] == ['shell', 'sha256sum']:
                return Result('Permission denied', 0)
            return result
        with self.assertRaises(InstallError) as caught:
            self.install(denied)
        self.assertEqual(caught.exception.code, 'E_DEVICE_COMMAND')
        self.assertFalse(any(call[3:6] == ['shell', 'bm', 'install'] for call in fake.calls))

    def test_requires_explicit_target_and_signed_artifact(self):
        fake = FakeHdc()
        with self.assertRaises(InstallError) as caught:
            install_signed_hap(self.hap, hdc_executable='hdc-fixture', target='',
                               bundle_name='com.example.approved', version_code=2,
                               version_name='2.0.0', runner=fake)
        self.assertEqual(caught.exception.code, 'E_DEVICE_TARGET')
        self.assertEqual(fake.calls, [])
        self.hap.rename(Path(self.temp.name) / 'unsigned.hap')
        with self.assertRaises(InstallError) as caught:
            self.install(fake)
        self.assertEqual(caught.exception.code, 'E_INSTALL_ARTIFACT')
        self.assertEqual(fake.calls, [])


if __name__ == '__main__':
    unittest.main()
