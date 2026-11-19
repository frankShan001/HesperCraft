import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest import mock
from types import SimpleNamespace
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer

spec = importlib.util.spec_from_file_location('first_connect', Path(__file__).parents[1] / 'server.py')
fc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fc)


class FirstConnectTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        fc.save(self.base / 'config.json', {'origin': 'https://node.example', 'hdc': '/opt/hdc'})
        self.calls = []
        self.lease = 'remote-vips = [10.251.77.8]'
        self.udid = 'A' * 64
        self.output = {}
        def runner(args, **kwargs):
            self.calls.append(args)
            if args[0] == '/usr/sbin/swanctl': return 0, self.lease
            suffix = tuple(args[3:])
            if suffix == ('list', 'targets'): return 0, '10.251.77.8:5555'
            if suffix[-3:] == ('shell', 'echo', 'harmony-first-connect-v1'): return 0, 'harmony-first-connect-v1'
            if suffix[-4:] == ('shell', 'bm', 'get', '-u'): return 0, self.udid
            return self.output.get(suffix[-4:], (0, ''))
        self.app = fc.Bootstrap(self.base, self.base, runner)

    def tearDown(self): self.tmp.cleanup()

    def make_artifact(self, bundle=fc.TEST_BUNDLE):
        build = self.base / 'build'; build.mkdir(exist_ok=True)
        hap = build / 'test.hap'; hap.write_bytes(b'test package')
        value = {'bundleName': bundle, 'verified': True, 'path': str(hap),
                 'sha256': hashlib.sha256(hap.read_bytes()).hexdigest(), 'versionCode': 1,
                 'deviceUdIDHash': fc.digest(self.udid.lower())}
        self.app.state.update(udid=self.udid, deviceUdIDHash=fc.digest(self.udid.lower()), target='10.251.77.8:5555')
        fc.save(self.base / 'artifact.json', value)
        return value

    @unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'owner helper requires a Linux root fixture')
    def test_owner_wizard_prepares_once_and_issues_only_after_services_are_ready(self):
        from contextlib import ExitStack
        from unittest.mock import patch
        script = Path(__file__).parents[2] / 'scripts/phone-install.py'
        spec = importlib.util.spec_from_file_location('wizard_install', script)
        wizard = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(wizard)
        owner = self.base/'owner'
        coordinator = self.base/'coordinator'
        coordinator.mkdir()
        host = '8.8.8.8'  # Local fixture only; no network access.
        desc = {'apiBase': 'https://' + host + '/console/api/v1'}
        fc.save(self.base/'acme.json', {'identifier':host})
        fc.save(coordinator/'config.json', {'origin':'https://'+host})
        hdc = self.base/'sdk/default/openharmony/toolchains/hdc'
        java = self.base/'bin/java'
        for file in (hdc, java):
            file.parent.mkdir(parents=True,exist_ok=True)
            file.touch()
        fc.save(self.base/'executor.json', {'javaHome':str(self.base),'sdkHome':str(self.base),'foremanPython':str(java)})
        request = {'descriptor':desc}
        account = {'version':1,'clientId':'test','clientSecret':'test','projectId':'project'}
        services = set()
        with ExitStack() as stack:
            for key, value in [('OWNER',owner),('STATE',coordinator),('ACME',self.base/'acme.json'),('EXECUTOR',self.base/'executor.json')]:
                stack.enter_context(patch.object(wizard,key,value))
            stack.enter_context(patch.object(wizard,'active',side_effect=lambda name:name in services))
            launch = stack.enter_context(patch.object(wizard.subprocess,'run'))
            self.assertEqual(wizard.status({'apiBase':'https://example.test/console/api/v1'})['state'],'network')
            self.assertEqual(wizard.handle('issue',request)['state'],'conflict')
            coordinator.rename(self.base/'prepared')
            self.assertEqual(wizard.handle('status',request)['state'],'available')
            self.assertEqual(wizard.handle('start',request)['state'],'preparing')
            services.add(wizard.UNIT)
            self.assertEqual(wizard.handle('start',request)['state'],'preparing')
            self.assertEqual(launch.call_count,1)
            services.clear()
            services.update(wizard.SERVICES)
            (self.base/'prepared').rename(coordinator)
            fc.save(owner/'result.json',{'state':'ready'})
            self.assertEqual(wizard.handle('status',request),{'state':'ready'})
            invite = wizard.handle('issue',{**request,'account':account})
            self.assertEqual(invite['state'],'issued')
            self.assertEqual(invite,wizard.handle('issue',{**request,'account':account}))
            self.assertEqual(wizard.handle('issue',{**request,'account':{**account,'projectId':'another'}})['state'],'conflict')
            fc.save(coordinator/'state.json',{'installation':'verified'})
            self.assertEqual(wizard.handle('issue',request),{'state':'installed'})

    def test_wizard_invitation_retries_redeem_only_once_and_bind_workshop_artifact(self):
        from unittest.mock import patch
        owner = self.base / 'owner'
        owner.mkdir()
        bundle = 'com.harmonyfactory.courier.n' + 'a' * 16
        self.app.config['bundleName'] = bundle
        fc.save(self.base / 'config.json', self.app.config)
        with patch.object(fc, 'OWNER_DIR', owner):
            invite = fc.issue_invitation(self.base, 1, reuse=True, tickets=owner)
            self.assertEqual(invite, fc.issue_invitation(self.base, 1, reuse=True, tickets=owner))
            token = invite['url'].split('#token=')[1]
            self.app.session(token)
            with self.assertRaisesRegex(ValueError, 'E_INVITATION'):
                self.app.session(token)
            with self.assertRaisesRegex(ValueError, 'E_PHONE_SESSION_ACTIVE'):
                fc.issue_invitation(self.base, 1, reuse=True, tickets=owner)
        self.make_artifact()
        with self.assertRaisesRegex(ValueError, 'E_ARTIFACT_IDENTITY'):
            self.app.artifact()
        self.make_artifact(bundle)
        self.assertEqual(self.app.artifact()['bundleName'], bundle)

    def test_one_time_invitation_and_expiring_private_session(self):
        token = 'a' * 43
        fc.save(self.base / 'invitations.json', {fc.digest(token): {'expires': time.time() + 60, 'used': False}})
        session, _ = self.app.session(token)
        self.assertNotIn(token, (self.base / 'invitations.json').read_text())
        self.assertNotIn(session, (self.base / 'state.json').read_text())
        self.assertTrue(self.app.authenticate(fc.COOKIE + '=' + session))
        with self.assertRaises(ValueError): self.app.session(token)
        self.app.state['sessions'][fc.digest(session)] = time.time() - 1
        self.assertFalse(self.app.authenticate(fc.COOKIE + '=' + session))

    def test_lease_and_ports_are_not_caller_controlled(self):
        self.assertEqual(fc.lease_address(self.lease), '10.251.77.8')
        self.assertIsNone(fc.lease_address('remote-vips = [8.8.8.8]'))
        with self.assertRaises(ValueError): fc.lease_address('remote-vips = [10.251.77.2, 10.251.77.3]')
        for port in (True, '5555', 80, 65536):
            with self.assertRaises(ValueError): self.app.connect(port)
        self.app.connect(5555); self.app.update()
        self.assertTrue(any('10.251.77.8:5555' in call for call in self.calls))
        self.assertTrue(all(call[1:3] == ['-s', '127.0.0.1:18710'] for call in self.calls if call[0] == '/opt/hdc'))

    def test_started_install_never_repeated_and_can_reconcile(self):
        artifact = self.make_artifact()
        self.app.state.update(installation='started', installingArtifact=artifact['sha256'])
        self.app.stage = 'install_ready'
        with self.assertRaises(ValueError): self.app.install()
        self.app.connect(5555)
        self.output[('shell', 'bm', 'dump', '-n', fc.TEST_BUNDLE)[-4:]] = (0, json.dumps({'name': fc.TEST_BUNDLE, 'versionCode': 1}))
        self.app.update()
        self.assertEqual(self.app.state['installation'], 'verified')
        self.assertFalse(any('install' in call for call in self.calls))

    def test_artifact_rejects_production_and_untrusted_path(self):
        self.make_artifact(fc.PUBLIC_BUNDLE)
        with self.assertRaises(ValueError): self.app.artifact()
        value = self.make_artifact()
        value['path'] = str(self.base / 'build' / '..' / 'outside.hap')
        (self.base / 'outside.hap').write_bytes(b'test package')
        fc.save(self.base / 'artifact.json', value)
        with self.assertRaises(ValueError): self.app.artifact()

    def test_inventory_fails_closed(self):
        self.assertIn('com.example.app', fc.package_inventory('bundles:\ncom.example.app\n'))
        self.assertEqual(fc.package_inventory('ID: 100:\n\tcom.example.app\nID: 101:\n\tcom.example.other\n'),
                         {'com.example.app', 'com.example.other'})
        self.assertEqual(fc.package_inventory('ID: 100:\n\tcom.example.123456789\n\tcom.example.app\n'),
                         {'com.example.123456789', 'com.example.app'})
        for text in ('', 'success', 'bundles:\nerror: failed', 'com.example.app'):
            with self.assertRaises(ValueError): fc.package_inventory(text)
        artifact = self.make_artifact()
        self.app.deliver(artifact)
        self.assertEqual(self.app.error['code'], 'E_PACKAGE_INVENTORY')
        self.assertFalse(any('install' in call for call in self.calls))

    def test_delivery_failure_survives_poll_and_restart_until_explicit_reconnect(self):
        artifact = self.make_artifact()
        self.app.connect(5555)
        self.app.deliver(artifact)
        self.assertEqual(self.app.state['deliveryPhase'], 'checking_apps')
        self.app.update()
        self.assertEqual(self.app.stage, 'error')
        self.assertEqual(self.app.error['code'], 'E_PACKAGE_INVENTORY')
        restarted = fc.Bootstrap(self.base, self.base, self.app.run)
        restarted.update()
        self.assertEqual(restarted.error['code'], 'E_PACKAGE_INVENTORY')
        restarted.connect(5555)
        restarted.update()
        self.assertEqual(restarted.stage, 'install_ready')
        self.assertNotIn('deliveryError', restarted.state)
        self.assertFalse(any('install' in call for call in self.calls))

    def test_verified_delivery_survives_restart_without_another_install(self):
        self.make_artifact()
        self.app.state.update(installation='verified', deliveryPhase='verified')
        self.app.persist()
        restarted = fc.Bootstrap(self.base, self.base, self.app.run)
        restarted.update()
        self.assertEqual(restarted.stage, 'verified')
        with self.assertRaises(ValueError): restarted.install()
        self.assertFalse(any('install' in call for call in self.calls))

    def builder_fixture(self, uid=1234, gid=1234):
        project = self.base / 'project'; project.mkdir(exist_ok=True)
        hap = project / 'signed.hap'; hap.write_bytes(b'isolated artifact')
        account = self.base / 'builder-account.json'
        config = {'uid':uid, 'gid':gid, 'agcConfig':str(account), 'nodeBin':'/opt/node/bin',
                  'javaHome':'/opt/java', 'home':str(self.base), 'pythonPath':'/opt/delivery',
                  'project':str(project), 'workspaceRoot':str(self.base), 'privateRoot':str(self.base),
                  'sdkHome':'/opt/sdk', 'python':'/usr/bin/python3'}
        fc.save(self.base / 'build-config.json', config)
        fc.save(self.base / 'agc-seed.json', {'example':'private'})
        self.app.state.update(udid=self.udid, deviceUdIDHash=fc.digest(self.udid.lower()), buildStatus='starting')
        artifact = {'path':str(hap), 'bundleName':fc.TEST_BUNDLE, 'verified':True,
                    'deviceUdIDHash':fc.digest(self.udid.lower()), 'sha256':hashlib.sha256(hap.read_bytes()).hexdigest(),
                    'versionCode':1}
        return config, artifact

    def run_builder(self, artifact, *, fail=False, corrupt_copy=False, verify_ok=True):
        calls = []
        def run(args, **kwargs):
            calls.append((args, kwargs))
            payload = json.loads(kwargs['input'])
            if fail:
                value = {'ok':False, 'code':'E_SIGNING'}
            else:
                value = {'ok':True, 'data':artifact if payload['op'] == 'build' else {}}
            return SimpleNamespace(stdout=json.dumps(value).encode(), returncode=1 if fail else 0)
        def copy_corrupt(source, output): output.write(b'changed during copy')
        copy = mock.patch.object(fc.shutil, 'copyfileobj', side_effect=copy_corrupt) if corrupt_copy else mock.patch.object(fc.shutil, 'copyfileobj', wraps=fc.shutil.copyfileobj)
        verification = mock.patch.object(fc, 'official_verify_fixed', return_value={'versionCode':artifact.get('versionCode', 1)} if verify_ok else None, side_effect=None if verify_ok else ValueError('E_BUILD_VERIFY'))
        with mock.patch.object(fc.os, 'chown', create=True), mock.patch.object(fc.os, 'fchmod', create=True), mock.patch.object(fc.subprocess, 'run', side_effect=run), copy, verification as verifier:
            self.app.prepare_artifact()
        self.verifier = verifier
        return calls

    def test_builder_runs_fixed_module_unprivileged_and_binds_device(self):
        config, artifact = self.builder_fixture()
        calls = self.run_builder(artifact)
        self.assertEqual([json.loads(k['input'])['op'] for _, k in calls[:2]], ['prepare', 'build'])
        self.assertEqual(len(calls), 2)
        for args, kw in calls:
            self.assertEqual(args, ['/usr/bin/python3', '-m', 'harmony_delivery.signing.first_courier'])
            self.assertEqual((kw['user'], kw['group'], kw['extra_groups']), (config['uid'], config['gid'], []))
            self.assertEqual(json.loads(kw['input'])['deviceUdid'], self.udid)
        args = self.verifier.call_args.args
        self.assertEqual(Path(args[0]).parent, self.base / 'build')
        self.assertEqual(args[2], self.udid)
        self.assertEqual(self.app.state['buildStatus'], 'ready')
        self.assertEqual(self.app.artifact()['deviceUdIDHash'], fc.digest(self.udid.lower()))

    def test_builder_rejects_changed_copy_before_verify(self):
        _, artifact = self.builder_fixture()
        calls = self.run_builder(artifact, corrupt_copy=True)
        self.assertEqual(len(calls), 2)
        self.verifier.assert_not_called()
        self.assertEqual(self.app.state['buildError'], 'E_BUILD_ARTIFACT')
        self.assertFalse((self.base / 'artifact.json').exists())

    def test_builder_rejects_failed_frozen_artifact_verification(self):
        _, artifact = self.builder_fixture()
        calls = self.run_builder(artifact, verify_ok=False)
        self.assertEqual(len(calls), 2)
        self.verifier.assert_called_once()
        self.assertEqual(self.app.state['buildError'], 'E_BUILD_VERIFY')
        self.assertFalse((self.base / 'artifact.json').exists())

    @unittest.skipUnless(os.name == 'posix' and hasattr(os, 'geteuid') and os.geteuid() == 0, 'requires root on POSIX to test actual ownership')
    def test_trusted_verifier_rejects_writable_sdk_or_jre_file(self):
        with tempfile.TemporaryDirectory(dir='/root') as name:
            root = Path(name)
            sdk, java = root / 'sdk', root / 'java'
            sdk.mkdir(mode=0o700); java.mkdir(mode=0o700)
            tool = sdk / 'tool.jar'; tool.write_bytes(b'jar'); tool.chmod(0o600)
            executable = java / 'java'; executable.write_bytes(b'java'); executable.chmod(0o700)
            config = {'sdkHome':str(sdk), 'javaHome':str(java)}
            fc.trusted_verifier(config)
            for item in (tool, executable):
                item.chmod(0o622)
                with self.assertRaisesRegex(ValueError, 'E_VERIFIER_TRUST'): fc.trusted_verifier(config)
                item.chmod(0o600)

    def test_builder_rejects_symlinked_parent(self):
        config, artifact = self.builder_fixture()
        project = Path(config['project'])
        subdir = project / 'actual'; subdir.mkdir()
        real = subdir / 'app.hap'; real.write_bytes(b'isolated artifact')
        link = project / 'linked'
        try:
            link.symlink_to(subdir, target_is_directory=True)
        except OSError:
            self.skipTest('directory symlink creation unavailable on this platform')
        artifact['path'] = str(link / 'app.hap')
        calls = self.run_builder(artifact)
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.app.state['buildError'], 'E_BUILD_ARTIFACT')
        self.assertFalse((self.base / 'artifact.json').exists())

    def test_builder_fails_closed_for_root_bad_artifact_and_command_failure(self):
        self.builder_fixture(uid=0)
        calls = self.run_builder({})
        self.assertEqual(calls, [])
        self.assertEqual(self.app.state['buildStatus'], 'failed')
        self.assertFalse((self.base / 'artifact.json').exists())
        config, artifact = self.builder_fixture()
        artifact['bundleName'] = fc.PUBLIC_BUNDLE
        self.run_builder(artifact)
        self.assertEqual(self.app.state['buildStatus'], 'failed')
        self.assertFalse((self.base / 'artifact.json').exists())
        config, artifact = self.builder_fixture()
        self.run_builder(artifact, fail=True)
        self.assertEqual(self.app.state['buildError'], 'E_SIGNING')
        self.assertFalse((self.base / 'artifact.json').exists())

    def test_http_origin_cookie_and_get_never_install(self):
        token = 'b' * 43
        fc.save(self.base / 'invitations.json', {fc.digest(token): {'expires': time.time() + 60, 'used': False}})
        fc.save(self.base / 'state.json', {})
        fc.save(self.base / 'vpn.json', {})
        server = ThreadingHTTPServer(('127.0.0.1', 0), fc.handler(self.app))
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        connection = HTTPConnection('127.0.0.1', server.server_port)
        try:
            body = json.dumps({'token': token})
            connection.request('POST', '/first-connect/api/session', body, {'Host':'node.example', 'Origin':'https://attacker.example', 'Content-Type':'application/json'})
            response = connection.getresponse(); self.assertEqual(response.status, 403); response.read()
            connection.request('POST', '/first-connect/api/session', body, {'Host':'node.example', 'Origin':'https://node.example', 'Content-Type':'application/json'})
            response = connection.getresponse(); self.assertEqual(response.status, 200)
            cookie = response.getheader('Set-Cookie'); response.read()
            self.assertIn('HttpOnly', cookie); self.assertIn('Secure', cookie); self.assertIn('SameSite=Strict', cookie)
            connection.request('GET', '/first-connect/api/install', headers={'Host':'node.example', 'Cookie':cookie.split(';')[0]})
            response = connection.getresponse(); self.assertEqual(response.status, 404); response.read()
            self.assertFalse(any('install' in call for call in self.calls))
        finally:
            connection.close(); server.shutdown(); server.server_close(); thread.join()


if __name__ == '__main__': unittest.main()
