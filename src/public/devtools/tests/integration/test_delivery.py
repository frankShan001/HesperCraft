"""Exercise build/deploy module paths with fixtures and fake SSH only."""
import contextlib
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch

from harmony_delivery import cloud_build, deploy_relay
from harmony_delivery.config import WORKSPACE_ROOT


class Connection:
    def __init__(self):
        self.uploads = []
        self.closed = False
        self.commands = []
        self.remote_files = {}
        self.modes = {}

    def open_sftp(self):
        return self

    def stat(self, path):
        return object()

    def lstat(self, path):
        if path not in self.remote_files:
            raise FileNotFoundError(path)
        return type('Attributes', (), {'st_mode': stat.S_IFREG | 0o600})()

    def open(self, path, mode='rb'):
        if path not in self.remote_files:
            raise FileNotFoundError(path)
        return io.BytesIO(self.remote_files[path])

    def put(self, source, target):
        assert Path(source).is_file()
        self.uploads.append((Path(source), target))
        self.remote_files[target] = Path(source).read_bytes()

    def putfo(self, source, target):
        self.uploads.append((None, target))
        self.remote_files[target] = source.read()

    def chmod(self, path, mode):
        self.modes[path] = mode

    def remove(self, path):
        self.remote_files.pop(path, None)

    def rmdir(self, path):
        return None

    def close(self):
        self.closed = True


class DeliveryTests(unittest.TestCase):
    def test_selected_project_build_uses_module_paths_without_real_ssh(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            app = root / 'app'
            (app / 'entry').mkdir(parents=True)
            (app / 'build-profile.json5').write_text('{}', encoding='utf-8')
            (app / 'entry/main.ets').write_text('fixture', encoding='utf-8')
            (app / '.env').write_text('excluded', encoding='utf-8')
            connection = Connection()
            with patch.object(cloud_build.ssh, 'connect', return_value=connection), \
                 patch.object(cloud_build.ssh, 'run', return_value=('1\nBUILD_EXIT=0\n', '')), \
                 patch.object(cloud_build.time, 'sleep'), \
                 patch.object(cloud_build, 'load_config', return_value={'SIGNING_DIR': str(root / 'none')}), \
                 patch.object(cloud_build, 'generated_path', return_value=root / 'generated.sh'), \
                 contextlib.redirect_stdout(io.StringIO()):
                cloud_build.build_project(app, '/root/factory/fixture')
            self.assertTrue(connection.closed)
            self.assertEqual({target for _, target in connection.uploads}, {
                '/root/factory/fixture/build-profile.json5',
                '/root/factory/fixture/entry/main.ets', '/tmp/build-app.sh',
            })

    @staticmethod
    def fake_bundle(directory):
        paths = {}
        for name, content in {
            'server-key.pem': b'fixture-private-key',
            'server-cert.pem': b'fixture-server-cert',
            'ca.pem': b'fixture-ca',
            'relay-state.json': b'{"version":2}',
        }.items():
            path = directory / name
            path.write_bytes(content)
            paths[name] = path
        return {
            'directory': directory,
            'files': paths,
            'state': {'version': 2, 'credentials': [], 'invitations': [], 'proxy': {'ownerId': 'owner-fixture', 'deviceId': 'device-fixture'}},
            'state_bytes': b'{"version":2,"credentials":[],"invitations":[],"proxy":{"ownerId":"owner-fixture","deviceId":"device-fixture"}}',
            'proxy': {'ownerId': 'owner-fixture', 'deviceId': 'device-fixture'},
            'cert_sha256': 'fixture-fingerprint',
        }

    def test_relay_deploy_validates_before_switch_and_uploads_only_server_material(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = self.fake_bundle(Path(directory))
            connection = Connection()

            def run(client, command, timeout=60):
                connection.commands.append(command)
                if 'node --check' in command:
                    self.assertTrue(all('/.staging-' in target for _, target in connection.uploads))
                    self.assertNotIn('/etc/systemd/system/hm-tunnel.service', [target for _, target in connection.uploads])
                    return 'RELAY_PREFLIGHT_OK\n', ''
                return 'RELAY_ACTIVATION_OK\n', ''

            with patch.object(deploy_relay, '_load_bundle', return_value=bundle), \
                 patch.object(deploy_relay, '_certificate_fingerprint', return_value='fixture-fingerprint'), \
                 patch.object(deploy_relay.ssh, 'connect', return_value=connection), \
                 patch.object(deploy_relay.ssh, 'run', side_effect=run), \
                 contextlib.redirect_stdout(io.StringIO()):
                deploy_relay.deploy()

            self.assertTrue(connection.closed)
            targets = [target for _, target in connection.uploads]
            self.assertTrue(any('/.staging-' in target and target.endswith('/src/server.js') for target in targets))
            self.assertTrue(any('/.staging-' in target and target.endswith('/src/auth.js') for target in targets))
            self.assertTrue(any('/.staging-' in target and target.endswith('/scripts/registry_mutate.py') for target in targets))
            self.assertIn('/opt/harmony-factory/relay/private/server-key.pem', targets)
            self.assertIn('/opt/harmony-factory/relay/private/server-cert.pem', targets)
            self.assertIn('/opt/harmony-factory/relay/private/relay-state.json', targets)
            self.assertIn('/opt/harmony-factory/relay/private/relay.env', targets)
            self.assertTrue(any('/.staging-' in target and target.endswith('/hm-tunnel.service') for target in targets))
            self.assertFalse(any(target.endswith(('/ca.pem', '/ca-key.pem', '/foreman-pairing.json', '/pairing-code.txt', '/trust.json')) for target in targets))
            self.assertEqual(connection.modes['/opt/harmony-factory/relay/private'], 0o700)
            for target in ('/opt/harmony-factory/relay/private/server-key.pem',
                           '/opt/harmony-factory/relay/private/server-cert.pem',
                           '/opt/harmony-factory/relay/private/relay-state.json',
                           '/opt/harmony-factory/relay/private/relay.env'):
                self.assertEqual(connection.modes[target], 0o600)
            env_lines = connection.remote_files['/opt/harmony-factory/relay/private/relay.env'].decode().splitlines()
            self.assertEqual({line.split('=', 1)[0] for line in env_lines}, {
                'TLS_CERT_FILE', 'TLS_KEY_FILE', 'RELAY_STATE_FILE', 'REG_PORT', 'PROXY_PORT',
            })
            self.assertEqual(len(connection.commands), 2)
            self.assertIn('tls.createSecureContext', connection.commands[0])
            self.assertIn('Registry', connection.commands[0])
            self.assertIn('systemctl restart hm-tunnel', connection.commands[1])
            self.assertIn('runuser -u harmony-relay', connection.commands[1])
            self.assertIn('relay-state.json.lock', connection.commands[1])

    def test_missing_local_pairing_config_fails_before_ssh(self):
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / 'not-created'
            with patch.dict(os.environ, {'RELAY_PAIRING_DIR': str(missing)}), \
                 patch.object(deploy_relay.ssh, 'connect') as connect:
                with self.assertRaisesRegex(ValueError, 'E_CONFIG_AUTH'):
                    deploy_relay.deploy()
                connect.assert_not_called()

    def test_existing_remote_state_is_preserved_and_identity_checked(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = self.fake_bundle(Path(directory))
            connection = Connection()
            existing = {
                'version': 2,
                'credentials': [{'credentialId': 'old', 'tokenHash': 'a' * 64, 'ownerId': 'owner-fixture',
                                 'deviceId': 'device-fixture', 'role': 'foreman', 'revoked': False}],
                'invitations': [],
                'proxy': {'ownerId': 'owner-fixture', 'deviceId': 'device-fixture'},
            }
            existing_bytes = json.dumps(existing).encode()
            state_target = '/opt/harmony-factory/relay/private/relay-state.json'
            cert_target = '/opt/harmony-factory/relay/private/server-cert.pem'
            key_target = '/opt/harmony-factory/relay/private/server-key.pem'
            env_target = '/opt/harmony-factory/relay/private/relay.env'
            connection.remote_files[state_target] = existing_bytes
            connection.remote_files[cert_target] = b'old-matching-cert'
            connection.remote_files[key_target] = bundle['files']['server-key.pem'].read_bytes()
            env = ('TLS_CERT_FILE=' + cert_target + '\nTLS_KEY_FILE=' + key_target +
                   '\nRELAY_STATE_FILE=' + state_target + '\nREG_PORT=9100\nPROXY_PORT=7101\n').encode()
            connection.remote_files[env_target] = env

            def run(client, command, timeout=60):
                connection.commands.append(command)
                if 'node --check' in command:
                    self.assertNotIn('/.staging-', command.split('RELAY_STATE_FILE=')[1].split()[0])
                    return 'RELAY_PREFLIGHT_OK\n', ''
                return 'RELAY_ACTIVATION_OK\n', ''

            with patch.object(deploy_relay, '_load_bundle', return_value=bundle), \
                 patch.object(deploy_relay, '_certificate_fingerprint', return_value='fixture-fingerprint'), \
                 patch.object(deploy_relay.ssh, 'connect', return_value=connection), \
                 patch.object(deploy_relay.ssh, 'run', side_effect=run), \
                 contextlib.redirect_stdout(io.StringIO()):
                deploy_relay.deploy()

            uploaded_state_paths = [target for _, target in connection.uploads if target.endswith('/relay-state.json')]
            self.assertEqual(uploaded_state_paths, [])
            self.assertEqual(connection.remote_files[state_target], existing_bytes)
            self.assertEqual(connection.remote_files[cert_target], b'old-matching-cert')
            self.assertEqual(connection.remote_files[key_target], bundle['files']['server-key.pem'].read_bytes())
            self.assertEqual(connection.remote_files[env_target], env)
            self.assertNotIn(cert_target, [target for _, target in connection.uploads])
            self.assertNotIn(key_target, [target for _, target in connection.uploads])
            self.assertIn('RELAY_STATE_FILE=/opt/harmony-factory/relay/private/relay-state.json', connection.commands[0])

    def test_remote_identity_mismatch_stops_before_upload_and_unit_switch(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = self.fake_bundle(Path(directory))
            connection = Connection()
            connection.remote_files['/opt/harmony-factory/relay/private/relay-state.json'] = json.dumps({
                'version': 2, 'credentials': [], 'invitations': [],
                'proxy': {'ownerId': 'different-owner', 'deviceId': 'different-device'},
            }).encode()
            connection.remote_files['/opt/harmony-factory/relay/private/server-cert.pem'] = b'cert'

            with patch.object(deploy_relay, '_load_bundle', return_value=bundle), \
                 patch.object(deploy_relay, '_certificate_fingerprint', return_value='fixture-fingerprint'), \
                 patch.object(deploy_relay.ssh, 'connect', return_value=connection), \
                 patch.object(deploy_relay.ssh, 'run') as run, \
                 self.assertRaisesRegex(ValueError, 'E_CONFIG_AUTH'):
                deploy_relay.deploy()
            self.assertTrue(connection.closed)
            self.assertEqual(connection.uploads, [])
            run.assert_not_called()

    def test_existing_key_mismatch_or_unsupported_env_never_uploads(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = self.fake_bundle(Path(directory))
            for bad_key in (True, False):
                connection = Connection()
                connection.remote_files[deploy_relay.REMOTE_STATE] = bundle['state_bytes']
                connection.remote_files[deploy_relay.REMOTE_CERT] = b'matching-cert'
                connection.remote_files[deploy_relay.REMOTE_KEY] = b'different-key' if bad_key else bundle['files']['server-key.pem'].read_bytes()
                connection.remote_files[deploy_relay.REMOTE_ENV] = b'RELAY_STATE_FILE=/unexpected/state\n'
                with patch.object(deploy_relay, '_load_bundle', return_value=bundle), \
                     patch.object(deploy_relay, '_certificate_fingerprint', return_value='fixture-fingerprint'), \
                     patch.object(deploy_relay.ssh, 'connect', return_value=connection), \
                     patch.object(deploy_relay.ssh, 'run') as run, \
                     self.assertRaisesRegex(ValueError, 'E_CONFIG_AUTH'):
                    deploy_relay.deploy()
                self.assertEqual(connection.uploads, [])
                run.assert_not_called()

    def test_unconfirmed_activation_keeps_staging_for_recovery(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = self.fake_bundle(Path(directory))
            for response, expected in [('RELAY_ROLLBACK_OK\n', 'E_RELAY_DEPLOY'),
                                       ('', 'E_RELAY_ACTIVATION_UNCERTAIN')]:
                connection = Connection()
                def run(client, command, timeout=60):
                    if 'node --check' in command:
                        return 'RELAY_PREFLIGHT_OK\n', ''
                    return response, ''
                with patch.object(deploy_relay, '_load_bundle', return_value=bundle), \
                     patch.object(deploy_relay.ssh, 'connect', return_value=connection), \
                     patch.object(deploy_relay.ssh, 'run', side_effect=run), \
                     self.assertRaisesRegex(RuntimeError, expected):
                    deploy_relay.deploy()
                staged = [path for path in connection.remote_files if '/.staging-' in path]
                self.assertEqual(bool(staged), expected == 'E_RELAY_ACTIVATION_UNCERTAIN')


if __name__ == '__main__':
    unittest.main()
