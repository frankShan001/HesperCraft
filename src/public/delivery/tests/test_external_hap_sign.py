import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock
import zipfile
from harmony_delivery.external_hap import ExternalHapError, _allocate_sign_dir, _same_payload, _unsigned_zip, sign_external_hap
from harmony_delivery.signing.external_storage import StorageError, check_capacity
BUNDLE = 'com.harmonyfactory.app.a' + 'a' * 16
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def write_hap(path, content=b'original', extra=None):
    with zipfile.ZipFile(path, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('pack.info', b'pack'); z.writestr('module.json', content)
        if extra: z.writestr('signing-entry', extra)
class SignOnlyTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.unsigned=self.root/'unsigned.hap';write_hap(self.unsigned)
    def tearDown(self): self.temp.cleanup()
    def error(self, fn, code):
        with self.assertRaises(ExternalHapError) as got: fn()
        self.assertEqual(got.exception.code, code)
    def marker(self):
        return {'version':1,'taskId':'task-1','appId':'app-'+'a'*16,'unsignedSha256':'a'*64,'nonce':'b'*64}
    def sign_setup(self):
        workspace=self.root/'workspaces';project=workspace/'apps'/('app-'+'a'*16);project.mkdir(parents=True,exist_ok=True)
        home=self.root/'sdk'
        for f in ('jbr/bin/java.exe','jbr/bin/java','sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar'):
            p=home/f;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b'tool')
        baseline=self.root/'baseline.hap';write_hap(baseline)
        args={'project':str(project),'unsigned':str(self.unsigned),'unsigned_sha256':digest(self.unsigned),
              'baseline':str(baseline),'baseline_sha256':digest(baseline),'bundle_name':BUNDLE,
              'version_name':'1.0.1','version_code':2,'deveco_home':str(home),
              'private_root':str(self.root),'workspace_root':str(workspace),'task_id':'task-retry'}
        def lab(service, *, unsigned):
            service.bundle=BUNDLE;return project,{}
        return workspace,project,args,lab
    def test_prehelper_metadata_rejection_cleans_and_can_retry(self):
        workspace,project,args,lab=self.sign_setup();calls=[];bad=True
        def run(command,**kwargs):
            nonlocal bad
            if '--mode' in command:
                dest=Path(command[command.index('--out-path')+1]);dest.mkdir()
                bundle='com.example.wrong' if bad else BUNDLE
                (dest/'pack.info').write_text(json.dumps({'summary':{'app':{'bundleName':bundle,'version':{'name':'1.0.1','code':2}},'modules':[{'distro':{'moduleType':'entry','moduleName':'entry'}}]}}))
                return SimpleNamespace(returncode=0,stdout=b'')
            calls.append(command);request=json.loads(kwargs['input']);write_hap(Path(request['output']),extra=b'signature')
            return SimpleNamespace(returncode=0,stdout=b'{"ok":true}')
        with mock.patch('harmony_delivery.signing.factory.FactorySigningService._lab',lab), mock.patch('harmony_delivery.external_hap.subprocess.run',side_effect=run), mock.patch('harmony_delivery.external_hap.verify_external_hap',return_value={'verified':True}):
            with self.assertRaises(ExternalHapError) as got: sign_external_hap(**args)
            self.assertEqual(got.exception.code,'E_EXTERNAL_METADATA');self.assertTrue(got.exception.retryable)
            self.assertFalse(any(p.name.startswith('external-sign-') for p in workspace.iterdir()))
            bad=False;result=sign_external_hap(**args)
            self.assertTrue(result['verified']);self.assertEqual(len(calls),1)
            self.assertEqual(result['ownership']['taskId'],'task-retry')
    def test_unknown_entries_block_prehelper_cleanup(self):
        for unknown in (False,True):
            with self.subTest(unknown=unknown):
                workspace,project,args,lab=self.sign_setup()
                def run(command,**kwargs):
                    if '--mode' in command:
                        dest=Path(command[command.index('--out-path')+1]);dest.mkdir()
                        (dest/'pack.info').write_text(json.dumps({'summary':{'app':{'bundleName':'com.example.wrong','version':{'name':'1.0.1','code':2}},'modules':[]}}))
                        if unknown: (dest/'foreign').write_bytes(b'keep')
                        return SimpleNamespace(returncode=0,stdout=b'')
                    raise OSError('helper launch failed')
                with mock.patch('harmony_delivery.signing.factory.FactorySigningService._lab',lab), mock.patch('harmony_delivery.external_hap.subprocess.run',side_effect=run):
                    with self.assertRaises(ExternalHapError) as got: sign_external_hap(**args)
                self.assertEqual(got.exception.code,'E_EXTERNAL_METADATA');self.assertEqual(got.exception.retryable,not unknown)
                folders=[p for p in workspace.iterdir() if p.name.startswith('external-sign-')]
                self.assertEqual(len(folders),int(unknown))
                if unknown: self.assertEqual((folders[0]/'unpacked/foreign').read_bytes(),b'keep')
    def test_helper_launch_attempt_stays_uncertain(self):
        workspace,project,args,lab=self.sign_setup();calls=[]
        def run(command,**kwargs):
            if '--mode' in command:
                dest=Path(command[command.index('--out-path')+1]);dest.mkdir()
                (dest/'pack.info').write_text(json.dumps({'summary':{'app':{'bundleName':BUNDLE,'version':{'name':'1.0.1','code':2}},'modules':[{'distro':{'moduleType':'entry','moduleName':'entry'}}]}}))
                return SimpleNamespace(returncode=0,stdout=b'')
            calls.append(command);raise OSError('helper launch failed')
        with mock.patch('harmony_delivery.signing.factory.FactorySigningService._lab',lab), mock.patch('harmony_delivery.external_hap.subprocess.run',side_effect=run):
            with self.assertRaises(ExternalHapError) as got: sign_external_hap(**args)
        self.assertEqual(got.exception.code,'E_EXTERNAL_SIGN_TOOL');self.assertFalse(got.exception.retryable)
        self.assertEqual(len(calls),1)
        self.assertEqual(len([p for p in workspace.iterdir() if p.name.startswith('external-sign-')]),1)
    def test_sdk_timeout_stays_uncertain(self):
        workspace,project,args,lab=self.sign_setup()
        with mock.patch('harmony_delivery.signing.factory.FactorySigningService._lab',lab), mock.patch('harmony_delivery.external_hap.subprocess.run',side_effect=subprocess.TimeoutExpired('unpack',120)):
            with self.assertRaises(ExternalHapError) as got: sign_external_hap(**args)
        self.assertEqual(got.exception.code,'E_EXTERNAL_METADATA');self.assertFalse(got.exception.retryable)
        self.assertEqual(len([p for p in workspace.iterdir() if p.name.startswith('external-sign-')]),1)
    def test_storage_limits_and_abnormal_entries_fail_closed(self):
        workspace=self.root/'workspaces';workspace.mkdir()
        owned=self.marker()
        first=_allocate_sign_dir(workspace,owned)
        self.error(lambda:_allocate_sign_dir(workspace,owned),'E_EXTERNAL_STORAGE') # active reservation
        (first/'output-signed.hap').write_bytes(b'good')
        for index in range(7):
            _allocate_sign_dir(workspace,{**owned,'taskId':f'task-{index+2}'})
            # Convert each simulated completed job to a retained signed result.
            folders=sorted(p for p in workspace.iterdir() if p.name.startswith('external-sign-'))
            for folder in folders:
                (folder/'output-signed.hap').write_bytes(b'good')
        self.error(lambda:_allocate_sign_dir(workspace,owned),'E_EXTERNAL_STORAGE')
        folders=sorted(p for p in workspace.iterdir() if p.name.startswith('external-sign-'))
        for folder in folders:
            if folder == first: continue
            for child in folder.iterdir(): child.unlink()
            folder.rmdir()
        (first/'owner.json').write_text('{"version":999}')
        self.error(lambda:_allocate_sign_dir(workspace,owned),'E_EXTERNAL_STORAGE')
        (first/'owner.json').write_text(json.dumps(owned))
        (first/'unexpected').write_bytes(b'x')
        self.error(lambda:_allocate_sign_dir(workspace,owned),'E_EXTERNAL_STORAGE')
        (first/'unexpected').unlink()
        (first/'output-signed.hap').unlink()
        outside=self.root/'outside';outside.write_bytes(b'x')
        try: (first/'input-unsigned.hap').symlink_to(outside)
        except (OSError, NotImplementedError): self.skipTest('symlink creation unavailable')
        self.error(lambda:_allocate_sign_dir(workspace,owned),'E_EXTERNAL_STORAGE')
        self.assertEqual(outside.read_bytes(),b'x')
    def test_hardlink_and_unpacked_budget_fail_closed(self):
        workspace=self.root/'workspaces';workspace.mkdir();folder=_allocate_sign_dir(workspace,self.marker())
        source=self.root/'source';source.write_bytes(b'x')
        try: (folder/'output-signed.hap').hardlink_to(source)
        except (OSError, NotImplementedError): self.skipTest('hardlink creation unavailable')
        self.error(lambda:_allocate_sign_dir(workspace,self.marker()),'E_EXTERNAL_STORAGE')
        (folder/'output-signed.hap').unlink()
        unpacked=folder/'unpacked';unpacked.mkdir()
        with (unpacked/'huge').open('wb') as stream: stream.truncate(385*1024*1024)
        self.error(lambda:_allocate_sign_dir(workspace,self.marker()),'E_EXTERNAL_STORAGE')
    def test_disk_budget_counts_retained_outputs(self):
        workspace=self.root/'workspaces';workspace.mkdir()
        for index in range(2):
            folder=_allocate_sign_dir(workspace,{**self.marker(),'taskId':f'task-{index}'})
            with (folder/'output-signed.hap').open('wb') as stream: stream.truncate(63*1024*1024)
        # Retained outputs do not consume a separate fixed quota; free disk gates the next job.
        active=_allocate_sign_dir(workspace,self.marker())
        (active/'output-signed.hap').write_bytes(b'x')
        third=_allocate_sign_dir(workspace,{**self.marker(),'taskId':'task-3'})
        with (third/'output-signed.hap').open('wb') as stream: stream.truncate(63*1024*1024)
        with mock.patch('harmony_delivery.external_hap.shutil.disk_usage',return_value=SimpleNamespace(free=1)):
            self.error(lambda:_allocate_sign_dir(workspace,self.marker()),'E_EXTERNAL_STORAGE')
    def test_unsigned_hap_over_64_mib_uses_streaming_zip_inspection(self):
        with zipfile.ZipFile(self.unsigned,'w',compression=zipfile.ZIP_STORED) as archive:
            archive.writestr('pack.info',b'pack')
            with archive.open('module.json','w') as stream:
                for _ in range(65):stream.write(b'x'*1024*1024)
        self.assertGreater(self.unsigned.stat().st_size,64*1024*1024)
        with mock.patch.object(Path,'read_bytes',side_effect=AssertionError('whole-file read')):
            _unsigned_zip(self.unsigned)
    def test_storage_gate_accepts_large_retained_hap_with_space(self):
        workspace=self.root/'workspaces';folder=workspace/'external-sign-fixture';folder.mkdir(parents=True)
        (folder/'owner.json').write_text(json.dumps(self.marker()))
        with (folder/'output-signed.hap').open('wb') as stream:stream.truncate(65*1024*1024)
        with mock.patch('harmony_delivery.signing.external_storage.shutil.disk_usage',return_value=SimpleNamespace(free=2*1024*1024*1024)):
            check_capacity(workspace,65*1024*1024)
        with mock.patch('harmony_delivery.signing.external_storage.shutil.disk_usage',return_value=SimpleNamespace(free=1)):
            with self.assertRaises(StorageError):check_capacity(workspace,65*1024*1024)
    def test_zip_gap_and_traversal_rejected(self):
        _unsigned_zip(self.unsigned)
        raw=self.unsigned.read_bytes();end=raw.rfind(b'PK\x05\x06');start=struct.unpack_from('<I',raw,end+16)[0]
        altered=bytearray(raw[:start]+b'BLOCK'+raw[start:]);struct.pack_into('<I',altered,end+5+16,start+5);self.unsigned.write_bytes(altered)
        self.error(lambda:_unsigned_zip(self.unsigned),'E_EXTERNAL_UNSIGNED')
        with zipfile.ZipFile(self.unsigned,'w') as z:
            z.writestr('pack.info',b'x');z.writestr('module.json',b'x');z.writestr('../escape',b'x')
        self.error(lambda:_unsigned_zip(self.unsigned),'E_EXTERNAL_UNSIGNED')
    def test_signed_payload_is_bound(self):
        signed=self.root/'signed.hap';write_hap(signed,extra=b'signature');_same_payload(self.unsigned,signed)
        write_hap(signed,content=b'altered',extra=b'signature');self.error(lambda:_same_payload(self.unsigned,signed),'E_EXTERNAL_PAYLOAD')
    def test_sign_wrapper_checks_inputs_metadata_payload_and_verify(self):
        workspace=self.root/'workspaces';project=workspace/'apps'/('app-'+'a'*16);project.mkdir(parents=True);home=self.root/'sdk'
        for f in ('jbr/bin/java.exe','jbr/bin/java','sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar'):
            p=home/f;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b'tool')
        baseline=self.root/'baseline.hap';write_hap(baseline);calls=[]
        def lab(service, *, unsigned):
            service.bundle=BUNDLE;return project,{}
        def run(args,**kwargs):
            calls.append((args,kwargs))
            if '--mode' in args:
                dest=Path(args[args.index('--out-path')+1]);dest.mkdir()
                (dest/'pack.info').write_text(json.dumps({'summary':{'app':{'bundleName':BUNDLE,'version':{'name':'1.0.1','code':2}},'modules':[{'distro':{'moduleType':'entry','moduleName':'entry'}}]}}))
                return SimpleNamespace(returncode=0,stdout=b'')
            request=json.loads(kwargs['input'])
            self.assertEqual(Path(kwargs['cwd']),project)
            self.assertEqual(Path(request['scratch']),Path(request['output']).parent)
            self.assertEqual(Path(request['input']),Path(request['scratch'])/'input-unsigned.hap')
            cache=Path(kwargs['cwd'])/'.hvigor';cache.mkdir(exist_ok=True);(cache/'cache').write_bytes(b'cache')
            write_hap(Path(request['output']),extra=b'signature');return SimpleNamespace(returncode=0,stdout=b'{"ok":true}')
        with mock.patch('harmony_delivery.signing.factory.FactorySigningService._lab',lab), mock.patch('harmony_delivery.external_hap.subprocess.run',side_effect=run), mock.patch('harmony_delivery.external_hap.verify_external_hap',return_value={'verified':True}) as verify:
            result=sign_external_hap(project=str(project),unsigned=str(self.unsigned),unsigned_sha256=digest(self.unsigned),baseline=str(baseline),baseline_sha256=digest(baseline),bundle_name=BUNDLE,version_name='1.0.1',version_code=2,deveco_home=str(home),private_root=str(self.root),workspace_root=str(workspace))
            self.assertTrue(result['verified']);self.assertEqual(result['unsignedSha256'],digest(self.unsigned));self.assertEqual(result['sha256'],digest(Path(result['path'])));verify.assert_called_once();self.assertEqual(len(calls),2);self.assertNotIn('storePassword',json.dumps(calls[1][0]))
            folder=Path(result['path']).parent
            self.assertEqual({p.name for p in folder.iterdir()},{'owner.json','output-signed.hap'})
            self.assertEqual(json.loads((folder/'owner.json').read_text()),result['ownership'])
            self.assertEqual(result['ownership']['appId'],project.name)
            self.assertEqual((project/'.hvigor/cache').read_bytes(),b'cache')
        with mock.patch('harmony_delivery.signing.factory.FactorySigningService._lab',lab), mock.patch('harmony_delivery.external_hap.subprocess.run',side_effect=subprocess.TimeoutExpired('unpack',120)):
            self.error(lambda:sign_external_hap(project=str(project),unsigned=str(self.unsigned),unsigned_sha256=digest(self.unsigned),baseline=str(baseline),baseline_sha256=digest(baseline),bundle_name=BUNDLE,version_name='1.0.1',version_code=2,deveco_home=str(home),private_root=str(self.root),workspace_root=str(workspace),task_id='task-failure'),'E_EXTERNAL_METADATA')
        retained=[p for p in workspace.iterdir() if p.name.startswith('external-sign-')]
        self.assertEqual(len(retained),2)
        self.assertEqual([json.loads((p/'owner.json').read_text())['taskId'] for p in retained].count('task-failure'),1)
    def test_sign_helper_restricts_agc_material_to_current_app(self):
        root=self.root/'workspaces';app_id='app-'+'a'*16;project=root/'apps'/app_id
        (project/'AppScope').mkdir(parents=True);(project/'entry/src/main').mkdir(parents=True)
        bundle=BUNDLE
        def write_json(path,value): path.write_text(json.dumps(value),encoding='utf-8')
        write_json(project/'app-definition.json',{'version':1,'appId':app_id,'bundleName':bundle,'name':'App','createdAt':'2026-11-09T00:00:00Z'})
        write_json(project/'AppScope/app.json5',{'app':{'bundleName':bundle}})
        write_json(project/'entry/src/main/module.json5',{'module':{}})
        own=self.root/'signing/agc'/app_id;other=self.root/'signing/agc'/('app-'+'b'*16)
        for folder in (own,other):
            folder.mkdir(parents=True)
            for name in ('key.p12','profile.p7b','certificate.cer'): (folder/name).write_bytes(b'fixture')
        scratch=root/'scratch';scratch.mkdir();unsigned=scratch/'input-unsigned.hap';unsigned.write_bytes(b'fixture')
        home=self.root/'sdk'
        for name in ('tools/hvigor/bin/hvigorw.js','jbr/bin/java.exe' if __import__('os').name=='nt' else 'jbr/bin/java','sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar','tools/hvigor/hvigor-ohos-plugin/src/utils/decipher-util.js'):
            file=home/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_text("throw new Error('fixture');",encoding='utf-8')
        (home/'tools/hvigor/hvigor').mkdir()
        material={'storeFile':str(own/'key.p12'),'profile':str(own/'profile.p7b'),'certpath':str(own/'certificate.cer'),'keyAlias':'app','signAlg':'SHA256withECDSA','storePassword':'aa','keyPassword':'aa'}
        req={'workspaceRoot':str(root),'project':str(project),'scratch':str(scratch),'input':str(unsigned),'output':str(scratch/'output-signed.hap'),'devecoHome':str(home)}
        helper=Path(__file__).resolve().parents[1]/'signing/external-hap-sign.cjs'
        def run(value):
            write_json(project/'build-profile.json5',{'app':{'products':[{'name':'default','signingConfig':'default'}],'signingConfigs':[{'name':'default','material':value}]}})
            result=subprocess.run(['node',str(helper)],input=json.dumps(req),text=True,capture_output=True,check=False)
            return json.loads(result.stdout)
        self.assertEqual(run(material),{'ok':False,'code':'E_EXTERNAL_SIGN_SDK_LOAD'})
        for field,name in (('storeFile','key.p12'),('profile','profile.p7b'),('certpath','certificate.cer')):
            with self.subTest(field=field):
                self.assertEqual(run({**material,field:str(other/name)}),{'ok':False,'code':'E_EXTERNAL_SIGN_INPUT'})
        new_bundle='com.hespercraft.generated.a'+'a'*16
        write_json(project/'app-definition.json',{'version':1,'appId':app_id,'bundleName':new_bundle,'name':'App','createdAt':'2026-11-09T00:00:00Z'})
        write_json(project/'AppScope/app.json5',{'app':{'bundleName':new_bundle}})
        self.assertEqual(run(material),{'ok':False,'code':'E_EXTERNAL_SIGN_SDK_LOAD'})
        wrong='com.hespercraft.generated.a'+'b'*16
        write_json(project/'app-definition.json',{'version':1,'appId':app_id,'bundleName':wrong,'name':'App','createdAt':'2026-11-09T00:00:00Z'})
        write_json(project/'AppScope/app.json5',{'app':{'bundleName':wrong}})
        self.assertEqual(run(material),{'ok':False,'code':'E_EXTERNAL_SIGN_INPUT'})
        atomic='com.atomicservice.123456'
        write_json(project/'app-definition.json',{'version':1,'appId':app_id,'bundleName':atomic,'bundleType':'atomicService','name':'App','createdAt':'2026-11-09T00:00:00Z'})
        write_json(project/'AppScope/app.json5',{'app':{'bundleName':atomic,'bundleType':'atomicService'}})
        write_json(project/'entry/src/main/module.json5',{'module':{'installationFree':True}})
        self.assertEqual(run(material),{'ok':False,'code':'E_EXTERNAL_SIGN_SDK_LOAD'})
        write_json(project/'entry/src/main/module.json5',{'module':{'installationFree':False}})
        self.assertEqual(run(material),{'ok':False,'code':'E_EXTERNAL_SIGN_INPUT'})
    def test_bad_expected_hash_fails_before_tools(self):
        with self.assertRaises(ExternalHapError) as got:
            sign_external_hap(project='x',unsigned='x',unsigned_sha256='wrong',baseline='x',baseline_sha256='0'*64,bundle_name=BUNDLE,version_name='1',version_code=1,deveco_home='x',private_root='x')
        self.assertEqual(got.exception.code,'E_EXTERNAL_INPUT');self.assertTrue(got.exception.retryable)
if __name__=='__main__': unittest.main()
