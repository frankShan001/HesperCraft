import hashlib
import io
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'install-runtime.py'


@unittest.skipUnless(os.name == 'posix', 'runtime execution requires Linux')
class InstallRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.target = self.base / 'runtime'
        self.manifest = self.base / 'manifest.json'
        self.addCleanup(self.temp.cleanup)

    def archive(self, kind, files):
        root = kind + '-source'
        path = self.base / (kind + '.tar.gz')
        with tarfile.open(path, 'w:gz') as tar:
            for name, data in files.items():
                item = tarfile.TarInfo(root + '/' + name)
                item.mode = 0o755 if name.endswith(('/node', '/java')) else 0o644
                item.size = len(data)
                tar.addfile(item, io.BytesIO(data))
        return {'kind': kind, 'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'archiveRoot': root}

    def invoke(self, items):
        self.manifest.write_text(json.dumps({'version': 1, 'artifacts': items}))
        return subprocess.run([sys.executable, str(SCRIPT), '--manifest', str(self.manifest), '--target', str(self.target)], capture_output=True, text=True)

    def test_install_rerun_and_tamper(self):
        node = self.archive('node', {'bin/node': b'#!/bin/sh\n[ "$npm_config_userconfig" != "$npm_config_globalconfig" ] || exit 4\ncase "$1" in --version) echo v24.1.0;; *) echo 11.1.0;; esac\n', 'lib/node_modules/npm/bin/npm-cli.js': b'fixture'})
        java = self.archive('jdk', {'bin/java': b'#!/bin/sh\necho "openjdk version \\\"17.0.1\\\"" >&2\n'})
        clt = self.archive('harmony-clt', {p: b'fixture' for p in ('hvigor/bin/hvigorw.js', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar', 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar')})
        items = [node, java, clt]
        first = self.invoke(items)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(json.loads(first.stdout)['bootstrapPaths']['runtimeBin'], str(self.target / 'node'))
        again = self.invoke(items)
        self.assertEqual(again.returncode, 0, again.stderr)
        (self.target / 'node/lib/node_modules/npm/bin/npm-cli.js').write_text('tampered')
        bad = self.invoke(items)
        self.assertNotEqual(bad.returncode, 0)
        self.assertEqual(json.loads(bad.stderr)['error'], 'E_RUNTIME_CONFLICT')
        self.assertEqual((self.target / 'node/lib/node_modules/npm/bin/npm-cli.js').read_text(), 'tampered')

    def test_live_lock_rejects_and_killed_owner_releases_for_retry(self):
        self.target.mkdir()
        lock=self.target/'.install-runtime.lock'
        holder=subprocess.Popen([sys.executable,'-c',
            'import fcntl,os,sys,time; f=os.open(sys.argv[1],os.O_CREAT|os.O_RDWR,0o600); fcntl.flock(f,fcntl.LOCK_EX); print("READY",flush=True); time.sleep(60)',str(lock)],
            stdout=subprocess.PIPE,text=True)
        try:
            self.assertEqual(holder.stdout.readline().strip(),'READY')
            node=self.archive('node',{'bin/node':b'#!/bin/sh\ncase "$1" in --version) echo v24.1.0;; *) echo 11.1.0;; esac\n',
                'lib/node_modules/npm/bin/npm-cli.js':b'fixture'})
            busy=self.invoke([node])
            self.assertEqual(json.loads(busy.stderr)['error'],'E_INSTALL_BUSY')
        finally: holder.kill();holder.wait(timeout=5);holder.stdout.close()
        retry=self.invoke([node])
        self.assertEqual(retry.returncode,0,retry.stderr)

    @unittest.skipUnless(os.environ.get('HARMONY_TEST_NODE_ARCHIVE'), 'optional real Node archive not provided')
    def test_real_node_archive_unpacks_and_runs_via_loader(self):
        archive = Path(os.environ['HARMONY_TEST_NODE_ARCHIVE'])
        expected = os.environ['HARMONY_TEST_NODE_SHA256']
        self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), expected)
        spec = importlib.util.spec_from_file_location('install_runtime', SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        destination = self.base / 'real-node'
        destination.mkdir()
        module.unpack(archive, os.environ['HARMONY_TEST_NODE_ROOT'], destination)
        loader = Path('/lib64/ld-linux-x86-64.so.2')
        if not loader.is_file(): self.skipTest('x64 dynamic loader absent')
        result = subprocess.run([str(loader), str(destination / 'bin/node'), '--version'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stdout.strip(), r'^v24\.')
        self.assertTrue((destination / 'lib/node_modules/npm/bin/npm-cli.js').is_file())

    def test_jdk_archive_root_allows_plus_but_rejects_path_components(self):
        root='jdk-17.0.21+9'; archive=self.base/'jdk-plus.tar.gz'
        with tarfile.open(archive,'w:gz') as tar:
            data=b"#!/bin/sh\necho 'openjdk version \"17.0.21\"' >&2\n"
            entry=tarfile.TarInfo(root+'/bin/java');entry.mode=0o755;entry.size=len(data);tar.addfile(entry,io.BytesIO(data))
        item={'kind':'jdk','path':str(archive),'sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'archiveRoot':root}
        self.assertEqual(self.invoke([item]).returncode,0)
        for invalid in ('.','..','../jdk','jdk/a','jdk\\a'):
            result=self.invoke([{**item,'archiveRoot':invalid}])
            self.assertEqual(json.loads(result.stderr)['error'],'E_MANIFEST')

    @unittest.skipUnless(os.environ.get('HARMONY_TEST_JDK_ARCHIVE'), 'optional real JDK archive not provided')
    def test_real_jdk_archive_unpacks_and_java17_runs(self):
        archive=Path(os.environ['HARMONY_TEST_JDK_ARCHIVE'])
        self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(),os.environ['HARMONY_TEST_JDK_SHA256'])
        spec=importlib.util.spec_from_file_location('install_runtime',SCRIPT)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        destination=self.base/'real-jdk';destination.mkdir()
        module.unpack(archive,os.environ['HARMONY_TEST_JDK_ROOT'],destination)
        module.probe('jdk',destination)

    def test_gzip_extraction_reopens_and_never_seeks_backward(self):
        archive=self.base/'ordering.tar.gz';root='sdk-source'
        contents=[('deep/nested/first.bin',os.urandom(1024*1024)),('shallow.bin',os.urandom(1024*1024)),('later/third.bin',os.urandom(1024*1024))]
        with tarfile.open(archive,'w:gz') as tar:
            link=tarfile.TarInfo(root+'/link');link.type=tarfile.SYMTYPE;link.linkname='shallow.bin';tar.addfile(link)
            for name,data in contents:
                item=tarfile.TarInfo(root+'/'+name);item.size=len(data);tar.addfile(item,io.BytesIO(data))
        spec=importlib.util.spec_from_file_location('install_runtime_order',SCRIPT)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        destination=self.base/'order';destination.mkdir();actual_open=tarfile.open;opened=[];backward=[]
        def tracked_open(*args,**kwargs):
            source=actual_open(*args,**kwargs);opened.append(source)
            if len(opened)==2:
                fileobj=source.fileobj;actual_seek=fileobj.seek
                def tracked_seek(offset,whence=0):
                    if whence==0 and offset<fileobj.tell():backward.append((fileobj.tell(),offset))
                    return actual_seek(offset,whence)
                fileobj.seek=tracked_seek
            return source
        with patch.object(module.tarfile,'open',side_effect=tracked_open):module.unpack(archive,root,destination)
        self.assertEqual(len(opened),2);self.assertEqual(backward,[])
        for name,data in contents:self.assertEqual((destination/name).read_bytes(),data)
        self.assertTrue((destination/'link').is_symlink());self.assertEqual((destination/'link').read_bytes(),contents[1][1])

    def test_zip_clt_and_hash_rejection(self):
        path = self.base / 'clt.zip'
        with zipfile.ZipFile(path, 'w') as z:
            for p in ('hvigor/bin/hvigorw.js', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar', 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar'):
                z.writestr('command-line-tools/' + p, b'fixture')
        item = {'kind': 'harmony-clt', 'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'archiveRoot': 'command-line-tools'}
        result = self.invoke([item])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.target / 'harmony-clt/hvigor/bin/hvigorw.js').is_file())
        item['sha256'] = '0' * 64
        result = self.invoke([item])
        self.assertEqual(json.loads(result.stderr)['error'], 'E_ARTIFACT_HASH_OR_PATH')

    def test_strict_umask_keeps_new_software_directories_readable(self):
        node=self.archive('node',{'bin/node':b'#!/bin/sh\ncase "$1" in --version) echo v24.1.0;; *) echo 11.1.0;; esac\n',
                                  'lib/node_modules/npm/bin/npm-cli.js':b'fixture'})
        self.manifest.write_text(json.dumps({'version':1,'artifacts':[node]}))
        result=subprocess.run([sys.executable,str(SCRIPT),'--manifest',str(self.manifest),'--target',str(self.target)],
                              capture_output=True,text=True,preexec_fn=lambda:os.umask(0o077))
        self.assertEqual(result.returncode,0,result.stderr)
        for directory in (self.target,self.target/'node',self.target/'node/bin',
                          self.target/'node/lib',self.target/'node/lib/node_modules/npm/bin'):
            self.assertEqual(directory.stat().st_mode&0o777,0o755,str(directory))
        self.assertEqual((self.target/'node/bin/node').stat().st_mode&0o777,0o755)
        self.assertEqual((self.target/'node/lib/node_modules/npm/bin/npm-cli.js').stat().st_mode&0o777,0o644)

    def test_existing_private_target_is_rejected_without_chmod(self):
        self.target.mkdir(mode=0o700);self.target.chmod(0o700)
        node=self.archive('node',{'bin/node':b'fixture'})
        result=self.invoke([node])
        self.assertEqual(json.loads(result.stderr)['error'],'E_TARGET_PRIVATE')
        self.assertEqual(self.target.stat().st_mode&0o777,0o700)
        self.assertEqual(list(self.target.iterdir()),[])

    def test_reject_untrusted_parent(self):
        item = self.archive('node', {'bin/node': b'fixture'})
        self.base.chmod(0o777)
        try:
            result = self.invoke([item])
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(json.loads(result.stderr)['error'], 'E_TARGET_OWNER')
            self.assertFalse(self.target.exists())
        finally:
            self.base.chmod(0o700)

    def test_reject_traversal_and_link_escape(self):
        for name, link in [('node-source/../../outside', None), ('node-source/link', '../../outside')]:
            path = self.base / 'bad.tar.gz'
            with tarfile.open(path, 'w:gz') as tar:
                info = tarfile.TarInfo(name)
                if link: info.type, info.linkname = tarfile.SYMTYPE, link
                else: info.size = 1
                tar.addfile(info, None if link else io.BytesIO(b'x'))
            item = {'kind': 'node', 'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'archiveRoot': 'node-source'}
            result = self.invoke([item])
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((self.target / 'node').exists())
            self.assertFalse((self.base / 'outside').exists())


if __name__ == '__main__': unittest.main()
