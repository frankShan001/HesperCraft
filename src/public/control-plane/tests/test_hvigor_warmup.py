import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

SCRIPT=Path(__file__).resolve().parents[1]/'scripts/hvigor-warmup.py'
def load():
    spec=importlib.util.spec_from_file_location('warmup',SCRIPT)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m

def archive(entries):
    data=io.BytesIO()
    with tarfile.open(fileobj=data,mode='w:gz') as tar:
        for name,body in entries:
            info=tarfile.TarInfo(name);info.size=len(body);info.mode=0o755 if name.endswith('.cjs') else 0o644
            tar.addfile(info,io.BytesIO(body))
    return data.getvalue()

@unittest.skipUnless(os.name=='posix' and os.geteuid()==0,'isolated Linux root fixture required')
class WarmupTests(unittest.TestCase):
    def setUp(self):
        self.m=load();self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.raw=archive([('package/package.json',b'{"name":"pnpm","version":"10.28.2"}'),('package/bin/pnpm.cjs',b'fixture')])

    def test_failed_build_reports_sanitized_error_and_sdk_code(self):
        m=self.m;repo=self.root/'repo';source=repo/'src/public/foreman/templates/personal-tool';source.mkdir(parents=True)
        (source/'build-profile.json5').write_text('{"app":{"signingConfigs":[]}}')
        workspace=self.root/'workspace';workspace.mkdir();home=self.root/'home';home.mkdir()
        def failed(*args,**kwargs):
            self.assertIn(str(self.root/'java/bin'),kwargs['env']['PATH'].split(':'))
            self.assertEqual(kwargs['env']['JAVA_HOME'],str(self.root/'java'))
            kwargs['stdout'].write(b'\x1b[31mERROR: \x1b[0m00302039 Script Error private diagnostic\n')
            return SimpleNamespace(returncode=1)
        with patch.object(m,'REPO',repo),patch.object(m.subprocess,'run',side_effect=failed):
            result=m.warmup(workspace,home,(self.root/'sdk',self.root/'node',self.root/'java',self.root/'hvigor'))
        self.assertEqual(result['error'],'E_SDK_WARMUP');self.assertFalse(result['sdkReady'])
        self.assertEqual(result['sdkErrorCodes'],['00302039'])
        self.assertNotIn('private diagnostic',json.dumps(result))
        self.assertEqual(json.loads((workspace/'sdk-warmup.json').read_text()),result)

    def test_cache_is_repeatable_and_refuses_changes(self):
        home=self.root/'home';m=self.m
        target=m.prepare(home,self.raw,os.getuid(),os.getgid())
        self.assertTrue((target/'node_modules/.bin/pnpm').is_symlink())
        self.assertEqual(m.prepare(home,self.raw,os.getuid(),os.getgid()),target)
        (target/'node_modules/pnpm/bin/pnpm.cjs').write_text('changed')
        with self.assertRaisesRegex(ValueError,'E_CACHE_CONFLICT'):m.prepare(home,self.raw,os.getuid(),os.getgid())
        self.assertEqual((target/'node_modules/pnpm/bin/pnpm.cjs').read_text(),'changed')

    def test_home_must_be_private(self):
        home=self.root/'public-home';home.mkdir(mode=0o755);home.chmod(0o755)
        with self.assertRaisesRegex(ValueError,'E_HOME_UNSAFE'):
            self.m.prepare(home,self.raw,os.getuid(),os.getgid())
        self.assertFalse((home/'.hvigor').exists())

    def test_archive_rejects_traversal_and_symlink(self):
        data=archive([('package/../../outside',b'bad')]);stage=self.root/'stage';stage.mkdir()
        with self.assertRaisesRegex(ValueError,'E_ARCHIVE_PATH'):self.m.package(data,stage)
        data=io.BytesIO()
        with tarfile.open(fileobj=data,mode='w:gz') as tar:
            item=tarfile.TarInfo('package/link');item.type=tarfile.SYMTYPE;item.linkname='../../outside';tar.addfile(item)
        second=self.root/'second';second.mkdir()
        with self.assertRaisesRegex(ValueError,'E_ARCHIVE_PATH'):self.m.package(data.getvalue(),second)
        self.assertFalse((self.root/'outside').exists())

    def test_input_requires_pinned_manifest_and_hash(self):
        m=self.m;offline=self.root/'offline';offline.mkdir()
        (offline/('pnpm-'+m.VERSION+'.tgz')).write_bytes(self.raw)
        (offline/('pnpm-'+m.VERSION+'.lock.json')).write_text(json.dumps(m.MANIFEST))
        with self.assertRaisesRegex(ValueError,'E_INTEGRITY'):m.public_input(offline)
        bad=dict(m.MANIFEST);bad['version']='0.0.0'
        (offline/('pnpm-'+m.VERSION+'.lock.json')).write_text(json.dumps(bad))
        with self.assertRaisesRegex(ValueError,'E_LOCK_MISMATCH'):m.public_input(offline)


if __name__=='__main__':unittest.main()
