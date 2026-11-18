import importlib.util
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'bootstrap-node.py'


def load():
    spec = importlib.util.spec_from_file_location('bootstrap_node', SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'root-owned isolated Linux fixture required')
class BootstrapDependencyTests(unittest.TestCase):
    def test_private_origin_and_legacy_configuration_migration(self):
        m = load()
        public, private = m.normalize_origins('https://example.test:443')
        self.assertEqual(public, 'https://example.test')
        self.assertEqual(private, 'https://example.test:9443')
        self.assertEqual(m.normalize_origins('https://[2001:db8::1]')[1], 'https://[2001:db8::1]:9443')
        for origin, browser in [('http://example.test', None), ('https://example.test/path', None),
                                ('https://user@example.test', None), ('https://example.test', 'https://example.test:443')]:
            with self.assertRaises(ValueError): m.normalize_origins(origin,browser)
        args=SimpleNamespace(origin=public,browser_origin=private,mobile_port=8766)
        before={'schema':1,'host':'127.0.0.1','port':8765,'origin':public,'preserved':'yes'}
        after, changed=m.merged_control_config(before,args,Path('/opt/node/bin/node'))
        self.assertTrue(changed)
        self.assertNotIn('browserOrigin',before)
        self.assertEqual(after['browserOrigin'],private)
        self.assertEqual(after['mobilePort'],8766)
        self.assertEqual(after['artifactRoot'],'/var/lib/harmony-node/packages')
        self.assertEqual(after['preserved'],'yes')
        self.assertFalse(m.merged_control_config(after,args,Path('/opt/node/bin/node'))[1])
        with self.assertRaises(ValueError):
            m.merged_control_config({**after,'mobilePort':9000},args,Path('/opt/node/bin/node'))
        public_snippet,private_snippet=m.nginx_snippets(8766)
        self.assertIn('127.0.0.1:8766',public_snippet)
        self.assertIn('127.0.0.1:8765',private_snippet)
        self.assertIn('proxy_set_header Host $http_host;',private_snippet)
        self.assertIn('proxy_set_header Host $http_host;',public_snippet)
        self.assertIn('location ^~ /console/api/v1/packages/',public_snippet)
        self.assertIn('proxy_buffering off;',public_snippet)
        self.assertNotIn('location ^~ /console/api/v1/packages/',private_snippet)

    def test_foreman_environment_configures_java_and_public_catalog(self):
        m=load();args=SimpleNamespace(sdk_home='/opt/sdk',java_home='/opt/jdk')
        env=m.foreman_environment(args,Path('/opt/node/bin/node'))
        values=dict(line.split('=',1) for line in env.splitlines())
        self.assertEqual(values['FACTORY_CATALOG_URL'],
                         'https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/apps/catalog.json')
        self.assertEqual(values['JAVA_HOME'],'/opt/jdk')
        self.assertIn('/opt/jdk/bin',values['PATH'].split(':'))
        self.assertIn('/opt/node/bin',values['PATH'].split(':'))

    def test_executor_config_binds_distinct_service_identities(self):
        m=load()
        ids={'harmony-control':1001,'harmony-foreman':1002,'harmony-tools':1003,'harmony-ai':1004}
        def user(name): return SimpleNamespace(pw_uid=ids[name])
        def group(name): return SimpleNamespace(gr_gid=ids[name])
        args=SimpleNamespace(sdk_home='/opt/sdk',java_home='/opt/jdk')
        with patch.object(m.pwd,'getpwnam',side_effect=user),patch.object(m.grp,'getgrnam',side_effect=group):
            config=m.build_helper_config(Path('/opt/node/bin/node'),args)
        self.assertEqual(config['controlUid'],1001)
        self.assertEqual(config['foremanUid'],1002)
        self.assertEqual(config['foremanHome'],'/var/lib/harmony-node/foreman-home')
        self.assertEqual(config['sdkHome'],'/opt/sdk')
        self.assertEqual(config['javaHome'],'/opt/jdk')
        self.assertEqual(config['signingAuthDir'],'/var/lib/harmony-node/foreman-home/signing-authorization')

    def test_center_paths_are_rejected_and_siblings_remain_valid(self):
        m = load()
        for path in ('/opt/harmony-center/runtime', '/etc/harmony-center/config.json',
                     '/var/lib/harmony-center/data', '/var/lib/harmony-center-acme/challenge'):
            with self.assertRaisesRegex(ValueError, 'Public center paths'):
                m.reject_center_path(path)
        self.assertEqual(m.reject_center_path('/opt/harmony-center-other/node'), Path('/opt/harmony-center-other/node'))
        with self.assertRaisesRegex(ValueError, 'Public center paths'):
            m.runtime_node('/opt/harmony-center/runtime')
        with self.assertRaisesRegex(ValueError, 'Public center paths'):
            m.sdk_check('/opt/harmony-center/sdk', '/opt/java')

    def test_sdk_component_symlink_to_center_is_rejected(self):
        m=load()
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);center=root/'center';sdk=root/'sdk';java=root/'jdk'
            executable=center/'bin/java';executable.parent.mkdir(parents=True);executable.write_text('fixture')
            (java/'bin').mkdir(parents=True);(java/'bin/java').symlink_to(executable)
            for name in ('hvigor/bin/hvigorw.js','sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar',
                         'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar'):
                file=sdk/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_text('fixture')
            with patch.object(m,'CENTER_PATHS',(center,)):
                with self.assertRaisesRegex(ValueError,'Public center paths'):
                    m.sdk_check(str(sdk),str(java))

    def test_units_mask_center_directories_and_limit_resources(self):
        m = load()
        control, foreman = m.service_units(Path('/opt/node/bin/node'))
        for unit in (control, foreman):
            self.assertIn('InaccessiblePaths=-/opt/harmony-center -/etc/harmony-center -/var/lib/harmony-center', unit)
            self.assertIn('CPUQuota=', unit)
            self.assertIn('MemoryHigh=', unit)
            self.assertIn('MemoryMax=', unit)
            self.assertIn('TasksMax=', unit)
            self.assertIn('ExecStart=/opt/node/bin/node ', unit)
        control_rw=next(line for line in control.splitlines() if line.startswith('ReadWritePaths='))
        self.assertIn('/var/lib/harmony-node/offline-cli-work',control_rw)
        self.assertIn('/var/lib/harmony-node/ai-tool-homes',control_rw)
        self.assertIn('/var/lib/harmony-node/relay-enrollment',control_rw)
        self.assertIn('/opt/harmony-factory/relay',control_rw)
        self.assertIn('/var/lib/containers /run/containers /run/libpod',control_rw)
        self.assertNotIn('-/var/lib/containers',control_rw)
        self.assertIn('After=network.target systemd-tmpfiles-setup.service',control)
        self.assertIn('SupplementaryGroups=harmony-packages',control)
        self.assertIn('ReadOnlyPaths=/var/lib/harmony-node/packages',control)
        self.assertIn('/var/lib/harmony-node/packages',foreman)
        self.assertEqual(m.podman_tmpfiles(),b'd /run/containers :0755 :root :root -\nd /run/libpod :0755 :root :root -\n')
        self.assertNotIn('/var/lib/harmony-node/offline-cli ',control_rw)
        self.assertNotIn('/var/lib/harmony-node/offline-cli-work',foreman)
        self.assertIn('MemoryHigh=1024M', control)
        self.assertIn('MemoryMax=1280M', control)
        self.assertIn('MemoryMax=1024M', foreman)

    def test_offline_cli_work_is_root_private_and_rejects_conflicts(self):
        m=load()
        with tempfile.TemporaryDirectory() as tmp:
            target=Path(tmp)/'work'
            m.ensure_offline_cli_work(target)
            self.assertEqual(target.stat().st_uid,0)
            self.assertEqual(target.stat().st_gid,0)
            self.assertEqual(target.stat().st_mode & 0o777,0o700)
            m.ensure_offline_cli_work(target)
            target.chmod(0o755)
            with self.assertRaisesRegex(ValueError,'ownership or mode differs'):
                m.ensure_offline_cli_work(target)
            self.assertEqual(target.stat().st_mode & 0o777,0o755)

    def test_root_owned_service_write_directories_are_private_and_conflicts_preserved(self):
        m=load()
        with tempfile.TemporaryDirectory() as tmp:
            for name,mode in (('ai-tool-homes',0o700),('relay-enrollment',0o700),('relay',0o755)):
                target=Path(tmp)/name;m.ensure_root_directory(target,mode)
                self.assertEqual(target.stat().st_uid,0);self.assertEqual(target.stat().st_gid,0)
                self.assertEqual(target.stat().st_mode & 0o777,mode)
                m.ensure_root_directory(target,mode)
                target.chmod(0o777)
                with self.assertRaisesRegex(ValueError,'ownership or mode differs'):m.ensure_root_directory(target,mode)
                self.assertEqual(target.stat().st_mode & 0o777,0o777)

    def test_podman_parents_preserve_safe_existing_modes_and_reject_unsafe(self):
        m=load()
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(m,'check_root_controlled_parents',return_value=None):
                for index,mode in enumerate((0o700,0o755)):
                    path=Path(tmp)/str(index);path.mkdir(mode=mode);path.chmod(mode)
                    m.ensure_safe_root_parent(path)
                    self.assertEqual(path.stat().st_mode & 0o777,mode)
                created=Path(tmp)/'new';m.ensure_safe_root_parent(created)
                self.assertEqual(created.stat().st_uid,0);self.assertEqual(created.stat().st_mode & 0o777,0o755)
                unsafe=Path(tmp)/'unsafe';unsafe.mkdir();unsafe.chmod(0o777)
                with self.assertRaisesRegex(ValueError,'not root controlled'):m.ensure_safe_root_parent(unsafe)
                self.assertEqual(unsafe.stat().st_mode & 0o777,0o777)
                linked=Path(tmp)/'link';linked.symlink_to(created,target_is_directory=True)
                with self.assertRaises(ValueError):m.ensure_safe_root_parent(linked)

    def test_internal_link_and_external_link(self):
        m = load()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'stage'
            executable = root / 'node_modules/pkg/cli.js'
            executable.parent.mkdir(parents=True)
            executable.write_text('cli')
            bin_dir = root / 'node_modules/.bin'
            bin_dir.mkdir()
            (bin_dir / 'cli').symlink_to('../pkg/cli.js')
            m.seal_dependency_tree(root)
            self.assertEqual(m.dependency_tree(root)['node_modules/.bin/cli'], ('link', '../pkg/cli.js'))
            (bin_dir / 'bad').symlink_to('/etc/passwd')
            with self.assertRaisesRegex(ValueError, 'escapes'):
                m.seal_dependency_tree(root)

    def test_python_dependencies_use_only_private_foreman_home_and_offline_wheels(self):
        m=load()
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);repo=base/'repo';(repo/'local').mkdir(parents=True)
            (repo/'src/public/control-plane/scripts').mkdir(parents=True)
            (repo/'src/public/control-plane/scripts/requirements-linux.lock').write_text('json5==0.17.3\n')
            home=base/'foreman-home';home.mkdir();wheels=base/'wheels';wheels.mkdir()
            calls=[]
            def fake_run(*args):
                calls.append(args)
                if 'venv' in args:
                    python=repo/'local/venv/bin/python3';python.parent.mkdir(parents=True);python.write_text('fixture')
            with patch.object(m,'ROOT',repo),patch.object(m,'FOREMAN_HOME',home),patch.object(m,'run',side_effect=fake_run):
                m.install_python_dependencies(wheels)
            self.assertEqual(len(calls),3)
            self.assertTrue(all('runuser'==call[0] and 'harmony-foreman' in call for call in calls))
            self.assertTrue(all('-i' in call and f'HOME={home}' in call and 'PIP_CONFIG_FILE=/dev/null' in call and 'PIP_NO_CACHE_DIR=1' in call for call in calls))
            self.assertTrue(any('--no-index' in call and f'--find-links={wheels}' in call for call in calls))
            self.assertTrue(all('npm' not in ' '.join(map(str,call)) and 'deveco' not in ' '.join(map(str,call)) for call in calls))

    def test_dependency_inputs_do_not_require_npm_cache_for_python(self):
        m=load()
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);wheels=base/'wheels';wheels.mkdir();cache=base/'npm';cache.mkdir();npm=base/'npm-cli.js';npm.write_text('fixture')
            args=SimpleNamespace(install_dependencies=True,wheelhouse=str(wheels),install_lab_signing_cli=False,npm_cache=None)
            with patch.object(m,'npm_cli',side_effect=AssertionError('Python-only path must not request npm')):
                result=m.dependency_inputs(args,base/'node')
            self.assertEqual(result['wheelhouse'],wheels)
            self.assertIsNone(result['labCache'])
            for changed in ({'install_dependencies':False},{'wheelhouse':None},{'npm_cache':str(cache)}):
                with self.assertRaises(ValueError):m.dependency_inputs(SimpleNamespace(**{**vars(args),**changed}),base/'node')
            lab=SimpleNamespace(install_dependencies=False,wheelhouse=None,install_lab_signing_cli=True,npm_cache=str(cache))
            with patch.object(m,'npm_cli',return_value=npm):
                result=m.dependency_inputs(lab,base/'node')
            self.assertIsNone(result['wheelhouse'])
            self.assertEqual(result['labCache'],cache)
            self.assertEqual(result['labNpm'],npm)

    def test_offline_prefix_rerun_and_conflict(self):
        m = load()
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = base / 'repo'
            delivery = repo / 'src/public/delivery'
            delivery.mkdir(parents=True)
            (delivery/'package.json').write_text('{}')
            (delivery/'package-lock.json').write_text('{}')
            prefix = base/'opt/deveco-cli-1.3.10'
            prefix.parent.mkdir()
            calls = []
            def fake_run(*args):
                calls.append(args)
                if 'ci' in args:
                    self.assertIn('--offline', args)
                    self.assertIn('--ignore-scripts', args)
                    stage = Path(args[args.index('--prefix') + 1])
                    package = stage/'node_modules/@deveco/deveco-cli'
                    package.mkdir(parents=True)
                    (package/'package.json').write_text('{"version":"1.3.10"}')
                    (package/'cli.js').write_text('fixture')
                    bin_dir = stage/'node_modules/.bin'
                    bin_dir.mkdir()
                    (bin_dir/'deveco').symlink_to('../@deveco/deveco-cli/cli.js')
            with patch.object(m, 'ROOT', repo), patch.object(m, 'DEV_CLI_PREFIX', prefix), \
                 patch.object(m, 'TOOLS', base), patch.object(m, 'run', side_effect=fake_run), \
                 patch.object(m, 'check_root_controlled_parents'), \
                 patch.object(m.pwd, 'getpwnam', return_value=type('U', (), {'pw_uid': 0})()), \
                 patch.object(m.grp, 'getgrnam', return_value=type('G', (), {'gr_gid': 0})()):
                m.install_lab_signing_cli(base, base/'npm-cli.js', base/'node')
                m.install_lab_signing_cli(base, base/'npm-cli.js', base/'node')
                npm_calls=[call for call in calls if 'ci' in call]
                self.assertTrue(all('-i' in call and 'npm_config_userconfig=/dev/null' in call and 'npm_config_globalconfig=/dev/null' in call for call in npm_calls))
                self.assertTrue((prefix/'node_modules/.bin/deveco').is_symlink())
                self.assertFalse((delivery/'node_modules').exists())
                (prefix/'node_modules/@deveco/deveco-cli/cli.js').write_text('changed')
                with self.assertRaisesRegex(ValueError, 'differs'):
                    m.install_lab_signing_cli(base, base/'npm-cli.js', base/'node')
                self.assertEqual((prefix/'node_modules/@deveco/deveco-cli/cli.js').read_text(), 'changed')


if __name__ == '__main__': unittest.main()
