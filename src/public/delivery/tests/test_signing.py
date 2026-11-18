import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from harmony_delivery.signing import SigningError, SigningService
from harmony_delivery.profile_check import ProfileError


class SigningTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.workspaces = self.root / 'workspaces'
        self.project = self.workspaces / 'lab'
        (self.project / 'AppScope').mkdir(parents=True)
        (self.project / 'entry/src/main').mkdir(parents=True)
        self._write(self.project / 'AppScope/app.json5', {'app': {'bundleName': 'com.harmonyfactory.backgroundlab'}})
        self._write(self.project / 'entry/src/main/module.json5', {'module': {'requestPermissions': [
            {'name': 'ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM'}]}})
        self.unsigned = {'app': {'signingConfigs': [], 'products': [{'name': 'default'}]}}
        self._write(self.project / 'build-profile.json5', self.unsigned)
        self.home = self.root / 'studio'
        java = self.home / 'jbr' / 'bin' / ('java.exe' if os.name == 'nt' else 'java')
        java.parent.mkdir(parents=True)
        java.write_text('fixture', encoding='utf-8')
        for item in ['tools/hvigor/bin/hvigorw.js', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar']:
            file = self.home / item
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text('fixture', encoding='utf-8')
        self.package = self.root / 'deveco-cli'
        self.package.mkdir()
        self._write(self.package / 'package.json', {'name': '@deveco/deveco-cli', 'version': '1.3.10',
                                                    'bin': {'devecocli': 'bin/cli.js'}})
        (self.package / 'bin').mkdir()
        (self.package / 'bin/cli.js').write_text('', encoding='utf-8')
        self.calls = []
        self.output = b'Current user: PRIVATE_USER\n'
        self.service = SigningService(self.project, self.home, runner=self.runner, package_root=self.package,
                                      workspace_root=self.workspaces, node='node', profile_checker=lambda *a: {})

    def _write(self, path, value):
        path.write_text(json.dumps(value), encoding='utf-8')

    def runner(self, args, **kwargs):
        self.calls.append((args, kwargs))
        return subprocess.CompletedProcess(args, 0, self.output, b'PRIVATE_STDERR')

    def test_auth_status_exit_zero_does_not_mean_login_and_privacy(self):
        self.output = b'Not logged in\n'
        self.assertEqual(self.service.auth_status()['status'], 'logged_out')
        with self.assertRaises(SigningError) as error:
            self.service.prepare()
        self.assertEqual(error.exception.code, 'E_AUTH_REQUIRED')
        self.assertTrue(all(call[0][-2:] == ['auth', 'status'] for call in self.calls))
        self.output = b'Current user: PRIVATE_USER\n'
        self.assertNotIn('PRIVATE_USER', json.dumps(self.service.auth_status()))
        self.output = b'unknown private text'
        with self.assertRaises(SigningError) as error:
            self.service.auth_status()
        self.assertEqual(error.exception.code, 'E_AUTH_UNKNOWN')
        self.assertNotIn('private', json.dumps(error.exception.result()))

    def test_auth_status_allows_only_exact_cli_and_docs_update_notices(self):
        cli = 'New cli version 1.4.0 available, run `devecocli update` to update'
        docs = 'New docs version 2.1.0 available, run `devecocli docs update` to upgrade'
        for status, expected in [('Not logged in', 'logged_out'), ('Current user: SECRET_USER', 'logged_in')]:
            for notices in [cli, docs, cli + '\n' + docs]:
                self.output = (status + '\n\n' + notices + '\n').encode()
                result = self.service.auth_status()
                self.assertEqual(result['status'], expected)
                self.assertNotIn('SECRET_USER', json.dumps(result))
        for output in ['Not logged in\n\nCurrent user: PRIVATE',
                       'Current user: PRIVATE\n\nNot logged in',
                       'Not logged in\n\n' + cli + '\nUNKNOWN',
                       'Not logged in\n\n' + docs + '\n' + cli,
                       'Not logged in\n' + cli]:
            self.output = output.encode()
            with self.assertRaises(SigningError) as error:
                self.service.auth_status()
            self.assertEqual(error.exception.code, 'E_AUTH_UNKNOWN')

    def test_doctor_and_scope_checks(self):
        self.assertEqual(self.service.doctor()['status'], 'ready')
        self.assertEqual(self.calls, [])
        signed = {'app': {'signingConfigs': [{'name': 'existing'}], 'products': [{'name': 'default'}]}}
        self._write(self.project / 'build-profile.json5', signed)
        with self.assertRaises(SigningError):
            self.service.prepare()
        self.assertEqual(self.calls, [])
        self._write(self.project / 'build-profile.json5', self.unsigned)
        self._write(self.project / 'AppScope/app.json5', {'app': {'bundleName': 'com.example.courier'}})
        with self.assertRaises(SigningError):
            self.service.prepare()
        self.assertEqual(self.calls, [])

    def test_fixed_cli_version_and_explicit_login(self):
        result = self.service.login()
        self.assertEqual(result['status'], 'logged_in')
        self.assertEqual(self.calls[0][0][2:], ['auth', 'login', '--no-prompt'])
        self.assertEqual(self.calls[1][0][2:], ['auth', 'status'])
        self.assertEqual(self.calls[0][1]['stdin'], subprocess.DEVNULL)
        self.assertEqual(self.calls[0][1]['env']['DEVECO_SDK_HOME'], str(self.home / 'sdk'))
        self.assertNotIn('DEVECO_CLI_DISABLE_UPDATE', self.calls[0][1]['env'])
        self.assertTrue(self.calls[0][1]['env']['PATH'].startswith(str(self.home / 'jbr' / 'bin') + os.pathsep))
        self._write(self.package / 'package.json', {'name': '@deveco/deveco-cli', 'version': '0.0.1',
                                                    'bin': {'devecocli': 'bin/cli.js'}})
        with self.assertRaises(SigningError) as error:
            self.service.auth_status()
        self.assertEqual(error.exception.code, 'E_SIGNING_TOOL')
        self.assertEqual(len(self.calls), 2)

    def test_studio_uses_its_jbr_before_an_inherited_java_home(self):
        from unittest.mock import patch
        other = self.root / 'other-java'
        java = other / 'bin' / ('java.exe' if os.name == 'nt' else 'java')
        java.parent.mkdir(parents=True)
        java.write_text('fixture', encoding='utf-8')
        with patch.dict(os.environ, {'JAVA_HOME': str(other)}):
            self.service.auth_status()
        env = self.calls[0][1]['env']
        self.assertEqual(env['JAVA_HOME'], str((self.home / 'jbr').resolve()))
        self.assertTrue(env['PATH'].startswith(str(self.home / 'jbr/bin') + os.pathsep))

    def test_prepare_fixed_command_and_check_profile(self):
        profile = self.project / 'generated.p7b'
        checked = []
        events = []
        self.service.on_stage = events.append
        def checker(path, bundle, acls):
            checked.append((path, bundle, acls))
        self.service.profile_checker = checker
        def runner(args, **kwargs):
            self.calls.append((args, kwargs))
            if args[-4:] == ['--product', 'default', '--type', 'debug']:
                profile.write_bytes(b'fixture')
                self._write(self.project / 'build-profile.json5', {'app': {'products': [
                    {'name': 'default', 'signingConfig': 'local'}], 'signingConfigs': [
                    {'name': 'local', 'material': {'profile': 'generated.p7b'}}]}})
            return subprocess.CompletedProcess(args, 0, self.output, b'secret')
        self.service.runner = runner
        result = self.service.prepare()
        self.assertEqual(result['status'], 'prepared')
        self.assertFalse(result['signatureVerified'])
        self.assertEqual(self.calls[-1][0][2:], ['signature', 'generate', '--product', 'default', '--type', 'debug'])
        self.assertNotIn('--force', self.calls[-1][0])
        self.assertEqual(checked[0][2], ['ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM'])
        self.assertNotIn('PRIVATE', json.dumps(result))
        self.assertEqual(events, [{'stage': 'auth_status', 'state': 'started'},
                                  {'stage': 'auth_status', 'state': 'completed'},
                                  {'stage': 'generate', 'state': 'started'},
                                  {'stage': 'generate', 'state': 'completed'},
                                  {'stage': 'profile_check', 'state': 'started'},
                                  {'stage': 'profile_check', 'state': 'completed'}])
        self.assertNotIn('PRIVATE', json.dumps(events))
        self.assertNotIn(str(self.project), json.dumps(events))

    def test_profile_failure_cannot_claim_success(self):
        profile = self.project / 'generated.p7b'
        def runner(args, **kwargs):
            if 'generate' in args:
                profile.write_bytes(b'fixture')
                self._write(self.project / 'build-profile.json5', {'app': {'products': [
                    {'name': 'default', 'signingConfig': 'a'}], 'signingConfigs': [
                    {'name': 'a', 'material': {'profile': 'generated.p7b'}}]}})
            return subprocess.CompletedProcess(args, 0, self.output, b'secret')
        self.service.runner = runner
        for failure in ['E_PROFILE_ACL', 'E_PROFILE_VALIDITY']:
            self._write(self.project / 'build-profile.json5', self.unsigned)
            def checker(*args):
                raise ProfileError(failure, '请检查配置。')
            self.service.profile_checker = checker
            with self.assertRaises(SigningError) as error:
                self.service.prepare()
            self.assertEqual(error.exception.code, failure)

    def test_project_lock_refuses_competition_and_preserves_unknown_lock(self):
        lock = self.project / '.factory-signing.lock'
        lock.write_bytes(b'other-owner')
        with self.assertRaises(SigningError) as error:
            self.service.prepare()
        self.assertEqual(error.exception.code, 'E_SIGNING_LOCKED')
        self.assertEqual(lock.read_bytes(), b'other-owner')
        self.assertEqual(self.calls, [])
        lock.unlink()
        self.output = b'Not logged in'
        with self.assertRaises(SigningError):
            self.service.prepare()
        self.assertFalse(lock.exists())

    def test_json5_and_malformed_config_fail_without_disclosure(self):
        (self.project / 'build-profile.json5').write_text(
            "{app: {signingConfigs: [], products: [{name: 'default',}],}, /* valid JSON5 */}",
            encoding='utf-8')
        self.assertEqual(self.service.doctor()['status'], 'ready')
        (self.project / 'build-profile.json5').write_text('{PRIVATE_SECRET: [', encoding='utf-8')
        with self.assertRaises(SigningError) as error:
            self.service.doctor()
        self.assertEqual(error.exception.code, 'E_SIGNING_PROJECT')
        self.assertNotIn('PRIVATE_SECRET', json.dumps(error.exception.result()))

    def test_reentrant_prepare_is_locked_before_second_cli(self):
        errors = []
        def runner(args, **kwargs):
            self.calls.append((args, kwargs))
            if args[-2:] == ['auth', 'status']:
                try:
                    self.service.prepare()
                except SigningError as error:
                    errors.append(error.code)
            return subprocess.CompletedProcess(args, 0, b'Not logged in', b'')
        self.service.runner = runner
        with self.assertRaises(SigningError):
            self.service.prepare()
        self.assertEqual(errors, ['E_SIGNING_LOCKED'])
        self.assertEqual(len(self.calls), 1)

    def test_signing_timeout_preserves_lock_and_blocks_next_prepare(self):
        events = []
        self.service.on_stage = events.append
        def runner(args, **kwargs):
            self.calls.append((args, kwargs))
            if 'generate' in args:
                raise subprocess.TimeoutExpired(args, 600, output=b'PRIVATE_STDOUT', stderr=b'PRIVATE_STDERR')
            return subprocess.CompletedProcess(args, 0, b'Current user: PRIVATE_USER', b'')
        self.service.runner = runner
        with self.assertRaises(SigningError) as error:
            self.service.prepare()
        self.assertEqual(error.exception.code, 'E_SIGNING_UNCERTAIN')
        self.assertEqual(events[-1], {'stage': 'generate', 'state': 'failed'})
        self.assertTrue((self.project / '.factory-signing.lock').is_file())
        self.assertNotIn('PRIVATE', json.dumps(error.exception.result()))
        with self.assertRaises(SigningError) as error:
            self.service.prepare()
        self.assertEqual(error.exception.code, 'E_SIGNING_LOCKED')
        self.assertEqual(len(self.calls), 2)

    def test_stage_callback_errors_do_not_change_operations(self):
        def broken(_event):
            raise RuntimeError('PRIVATE_CALLBACK_ERROR')
        self.service.on_stage = broken
        self.assertEqual(self.service.doctor()['status'], 'ready')
        self.assertEqual(self.service.auth_status()['status'], 'logged_in')

    def test_auth_timeout_releases_lock(self):
        def runner(args, **kwargs):
            raise subprocess.TimeoutExpired(args, 120, output=b'PRIVATE', stderr=b'PRIVATE')
        self.service.runner = runner
        with self.assertRaises(SigningError) as error:
            self.service.prepare()
        self.assertEqual(error.exception.code, 'E_SIGNING_CLI')
        self.assertFalse((self.project / '.factory-signing.lock').exists())
        self.assertNotIn('PRIVATE', json.dumps(error.exception.result()))


if __name__ == '__main__':
    unittest.main()
