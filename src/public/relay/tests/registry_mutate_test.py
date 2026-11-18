import importlib.util
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('registry_mutate', Path(__file__).resolve().parents[1] / 'scripts/registry_mutate.py')
subject = importlib.util.module_from_spec(spec)
spec.loader.exec_module(subject)


class RegistryMutationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        self.path = self.directory / 'relay-state.json'
        self.state = {'version': 2, 'proxy': {'ownerId': 'owner', 'deviceId': 'phone'},
                      'credentials': [{'role': 'courier', 'ownerId': 'owner', 'deviceId': 'phone', 'revoked': False}],
                      'invitations': [{'used': False}]}
        self.path.write_text(json.dumps(self.state), encoding='utf8')
        self.base = {'ownerId': 'owner', 'deviceId': 'phone', 'hash': 'a' * 64}

    def test_enrollment_rotates_scoped_credential_and_is_private(self):
        subject.mutate(self.directory, {'op': 'enroll', **self.base, 'credentialId': 'new-id'})
        result = json.loads(self.path.read_text())
        self.assertTrue(result['credentials'][0]['revoked'])
        self.assertEqual(result['credentials'][-1]['tokenHash'], 'a' * 64)
        self.assertTrue(result['invitations'][0]['used'])
        # Windows stat does not represent the DACL; Linux exercises POSIX mode.
        if os.name != 'nt':
            self.assertEqual(self.path.stat().st_mode & 0o077, 0)
        self.assertEqual([item.name for item in self.directory.iterdir()], ['relay-state.json'])

    def test_enroll_once_is_idempotent_and_never_rotates(self):
        request = {'op': 'enroll_once', **self.base, 'credentialId': 'new-id'}
        original = self.path.read_bytes()
        with self.assertRaisesRegex(ValueError, 'E_REGISTRY_COURIER_EXISTS'):
            subject.mutate(self.directory, request)
        self.assertEqual(original, self.path.read_bytes())
        self.state['credentials'] = [{'role': 'foreman', 'credentialId': 'foreman', 'revoked': False}]
        self.path.write_text(json.dumps(self.state))
        subject.mutate(self.directory, request)
        first = self.path.read_bytes()
        self.assertFalse(json.loads(first)['invitations'][0]['used'])
        subject.mutate(self.directory, request)
        self.assertEqual(first, self.path.read_bytes())
        with self.assertRaisesRegex(ValueError, 'E_REGISTRY_COURIER_EXISTS'):
            subject.mutate(self.directory, {**request, 'hash': 'b' * 64})
        self.assertEqual(first, self.path.read_bytes())

    def test_ticket_uses_server_clock_and_keeps_only_hash(self):
        before = int(time.time() * 1000)
        subject.mutate(self.directory, {'op': 'ticket', **self.base, 'ttlSeconds': 900})
        invitation = json.loads(self.path.read_text())['invitations'][-1]
        self.assertEqual(invitation['codeHash'], 'a' * 64)
        self.assertGreaterEqual(invitation['expiresAt'], before + 900000)
        self.assertLessEqual(invitation['expiresAt'], int(time.time() * 1000) + 900000)

    def test_lock_scope_and_unknown_fields_fail_without_mutation(self):
        lock = self.directory / 'relay-state.json.lock'
        lock.write_text('occupied')
        with self.assertRaisesRegex(ValueError, 'E_REGISTRY_LOCKED'):
            subject.mutate(self.directory, {'op': 'ticket', **self.base, 'ttlSeconds': 900})
        self.assertTrue(lock.exists())
        self.assertEqual(json.loads(self.path.read_text()), self.state)
        lock.unlink()
        with self.assertRaisesRegex(ValueError, 'E_REGISTRY_STATE_CHANGED'):
            subject.mutate(self.directory, {'op': 'ticket', **self.base, 'deviceId': 'other', 'ttlSeconds': 900})
        with self.assertRaisesRegex(ValueError, 'E_REGISTRY_INPUT'):
            subject.mutate(self.directory, {'op': 'ticket', **self.base, 'ttlSeconds': 900, 'command': 'ignored'})
        self.assertEqual(json.loads(self.path.read_text()), self.state)
        self.assertFalse(lock.exists())

    def test_failed_replace_preserves_original_and_cleans_owned_lock(self):
        with patch.object(subject.os, 'replace', side_effect=OSError('fixture')):
            with self.assertRaises(OSError):
                subject.mutate(self.directory, {'op': 'ticket', **self.base, 'ttlSeconds': 900})
        self.assertEqual(json.loads(self.path.read_text()), self.state)
        self.assertEqual([item.name for item in self.directory.iterdir()], ['relay-state.json'])


if __name__ == '__main__':
    unittest.main()
