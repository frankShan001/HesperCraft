import importlib.util
import json
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

spec=importlib.util.spec_from_file_location('ai_runtime',Path(__file__).resolve().parents[1]/'scripts/ai-runtime.py')
subject=importlib.util.module_from_spec(spec);spec.loader.exec_module(subject)
class RuntimeTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
  self.archive=self.root/'image.oci';self.archive.write_bytes(b'offline fixture')
  self.manifest=self.root/'manifest.json';self.image='sha256:'+'a'*64
  self.manifest.write_text(json.dumps({'version':1,'sha256':hashlib.sha256(self.archive.read_bytes()).hexdigest(),'imageId':self.image,'platform':{'os':'linux','architecture':'amd64'}}))
  self.config=self.root/'executor.json';self.config.write_text(json.dumps({'aiImage':None,'aiUid':900,'aiGid':901,'other':'preserved'}));os.chmod(self.config,0o600)
  self.calls=[]
 def check(self,file,**_): return Path(file).stat()
 def run_fake(self,argv,**kwargs):
  self.calls.append((argv,kwargs))
  if argv[1:3]==['image','inspect']:
   return subprocess.CompletedProcess(argv,0,json.dumps([{'Id':self.image,'Os':'linux','Architecture':'amd64'}]),'')
  return subprocess.CompletedProcess(argv,0,'','')
 def prepare(self,**kwargs):return subject.prepare(self.manifest,self.archive,config=self.config,check=self.check,run=self.run_fake,machine='x86_64',geteuid=lambda:0,platform_name='linux',**kwargs)
 def test_default_read_only_no_subprocess(self):
  before=self.config.read_bytes();self.assertEqual(self.prepare()['code'],'AI_RUNTIME_ARCHIVE_VERIFIED');self.assertEqual(self.calls,[]);self.assertEqual(before,self.config.read_bytes())
 def test_fixed_offline_load_inspect_sandbox_and_atomic_commit(self):
  self.assertEqual(self.prepare(execute=True,fresh=True)['code'],'AI_RUNTIME_READY');self.assertEqual(json.loads(self.config.read_text())['aiImage'],self.image)
  self.assertEqual(self.calls[0][0],['/usr/bin/podman','load']);self.assertEqual(self.calls[1][0][-1],self.image)
  args=self.calls[2][0]
  for expected in ('--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','900:901'):
   self.assertIn(expected,args)
  self.assertEqual(json.loads(self.config.read_text())['other'],'preserved')
 def test_hash_platform_and_authorization_fail_before_load(self):
  self.archive.write_bytes(b'changed');self.assertEqual(self.prepare(execute=True,fresh=True)['code'],'E_AI_RUNTIME_HASH');self.assertEqual(self.calls,[])
  self.archive.write_bytes(b'offline fixture');self.assertEqual(self.prepare(execute=True)['code'],'E_AI_RUNTIME_AUTHORIZATION');self.assertEqual(self.calls,[])
  m=json.loads(self.manifest.read_text());m['platform']['architecture']='arm64';self.manifest.write_text(json.dumps(m));self.assertEqual(self.prepare()['code'],'E_AI_RUNTIME_PLATFORM')
 def test_podman_raw_full_image_id_and_invalid_forms(self):
  def inspect_with(image_id):
   def fake(argv,**kwargs):
    if argv[1:3]==['image','inspect']:return subprocess.CompletedProcess(argv,0,json.dumps([{'Id':image_id,'Os':'linux','Architecture':'amd64'}]),'')
    return subprocess.CompletedProcess(argv,0,'','')
   return subject.prepare(self.manifest,self.archive,execute=True,fresh=True,config=self.config,check=self.check,run=fake,machine='x86_64',geteuid=lambda:0,platform_name='linux')
  self.assertEqual(inspect_with(self.image[7:])['code'],'AI_RUNTIME_READY')
  for invalid in (self.image[7:19],self.image.upper(),'sha256:'+('b'*64),'docker:'+self.image[7:]):
   self.assertEqual(inspect_with(invalid)['code'],'E_AI_RUNTIME_IDENTITY')
 def test_inspect_or_sandbox_failure_preserves_config(self):
  before=self.config.read_bytes()
  def failed(argv,**kwargs):
   if argv[1:3]==['image','inspect']:return subprocess.CompletedProcess(argv,0,json.dumps([{'Id':'sha256:'+'b'*64,'Os':'linux','Architecture':'amd64'}]),'')
   return subprocess.CompletedProcess(argv,0,'','')
  result=subject.prepare(self.manifest,self.archive,execute=True,fresh=True,config=self.config,check=self.check,run=failed,machine='x86_64',geteuid=lambda:0,platform_name='linux')
  self.assertEqual(result['code'],'E_AI_RUNTIME_IDENTITY');self.assertEqual(before,self.config.read_bytes())
  def sandbox(argv,**kwargs):
   if argv[1:3]==['image','inspect']:return subprocess.CompletedProcess(argv,0,json.dumps([{'Id':self.image,'Os':'linux','Architecture':'amd64'}]),'')
   return subprocess.CompletedProcess(argv,1 if argv[1]=='run' else 0,'','')
  result=subject.prepare(self.manifest,self.archive,execute=True,fresh=True,config=self.config,check=self.check,run=sandbox,machine='x86_64',geteuid=lambda:0,platform_name='linux')
  self.assertEqual(result['code'],'E_AI_RUNTIME_SELFTEST');self.assertEqual(before,self.config.read_bytes())
 def test_timeout_and_concurrent_config_change_never_overwrite(self):
  before=self.config.read_bytes()
  def timeout(argv,**kwargs):raise subprocess.TimeoutExpired(argv,1)
  value=subject.prepare(self.manifest,self.archive,execute=True,fresh=True,config=self.config,check=self.check,run=timeout,machine='x86_64',geteuid=lambda:0,platform_name='linux')
  self.assertEqual(value['code'],'E_AI_RUNTIME_TIMEOUT');self.assertEqual(self.config.read_bytes(),before)
  def changing(argv,**kwargs):
   if argv[1:3]==['image','inspect']:return subprocess.CompletedProcess(argv,0,json.dumps([{'Id':self.image,'Os':'linux','Architecture':'amd64'}]),'')
   if argv[1]=='run':self.config.write_text('{"externalChange":true}')
   return subprocess.CompletedProcess(argv,0,'','')
  value=subject.prepare(self.manifest,self.archive,execute=True,fresh=True,config=self.config,check=self.check,run=changing,machine='x86_64',geteuid=lambda:0,platform_name='linux')
  self.assertEqual(value['code'],'E_AI_RUNTIME_CONFIG_CONFLICT');self.assertEqual(json.loads(self.config.read_text()),{'externalChange':True})
 def test_existing_other_image_refused(self):
  self.config.write_text(json.dumps({'aiImage':'other','aiUid':900,'aiGid':901}));self.assertEqual(self.prepare(execute=True,fresh=True)['code'],'E_AI_RUNTIME_CONFIG_CONFLICT');self.assertEqual(self.calls,[])

if __name__=='__main__':unittest.main()
