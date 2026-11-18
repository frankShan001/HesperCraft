"""No-service upgrade safeguards, run with python3 -m unittest test_upgrade_node.py."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1]/'scripts/upgrade-node.py'
spec = importlib.util.spec_from_file_location('upgrade_node',SCRIPT)
upgrade = importlib.util.module_from_spec(spec)
if os.name == 'posix':
    spec.loader.exec_module(upgrade)


@unittest.skipUnless(os.name == 'posix', 'Linux installation and ownership semantics required')
class UpgradeTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='harmony-upgrade-test-')
        self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name)
        self.root=self.base/'node'
        self.releases=self.base/'node-releases'
        (self.root/'src').mkdir(parents=True)
        (self.root/'docs').mkdir()
        (self.root/'local').mkdir(mode=0o700)
        (self.root/'local'/'owner-secret').write_text('preserve')
        self.old={'src/module.js':b'old source','docs/guide.md':b'old guide'}
        self.new={'src/module.js':b'new source','docs/guide.md':b'new guide'}
        self.worker=self.base/'worker';self.worker.mkdir(mode=0o755)
        for name in ('remote_worker.js','remote_artifacts.js','remote_identity.js','remote_inspect.js','source-review.js','app-details.js','index.js'):
            key='src/public/catalog/src/'+name;self.old[key]=('old '+name).encode();self.new[key]=('new '+name).encode()
            (self.worker/name).write_bytes(self.old[key]);(self.worker/name).chmod(0o644)
        for name in ('remote_archive.js',): self.new['src/public/catalog/src/'+name]=b'new archive'
        for name,body in self.old.items():
            file=self.root/name
            file.parent.mkdir(parents=True,exist_ok=True)
            file.write_bytes(body)
            file.chmod(0o644)
        self.patches=[mock.patch.object(upgrade,'ROOT',self.root),
                      mock.patch.object(upgrade,'RELEASES',self.releases),
                      mock.patch.object(upgrade,'CONTROL_STATE',self.base/'state.json'),
                      mock.patch.object(upgrade,'SANDBOX_WORKER',self.worker),
                      mock.patch.object(upgrade,'FOREMAN_ENV',self.base/'missing.env'),
                      mock.patch.object(upgrade,'HELPER_CONFIG',self.base/'executor.json')]
        for patch in self.patches: patch.start();self.addCleanup(patch.stop)
        def install_worker(entries):
            self.worker.mkdir(mode=0o755)
            for key,body in entries.items():
                if key.startswith('harmony-node/src/public/catalog/src/'):
                    (self.worker/Path(key).name).write_bytes(body)
        self.worker_installer=mock.patch.object(upgrade.bootstrap,'install_sandbox_worker',side_effect=install_worker)
        self.worker_installer.start();self.addCleanup(self.worker_installer.stop)
        (self.base/'state.json').write_text(json.dumps({'jobs':[]}))
        self.old_manifest={'sourceSHA':'a'*64}
        self.new_manifest={'sourceSHA':'b'*64}

    def test_tampered_old_source_is_rejected_before_stop(self):
        (self.root/'src/module.js').write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError,'differs from old archive'):
            upgrade.validate_installed(self.old)
        self.assertEqual((self.root/'local/owner-secret').read_text(),'preserve')

    def test_unmanaged_source_file_is_rejected(self):
        (self.root/'src/unmanaged.js').write_bytes(b'unknown')
        with self.assertRaisesRegex(ValueError,'Unmanaged source file'):
            upgrade.validate_installed(self.old)
        self.assertEqual((self.root/'src/unmanaged.js').read_bytes(),b'unknown')

    def test_worker_baseline_rejects_tampering_and_missing_old_package_file(self):
        upgrade.validate_worker_baseline(self.old)
        target=self.worker/'remote_worker.js';target.write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError,'worker differs'):
            upgrade.validate_worker_baseline(self.old)
        target.write_bytes(self.old['src/public/catalog/src/remote_worker.js'])
        old=dict(self.old);del old['src/public/catalog/src/remote_worker.js']
        with self.assertRaisesRegex(ValueError,'lacks a verifiable'):
            upgrade.validate_worker_baseline(old)

    def test_upgrade_refuses_old_single_listener_config_before_service_action(self):
        config=self.base/'config.json'
        config.write_text(json.dumps({'schema':1,'host':'127.0.0.1','port':8765,'origin':'https://example.test'}))
        with mock.patch.object(upgrade,'is_active') as active:
            with self.assertRaisesRegex(ValueError, 'browserOrigin and mobilePort'):
                upgrade.idle()
            active.assert_not_called()

    def test_helper_identity_must_match_both_service_accounts(self):
        from types import SimpleNamespace
        file=self.base/'executor.json'
        file.write_text(json.dumps({'foremanUid':1002}));file.chmod(0o600)
        def account(name): return SimpleNamespace(pw_uid={'harmony-control':1001,'harmony-foreman':1002}[name])
        with mock.patch.object(upgrade.pwd,'getpwnam',side_effect=account):
            with self.assertRaisesRegex(ValueError,'controlUid and foremanUid'):
                upgrade.checked_helper_identity()
            file.write_text(json.dumps({'controlUid':1001,'foremanUid':1002}))
            upgrade.checked_helper_identity()
            file.chmod(0o644)
            with self.assertRaisesRegex(ValueError,'unsafe ownership or mode'):
                upgrade.checked_helper_identity()

    def test_health_checks_both_listeners_and_rejects_public_host_on_private(self):
        config=self.base/'config.json'
        config.write_text(json.dumps({'schema':1,'host':'127.0.0.1','port':8765,
            'origin':'https://example.test','browserOrigin':'https://example.test:9443','mobilePort':8766}))
        calls=[]
        class Response:
            def __init__(self,status): self.status=status
            def __enter__(self): return self
            def __exit__(self,*args): pass
        def open_url(request,timeout):
            calls.append((request.full_url,request.get_header('Host')))
            if ':8765/' in request.full_url:
                return Response(200 if request.get_header('Host')=='example.test:9443' else 403)
            return Response(404 if request.full_url.endswith('/session') else 200)
        with mock.patch.object(upgrade,'is_active',return_value=True), \
             mock.patch.object(upgrade.urllib.request,'urlopen',side_effect=open_url):
            self.assertTrue(upgrade.healthy(timeout=1))
        self.assertEqual(calls,[('http://127.0.0.1:8765/console/','example.test:9443'),
            ('http://127.0.0.1:8766/console/','example.test'),
            ('http://127.0.0.1:8765/console/','example.test'),
            ('http://127.0.0.1:8766/console/api/v1/session','example.test')])

    def test_new_package_rejects_center_admin_files(self):
        with self.assertRaisesRegex(ValueError, 'private center'):
            upgrade.validate_new_boundaries({'src/private/center/src/server.js': b'private'})
        with self.assertRaisesRegex(ValueError, 'center-only'):
            upgrade.validate_new_boundaries({'src/public/catalog/src/server.js': b'admin'})
        with self.assertRaisesRegex(ValueError, 'center-only'):
            upgrade.validate_new_boundaries({'src/public/catalog/web/admin/index.html': b'admin'})
        with self.assertRaisesRegex(ValueError, 'center-only'):
            upgrade.validate_new_boundaries({'src/public/catalog/package.json': b'metadata'})
        upgrade.validate_new_boundaries({'src/public/catalog/src/index.js': b'client',
                                         'src/public/catalog/src/remote.js': b'bridge'})
        upgrade.validate_new_boundaries({
            'src/public/catalog/sandbox/'+name: b'personal build recipe'
            for name in ('Dockerfile','build','fixture-check.sh','README.md')})
        with self.assertRaisesRegex(ValueError, 'center-only'):
            upgrade.validate_new_boundaries({'src/public/catalog/sandbox/admin.js': b'not allowed'})

    def test_pruned_catalog_upgrade_keeps_private_and_old_snapshot(self):
        old_center='src/public/catalog/src/server.js'
        old_client='src/public/catalog/src/index.js'
        for name, body in ((old_center,b'old admin'),(old_client,b'old client')):
            target=self.root/name;target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(body);target.chmod(0o644);self.old[name]=body
        self.new[old_client]=b'new client'
        (self.worker/'index.js').write_bytes(b'old client')
        calls=[]
        with mock.patch.object(upgrade,'idle',lambda:None), \
             mock.patch.object(upgrade,'is_active',lambda unit:False), \
             mock.patch.object(upgrade,'service',lambda action,unit=upgrade.SERVICE:calls.append(action)), \
             mock.patch.object(upgrade,'healthy',return_value=True):
            upgrade.upgrade(self.old,self.new,self.old_manifest,self.new_manifest,True)
        self.assertFalse((self.root/old_center).exists())
        self.assertEqual((self.root/old_client).read_bytes(),b'new client')
        self.assertEqual((self.releases/('a'*64)/old_center).read_bytes(),b'old admin')
        self.assertEqual((self.releases/('a'*64)/'worker'/'remote_worker.js').read_bytes(),b'old remote_worker.js')
        self.assertEqual((self.worker/'remote_worker.js').read_bytes(),b'new remote_worker.js')
        self.assertEqual((self.root/'local/owner-secret').read_text(),'preserve')
        self.assertEqual(calls,['stop','start'])

    def test_failed_health_restores_old_source_and_private_local(self):
        calls=[]
        with mock.patch.object(upgrade,'idle',lambda:None), \
             mock.patch.object(upgrade,'is_active',lambda unit:False), \
             mock.patch.object(upgrade,'service',lambda action,unit=upgrade.SERVICE:calls.append(action)), \
             mock.patch.object(upgrade,'healthy',side_effect=[False,True]):
            with self.assertRaisesRegex(ValueError,'old source/service were restored'):
                upgrade.upgrade(self.old,self.new,self.old_manifest,self.new_manifest,True)
        self.assertEqual((self.root/'src/module.js').read_bytes(),b'old source')
        self.assertEqual((self.root/'docs/guide.md').read_bytes(),b'old guide')
        self.assertEqual((self.worker/'remote_worker.js').read_bytes(),b'old remote_worker.js')
        self.assertEqual((self.root/'local/owner-secret').read_text(),'preserve')
        self.assertEqual(calls,['stop','start','stop','start'])


if __name__=='__main__':
    unittest.main()
