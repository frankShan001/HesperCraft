import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('host_prerequisites', Path(__file__).resolve().parents[1] / 'scripts/host-prerequisites.py')
subject = importlib.util.module_from_spec(spec)
spec.loader.exec_module(subject)

class HostPrerequisiteTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name); self.release = self.root / 'os-release'
        self.release.write_text('ID=ubuntu\nVERSION_ID="24.04"\n', encoding='utf8')
        self.marker = self.root / 'existing'; self.calls = []; self.installed = set()
    def run_fake(self, argv, **kwargs):
        self.calls.append((argv, kwargs))
        if argv[0].endswith('dpkg-query'):
            return subprocess.CompletedProcess(argv, 0 if argv[-1] in self.installed else 1,
                                               'ii ' if argv[-1] in self.installed else '', '')
        if argv[1] == 'install': self.installed.update(argv[4:])
        return subprocess.CompletedProcess(argv, 0, '', '')
    def prepare(self, **kw):
        return subject.prepare(os_release=self.release, platform='linux', geteuid=lambda:0,
                               markers=(self.marker,), run=self.run_fake, **kw)
    def test_default_is_read_only_and_offline(self):
        value = self.prepare(); self.assertEqual(value['code'], 'E_HOST_DEPENDENCIES')
        self.assertEqual(value['missing'], ['sudo','python3-venv','libgl1','acl'])
        self.assertTrue(all(c[0][0].endswith('dpkg-query') for c in self.calls))
    def test_fixed_packages_only_and_recheck(self):
        value = self.prepare(execute=True, fresh=True, with_containers=True)
        self.assertTrue(value['ok']); apt = [c for c in self.calls if c[0][0].endswith('apt-get')]
        self.assertEqual(apt[0][0], ['/usr/bin/apt-get','update'])
        self.assertEqual(apt[1][0], ['/usr/bin/apt-get','install','-y','--no-install-recommends',*subject.BASE,*subject.CONTAINERS])
        self.assertTrue(all(c[1]['shell'] is False and c[1]['timeout']==900 for c in apt))
        self.assertEqual(apt[0][1]['env']['DEBIAN_FRONTEND'],'noninteractive')
        self.assertEqual(apt[0][1]['env']['NEEDRESTART_MODE'],'l')
    def test_missing_fresh_or_existing_marker_blocks_apt(self):
        self.assertEqual(self.prepare(execute=True)['code'],'E_HOST_FRESH_REQUIRED')
        self.marker.mkdir();self.assertEqual(self.prepare(execute=True,fresh=True)['code'],'E_EXISTING_NODE')
        self.assertEqual(self.calls,[])
    def test_nonroot_blocks_install_and_other_linux_uses_capability_checks(self):
        self.assertEqual(subject.prepare(execute=True,fresh=True,os_release=self.release,platform='linux',geteuid=lambda:100,markers=(),run=self.run_fake)['code'],'E_HOST_ROOT')
        self.release.write_text('ID=openEuler\nVERSION_ID=22.03\n')
        with patch.object(subject.shutil, 'which', side_effect=lambda command: command), patch.object(subject.ctypes.util, 'find_library', return_value='libGL.so.1'):
            self.assertTrue(self.prepare(execute=True, fresh=True, with_containers=True)['ok'])
        with patch.object(subject.shutil, 'which', return_value=None):
            state = self.prepare(with_containers=True)
            self.assertEqual(state['code'], 'E_HOST_PROVISION')
            self.assertIn('/usr/bin/podman', state['missing'])
            self.assertNotIn('/usr/sbin/nginx', state['missing'])
        self.assertTrue(all(argv[0] == '/usr/bin/python3' for argv, _ in self.calls))
    def test_lock_and_timeout_leave_failure_for_operator(self):
        def locked(argv,**kwargs):
            if argv[0].endswith('dpkg-query'): return subprocess.CompletedProcess(argv,1,'','')
            return subprocess.CompletedProcess(argv,100,'','Could not get lock')
        value=subject.prepare(execute=True,fresh=True,os_release=self.release,platform='linux',geteuid=lambda:0,markers=(),run=locked)
        self.assertEqual(value['code'],'E_APT_LOCKED');self.assertIn('不要删除锁',value['next'])
        def timeout(argv,**kwargs): raise subprocess.TimeoutExpired(argv,kwargs['timeout'])
        value=subject.prepare(execute=True,fresh=True,os_release=self.release,platform='linux',geteuid=lambda:0,markers=(),run=timeout)
        self.assertEqual(value['code'],'E_APT_TIMEOUT')
    def test_https_policy_preserved_or_removed_after_owned_install(self):
        policy=self.root/'policy-rc.d';policy.write_text('preexisting')
        value=self.prepare(execute=True,fresh=True,with_https=True,policy_path=policy)
        self.assertEqual(value['code'],'E_HOST_POLICY_CONFLICT');self.assertEqual(policy.read_text(),'preexisting')
        policy.unlink();self.calls=[]
        original=self.run_fake
        def checked(argv,**kwargs):
            if argv[0].endswith('apt-get'):
                self.assertEqual(policy.read_bytes(),b'#!/bin/sh\nexit 101\n')
            return original(argv,**kwargs)
        value=subject.prepare(execute=True,fresh=True,with_https=True,os_release=self.release,platform='linux',
            geteuid=lambda:0,markers=(),run=checked,policy_path=policy)
        self.assertTrue(value['ok']);self.assertFalse(policy.exists())

    def test_missing_gl_runtime_is_reported_and_installed_without_sdk_replacements(self):
        self.installed.update(('sudo','python3-venv','acl'))
        self.assertEqual(self.prepare()['missing'],['libgl1'])
        self.calls.clear();self.assertTrue(self.prepare(execute=True,fresh=True)['ok'])
        install=next(argv for argv,_ in self.calls if len(argv)>1 and argv[1]=='install')
        self.assertEqual(install[-1:],['libgl1'])
        self.assertFalse(any(name in install for name in ('liblz4','libjsoncpp','libhmicuuc')))

    def test_only_missing_packages_are_installed(self):
        self.installed.add('sudo');self.assertTrue(self.prepare(execute=True,fresh=True)['ok'])
        install=next(argv for argv,_ in self.calls if len(argv)>1 and argv[1]=='install')
        self.assertEqual(install[-3:],['python3-venv','libgl1','acl'])

if __name__ == '__main__': unittest.main()
