import os
from pathlib import Path
import tempfile
import unittest

from harmony_delivery.signing.managed_ledger import read, upsert
from harmony_delivery.signing.naming import agc_app_name


class ManagedLedgerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'agc'
        self.entry = {'internalAppId': 'app-123', 'displayName': '示例', 'agcName': 'HC-应用-示例-12345678', 'bundleType': 'app', 'bundleName': 'com.example.app', 'projectId': 'project', 'remoteAppId': 'remote', 'source': {'kind': 'external', 'repository': 'https://example.org/a.git', 'commit': 'abc'}}

    def test_upsert_keeps_identity_and_creation_time(self):
        first = upsert(self.root, self.entry)
        second = upsert(self.root, {**self.entry, 'displayName': '新名字'})
        self.assertEqual(first['createdAt'], second['createdAt'])
        self.assertEqual(read(self.root)['entries']['app-123']['displayName'], '新名字')
        if os.name == 'posix':
            self.assertEqual((self.root.stat().st_mode & 0o777), 0o700)
            self.assertEqual(((self.root / 'managed-apps.json').stat().st_mode & 0o777), 0o600)
        for field in ('bundleName', 'projectId', 'remoteAppId', 'bundleType'):
            with self.subTest(field=field), self.assertRaises(ValueError):
                upsert(self.root, {**self.entry, field: 'atomicService' if field == 'bundleType' else 'changed'})

    def test_rejects_secrets_and_unsafe_url(self):
        with self.assertRaises(ValueError):
            upsert(self.root, {**self.entry, 'privateKey': 'secret'})
        for url in ('http://example.org/a', 'https://user:pass@example.org/a', 'https://example.org/a?token=x', 'https://example.org/a#frag'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                upsert(self.root, {**self.entry, 'source': {'kind': 'external', 'repository': url}})
        entry = {**self.entry, 'source': {'kind': 'external', 'repository': 'https://example.org/a', 'commit': 'abc', 'subPath': ''}}
        self.assertEqual(upsert(self.root, entry)['source']['subPath'], '')

    def test_symlink_rejected_and_type_alias(self):
        self.assertEqual(agc_app_name('id', 'name', 'atomicService'), agc_app_name('id', 'name', 'atomic_service'))
        if hasattr(os, 'symlink') and os.name != 'nt':
            self.root.symlink_to(Path(self.temp.name), target_is_directory=True)
            with self.assertRaises(ValueError):
                read(self.root)


if __name__ == '__main__':
    unittest.main()
