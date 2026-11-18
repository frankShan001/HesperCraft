import hashlib,importlib.util,io,os,pathlib,tarfile,tempfile,unittest
spec=importlib.util.spec_from_file_location('offline_extract',pathlib.Path(__file__).resolve().parents[1]/'scripts/offline-cli-extract.py');subject=importlib.util.module_from_spec(spec);spec.loader.exec_module(subject)
class OfflineExtractTests(unittest.TestCase):
 def setUp(self):self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=pathlib.Path(self.tmp.name);self.archive=self.root/'codex-linux-x64-npm-cache.tar';self.work=self.root/'work';self.work.mkdir()
 def build(self,extra=None):
  with tarfile.open(self.archive,'w') as t:
   for name in ['package.json','package-lock.json','cache/_cacache/content-v2/sha512/aa/bb/cc']:
    data=b'fixture';m=tarfile.TarInfo(name);m.size=len(data);t.addfile(m,io.BytesIO(data))
   if extra:
    m=tarfile.TarInfo(extra);m.size=1;t.addfile(m,io.BytesIO(b'x'))
  return hashlib.sha256(self.archive.read_bytes()).hexdigest()
 def run_extract(self,sha):return subject.extract('codex',sha,root=self.root,work=self.work,check=lambda *_:None,check_work=lambda *_:None)
 def test_verified_content(self):
  d=self.run_extract(self.build());self.assertEqual(d.parent,self.work);self.assertEqual((d/'package.json').read_bytes(),b'fixture');self.assertTrue((d/'cache/_cacache/content-v2/sha512/aa/bb/cc').is_file())
 @unittest.skipUnless(os.name=='posix' and getattr(os,'geteuid',lambda:-1)()==0, 'requires Linux root')
 def test_private_work_mode_and_symlink_gate(self):
  with tempfile.TemporaryDirectory(dir='/root') as d:
   base=pathlib.Path(d);work=base/'work';work.mkdir(mode=0o700)
   subject.secure_work(work)
   work.chmod(0o755)
   with self.assertRaisesRegex(ValueError,'E_OFFLINE_PATH'):subject.secure_work(work)
   work.chmod(0o700);link=base/'alias';link.symlink_to(work,target_is_directory=True)
   with self.assertRaisesRegex(ValueError,'E_OFFLINE_PATH'):subject.secure_work(link)
 def test_mismatch_and_path_escape_fail_before_extraction(self):
  sha=self.build();
  with self.assertRaisesRegex(ValueError,'E_OFFLINE_HASH'):self.run_extract('0'*64)
  sha=self.build('../../escape')
  with self.assertRaisesRegex(ValueError,'E_OFFLINE_ARCHIVE'):self.run_extract(sha)
  self.assertFalse((self.root.parent/'escape').exists())
if __name__=='__main__':unittest.main()
