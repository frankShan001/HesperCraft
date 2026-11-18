import contextlib
import io
import json
import os
import tempfile
import time
import unittest

from harmony_delivery.cli import main
from harmony_delivery.profile_check import ProfileError, check_profile, MAX_BYTES


def tlv(tag, value):
    size = len(value)
    length = bytes([size]) if size < 128 else bytes([0x80 | ((size.bit_length() + 7) // 8)]) + size.to_bytes((size.bit_length() + 7) // 8, 'big')
    return bytes([tag]) + length + value


def cms(payload, extra_content=b''):
    oid_signed = tlv(6, bytes.fromhex('2a864886f70d010702'))
    oid_data = tlv(6, bytes.fromhex('2a864886f70d010701'))
    encapsulated = tlv(0x30, oid_data + tlv(0xa0, tlv(4, payload) + extra_content))
    algorithm = tlv(0x30, tlv(6, bytes.fromhex('608648016503040201')))
    signer = tlv(0x30, tlv(2, b'\x01') + tlv(0x30, tlv(0x30, b'') + tlv(2, b'\x01')) +
                 algorithm + algorithm + tlv(4, b'\x01'))
    signed = tlv(0x30, tlv(2, b'\x01') + tlv(0x31, algorithm) + encapsulated + tlv(0x31, signer))
    return tlv(0x30, oid_signed + tlv(0xa0, signed))


class ProfileCheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.file = os.path.join(self.tmp.name, 'profile.p7b')
        self.acl = 'ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM'
        self.profile = {'type': 'debug', 'validity': {'not-before': 100, 'not-after': 200},
                        'bundle-info': {'bundle-name': 'com.example.app', 'app-identifier': 'SECRET_IDENTIFIER'},
                        'acls': {'allowed-acls': [self.acl]}, 'device-ids': ['SECRET_DEVICE']}

    def write(self, data):
        with open(self.file, 'wb') as f:
            f.write(data)

    def payload(self):
        return json.dumps(self.profile).encode()

    def check(self, *acls):
        return check_profile(self.file, 'com.example.app', list(acls), now=150)

    def test_valid_content_and_duplicate_requested_acl(self):
        self.write(cms(self.payload()))
        result = self.check(self.acl, self.acl)
        self.assertEqual(result['permissions'], [self.acl])
        self.assertFalse(result['signatureVerified'])
        self.assertNotIn('SECRET', json.dumps(result))

    def test_atomic_numeric_bundle_and_invalid_ordinary_numeric_segment(self):
        self.profile['bundle-info']['bundle-name'] = 'com.atomicservice.123456'
        self.write(cms(self.payload()))
        self.assertFalse(check_profile(self.file, 'com.atomicservice.123456', [], now=150)['signatureVerified'])
        for bundle in ('com.example.123456', 'com.atomicservice.123x'):
            with self.subTest(bundle=bundle), self.assertRaises(ProfileError) as caught:
                check_profile(self.file, bundle, [], now=150)
            self.assertEqual(caught.exception.code, 'E_PROFILE_INPUT')

    def test_distinct_failures(self):
        for change, code in [({'type': 'release'}, 'E_PROFILE_TYPE'),
                             ({'validity': {'not-before': 10, 'not-after': 20}}, 'E_PROFILE_VALIDITY'),
                             ({'bundle-info': {'bundle-name': 'com.example.other'}}, 'E_PROFILE_BUNDLE'),
                             ({'acls': {'allowed-acls': []}}, 'E_PROFILE_ACL')]:
            original = self.profile.copy()
            self.profile.update(change)
            self.write(cms(self.payload()))
            with self.assertRaises(ProfileError) as error:
                self.check(self.acl)
            self.assertEqual(error.exception.code, code)
            self.profile = original

    def test_rejects_multiple_content_trailing_data_and_malformed_der(self):
        for data in [cms(self.payload(), tlv(4, self.payload())), cms(self.payload()) + b'junk',
                     b'\x30\x80\x00\x00', b'\x30\x82\xff\xff', self.payload(),
                     b'x' * (MAX_BYTES + 1), cms(b'{"type":"debug","type":"release"}')]:
            self.write(data)
            with self.assertRaises(ProfileError) as error:
                self.check(self.acl)
            self.assertEqual(error.exception.code, 'E_PROFILE_FORMAT')

    def test_cli_failure_is_json_and_never_exposes_content_or_path(self):
        self.write(cms(self.payload()))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = main(['check-profile', self.file, '--bundle', 'com.example.app', '--require-acl', self.acl])
        result = json.loads(out.getvalue())
        self.assertEqual(code, 1)
        self.assertEqual(result['code'], 'E_PROFILE_VALIDITY')
        self.assertNotIn('SECRET', out.getvalue())
        self.assertNotIn(self.file, out.getvalue())
        self.assertIn('next', result)

    def test_cli_success_and_seconds_validation(self):
        now = int(time.time())
        self.profile['validity'] = {'not-before': now - 1, 'not-after': now + 60}
        self.write(cms(self.payload()))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = main(['check-profile', self.file, '--bundle', 'com.example.app',
                         '--require-acl', self.acl])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out.getvalue())['status'], 'passed')
        self.assertNotIn('SECRET', out.getvalue())
        self.profile['validity']['not-before'] = True
        self.write(cms(self.payload()))
        with self.assertRaises(ProfileError) as error:
            self.check(self.acl)
        self.assertEqual(error.exception.code, 'E_PROFILE_FORMAT')


if __name__ == '__main__':
    unittest.main()
