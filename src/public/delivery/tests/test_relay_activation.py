import os
import shutil
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from harmony_delivery import deploy_relay


class RelayActivationTests(unittest.TestCase):
    @unittest.skipIf(os.name == 'nt', 'requires POSIX shell')
    def test_activation_command_is_valid_posix_shell(self):
        command = deploy_relay._activation_command('/tmp/relay-stage-fixture')
        result = subprocess.run(['/bin/sh', '-n'], input=command, text=True, capture_output=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_environment_must_preserve_paths_and_unprivileged_ports(self):
        env = (f'TLS_CERT_FILE={deploy_relay.REMOTE_CERT}\nTLS_KEY_FILE={deploy_relay.REMOTE_KEY}\n'
               f'RELAY_STATE_FILE={deploy_relay.REMOTE_STATE}\nREG_PORT=9100\nPROXY_PORT=7101\n').encode()
        deploy_relay._validate_existing_env(env)
        for invalid in (env.replace(b'REG_PORT=9100', b'REG_PORT=443'),
                        env.replace(deploy_relay.REMOTE_STATE.encode(), b'/tmp/other'),
                        env + b'REG_PORT=9101\n'):
            with self.assertRaisesRegex(ValueError, 'E_CONFIG_AUTH'):
                deploy_relay._validate_existing_env(invalid)

    @unittest.skipIf(os.name == 'nt', 'requires POSIX shell')
    def test_failed_restart_restores_prior_unit_and_code(self):
        with tempfile.TemporaryDirectory(prefix='relay-activation-test-') as directory:
            root = Path(directory); relay = root / 'relay'; private = relay / 'private'
            source = relay / 'src'; scripts = relay / 'scripts'; stage = relay / '.staging-test'; bins = root / 'bin'
            for item in (private, source, scripts, stage / 'src', stage / 'scripts', bins): item.mkdir(parents=True, exist_ok=True)
            unit = root / 'hm-tunnel.service'
            files = [(source / 'server.js', stage / 'src/server.js'), (source / 'auth.js', stage / 'src/auth.js'),
                     (scripts / 'registry_mutate.py', stage / 'scripts/registry_mutate.py'), (unit, stage / 'hm-tunnel.service')]
            for old, new in files: old.write_text('previous'); new.write_text('candidate')
            for name in ('relay-state.json', 'server-cert.pem', 'server-key.pem', 'relay.env'):
                (private / name).write_text('fixture')
            private.chmod(0o751)
            for name in ('relay-state.json', 'server-cert.pem', 'server-key.pem', 'relay.env'):
                (private / name).chmod(0o644)
            metadata_paths = [private, *(private / name for name in
                              ('relay-state.json', 'server-cert.pem', 'server-key.pem', 'relay.env')),
                              relay, source, scripts]
            def metadata():
                return [(p.stat().st_uid, p.stat().st_gid, p.stat().st_mode & 0o7777) for p in metadata_paths]
            before_metadata = metadata()
            def stub(name, body):
                target = bins / name; target.write_text('#!/bin/sh\n' + body + '\n'); target.chmod(0o755)
            stub('getent', 'if [ "$1" = group ]; then echo "harmony-relay:x:1234:"; else echo "harmony-relay:x:1234:1234::/:/bin/false"; fi')
            stub('id', 'case "$1" in -u) echo 1234;; -gn) echo harmony-relay;; -G) echo 1234;; esac')
            stub('chown', 'exit 0')
            stub('chmod', 'if [ "${FIXTURE_FAIL_CHMOD:-0}" = 1 ] && [ "$1" = 0600 ] && '
                 '[ ! -e "$FIXTURE_CHMOD_MARKER" ]; then touch "$FIXTURE_CHMOD_MARKER"; exit 1; fi\n'
                 'exec /bin/chmod "$@"')
            stub('runuser', 'exit 0')
            stub('install', 'cp "$7" "$8"')
            stub('timeout', 'shift; exec "$@"')
            stub('systemctl', 'echo "$1" >> "$FIXTURE_LOG"\nif [ "$1" = restart ] && [ ! -e "$FIXTURE_FAIL_MARKER" ]; then touch "$FIXTURE_FAIL_MARKER"; exit 1; fi\nexit 0')
            values = {'REMOTE_ROOT': str(relay), 'REMOTE_PRIVATE': str(private), 'REMOTE_SRC': str(source),
                      'REMOTE_SCRIPTS': str(scripts), 'REMOTE_STATE': str(private / 'relay-state.json'),
                      'REMOTE_CERT': str(private / 'server-cert.pem'), 'REMOTE_KEY': str(private / 'server-key.pem'),
                      'REMOTE_ENV': str(private / 'relay.env'), 'REMOTE_UNIT': str(unit), 'NODE': '/usr/bin/true'}
            with patch.multiple(deploy_relay, **values):
                command = deploy_relay._activation_command(str(stage)).replace('/usr/sbin/runuser', 'runuser')
            env = dict(os.environ, PATH=str(bins) + os.pathsep + os.environ.get('PATH', ''),
                       FIXTURE_LOG=str(root / 'systemctl.log'), FIXTURE_FAIL_MARKER=str(root / 'restart-failed'),
                       FIXTURE_CHMOD_MARKER=str(root / 'chmod-failed'))
            early_env = dict(env, FIXTURE_FAIL_CHMOD='1')
            result = subprocess.run(['/bin/sh'], input=command, text=True, capture_output=True, env=early_env, check=False)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('RELAY_ROLLBACK_OK', result.stdout, result.stderr)
            self.assertEqual(metadata(), before_metadata)
            self.assertFalse((private / 'relay-state.json.lock').exists())
            shutil.rmtree(stage / 'rollback')
            result = subprocess.run(['/bin/sh'], input=command, text=True, capture_output=True, env=env, check=False)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('RELAY_ROLLBACK_OK', result.stdout)
            self.assertEqual(metadata(), before_metadata)
            self.assertEqual((root / 'systemctl.log').read_text().splitlines().count('restart'), 2)
            for old, _ in files: self.assertEqual(old.read_text(), 'previous')
            self.assertFalse((private / 'relay-state.json.lock').exists())
            shutil.rmtree(stage / 'rollback')
            result = subprocess.run(['/bin/sh'], input=command, text=True, capture_output=True, env=env, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('RELAY_ACTIVATION_OK', result.stdout)
            for old, _ in files: self.assertEqual(old.read_text(), 'candidate')
            self.assertFalse((private / 'relay-state.json.lock').exists())


if __name__ == '__main__':
    unittest.main()
