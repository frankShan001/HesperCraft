import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from harmony_delivery.signing.agc_http import AGCError
from harmony_delivery.signing.push_setup import PushSetup, save


class PushSetupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'push'
        self.config = {'clientId': 'fixture', 'clientSecret': 'never-output', 'projectId': '123456'}
        self.mock = patch('harmony_delivery.signing.push_setup._read_config', return_value=self.config)
        self.mock.start(); self.addCleanup(self.mock.stop)
        self.setup = PushSetup(self.path, '/fixture/config')

    def test_existing_configuration_is_reused_and_cannot_start_another_grant(self):
        save(self.path / 'service-account.json', {'project_id': '123456', 'private_key': 'not-output'})
        save(self.path / 'push-config.json', {'enabled': True, 'projectId': '123456',
             'serviceAccountPath': str(self.path / 'service-account.json'), 'testMessage': True})
        self.assertTrue(self.setup.configure()['configured'])
        with self.assertRaisesRegex(AGCError, 'E_PUSH_ALREADY_CONFIGURED'): self.setup.start()
        self.assertNotIn('not-output', json.dumps(self.setup.status()))

    def test_configuration_requires_current_project_authorization(self):
        save(self.path / 'authorization.json', {'id': '12345678-1234-4234-8234-123456789abc',
             'state': 'authorized', 'projectId': 'other', 'teamId': '123456',
             'expiresAt': '2030-01-01T00:00:00Z', 'expiresMs': time.time() * 1000 + 60000})
        with self.assertRaisesRegex(AGCError, 'E_PUSH_AUTH_SESSION'): self.setup.configure()

    def test_expired_grant_cannot_create_account(self):
        save(self.path / 'authorization.json', {'id': '12345678-1234-4234-8234-123456789abc',
             'state': 'authorized', 'projectId': '123456', 'teamId': '123456',
             'expiresAt': '2020-01-01T00:00:00Z', 'expiresMs': 0})
        folder = self.path / '12345678-1234-4234-8234-123456789abc'; folder.mkdir(mode=0o700)
        with self.assertRaisesRegex(AGCError, 'E_PUSH_AUTH_REQUIRED'): self.setup.configure()
        self.assertFalse((self.path / 'service-account-key.json').exists())

    def test_official_qr_is_projected_without_session_cookie(self):
        identifier = '12345678-1234-4234-8234-123456789abc'; folder = self.path / identifier
        folder.mkdir(mode=0o700)
        save(folder / 'cas-qr-private.json', {'content': 'https://id1.cloud.huawei.com/qrcode/login.jsp?x=1', 'qrToken': 'secret'})
        value = {'id': identifier, 'state': 'waiting_scan', 'expiresAt': '2030-01-01T00:00:00Z', 'teamId': 'private'}
        result = self.setup.public_authorization(value, folder)
        self.assertEqual(set(result), {'id', 'state', 'expiresAt', 'qrContent'})
        self.assertNotIn('secret', json.dumps(result))

    def test_remote_creation_pending_is_not_blindly_replayed(self):
        save(self.path / 'service-account-key.json', {'privateKey': 'private', 'publicKey': 'public'})
        save(self.path / 'account-create.json', {'state': 'pending'})
        class Session:
            team_id = '123456'
        self.setup.console = lambda *args: {'getProjectCredentialListRsp': {'resultCode': 0, 'subAccountInfoList': []}}
        with self.assertRaisesRegex(AGCError, 'E_PUSH_ACCOUNT_CREATION_UNCERTAIN'):
            self.setup.create_or_recover_account({'projectId': '123456'}, Session())

    def test_fresh_project_can_prepare_sender_before_courier_app_exists(self):
        class Client:
            def app_ids(self, bundle): return {'appids': []}
            def _json(self, method, path, **kwargs):
                if method != 'POST' or not path.endswith('/services/order'): raise AssertionError(path)
                return {'ret': {'code': 0}}
        class Session:
            def query(self): return {'complete': True}
        self.setup.session = lambda: ({'state': 'authorized', 'expiresMs': time.time() * 1000 + 60000,
                                       'projectId': '123456', 'teamId': '123456'}, Session(), Client())
        self.setup.create_or_recover_account = lambda *a: {'project_id': '123456', 'private_key': 'fixture'}
        result = self.setup.configure()
        self.assertTrue(result['configured'])
        self.assertTrue(result['activationRequired'])

    def test_app_from_another_project_blocks_changes(self):
        class Client:
            def app_ids(self, bundle): return {'appids': [{'value': '999999'}]}
            def _json(self, method, path, **kwargs):
                if method != 'GET': raise AssertionError('unexpected mutation')
                return {'appInfo': {'projectId': 'other'}}
        class Session:
            def query(self): return {'complete': True}
        self.setup.session = lambda: ({'state': 'authorized', 'expiresMs': time.time() * 1000 + 60000,
                                       'projectId': '123456', 'teamId': '123456'}, Session(), Client())
        with self.assertRaisesRegex(AGCError, 'E_PUSH_APP_PROJECT'): self.setup.configure()

    def test_authorization_redirect_cannot_leave_huawei_or_forward_console_headers(self):
        from urllib.request import Request
        from harmony_delivery.signing.push_authorization import HuaweiRedirect
        r = Request('https://agc-drcn.developer.huawei.com/path', headers={'X-HD-CSRF': 'private'})
        handler = HuaweiRedirect()
        with self.assertRaisesRegex(AGCError, 'E_AUTH_DESTINATION'):
            handler.redirect_request(r, None, 302, '', {}, 'https://example.org/receive')
        redirected = handler.redirect_request(r, None, 302, '', {}, 'https://id1.cloud.huawei.com/path')
        self.assertIsNone(redirected.get_header('X-hd-csrf'))


if __name__ == '__main__': unittest.main()
