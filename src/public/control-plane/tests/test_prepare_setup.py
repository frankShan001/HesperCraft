import hashlib,importlib.util,json,os,shutil,subprocess,sys,tempfile,unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[4]
SCRIPT=ROOT/'src/public/control-plane/scripts/prepare-setup.py'
spec=importlib.util.spec_from_file_location('prepare_setup_test',SCRIPT)
subject=importlib.util.module_from_spec(spec);spec.loader.exec_module(subject)

@unittest.skipUnless(sys.platform=='linux','Linux bundle paths')
class PrepareSetupTests(unittest.TestCase):
    def setUp(self):
        node=os.environ.get('HARMONY_TEST_LINUX_NODE','');loader=Path('/lib64/ld-linux-x86-64.so.2')
        if not node or not loader.is_file():self.skipTest('Linux Node fixture not supplied')
        self.tmp=tempfile.TemporaryDirectory(prefix='prepare-setup-');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name);self.bundle=self.base/'bundle';self.bundle.mkdir();self.out=self.base/'output';self.out.mkdir()
        result=subprocess.run([str(loader),node,str(ROOT/'src/public/control-plane/scripts/package-node.cjs'),'--output-directory',str(self.bundle)],capture_output=True,text=True,timeout=60)
        self.assertEqual(result.returncode,0,result.stderr);package=json.loads(result.stdout)
        def put(relative,data):
            path=self.bundle/relative;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(data)
            return {'path':relative,'sha256':hashlib.sha256(data).hexdigest()}
        release=Path(package['archive']);self.index={'version':1,'release':{'path':release.name,'sha256':package['sha256']},'runtimes':[], 'wheels':[], 'pnpm':[], 'certbotWheels':[]}
        for name in ('node','jdk','harmony-clt'):
            self.index['runtimes'].append({**put('runtime/'+('jdk-17.0.21+9' if name=='jdk' else name)+'.tar',name.encode()),'kind':name,'archiveRoot':'jdk-17.0.21+9' if name=='jdk' else name})
        for line in (ROOT/'src/public/control-plane/scripts/requirements-linux.lock').read_text().splitlines():
            if line and not line.startswith('#'):
                name,ver=line.split('==');filename=name.replace('-','_')+'-'+ver+'-py3-none-any.whl'
                self.index['wheels'].append(put('wheels/'+filename,filename.encode()))
        pnpm_dir=ROOT/'local/generated/hvigor-pnpm-10.28.2'
        for name in ('pnpm-10.28.2.tgz','pnpm-10.28.2.lock.json'):
            self.index['pnpm'].append(put('pnpm/'+name,(pnpm_dir/name).read_bytes()))
        self.index['certbotWheels'].append(put('certbot/certbot-5.4.0-py3-none-any.whl',b'fixture'))
        self.write_index()
    def write_index(self):
        data=json.dumps(self.index).encode();(self.bundle/'bundle-index.json').write_bytes(data);self.sha=hashlib.sha256(data).hexdigest()
    def prepare(self,**kwargs):
        options={'bundle':self.bundle,'expected_index_sha256':self.sha,'output':self.out,'origin':'https://8.8.8.8','email':None,'without_email':True,'agree_terms':True};options.update(kwargs)
        return subject.prepare(**options)
    def test_verified_bundle_generates_valid_manifests_without_clobber(self):
        value=self.prepare();self.assertTrue(value['ok'])
        config=json.loads((self.out/'setup-manifest.json').read_text())
        self.assertEqual(config['publicHttps']['identifier'],'8.8.8.8');self.assertTrue(config['publicHttps']['registerWithoutEmail'])
        before=(self.out/'setup-manifest.json').read_bytes()
        self.assertTrue(self.prepare()['ok'])
        self.assertEqual(before,(self.out/'setup-manifest.json').read_bytes())
        (self.out/'setup-manifest.json').unlink()
        self.assertTrue(self.prepare()['ok'])
        self.assertEqual(before,(self.out/'setup-manifest.json').read_bytes())
        (self.out/'setup-manifest.json').write_bytes(b'different')
        with self.assertRaisesRegex(ValueError,'E_OUTPUT_EXISTS'):self.prepare()
        self.assertEqual((self.out/'setup-manifest.json').read_bytes(),b'different')
    def test_existing_proxy_uses_two_origins_without_certbot(self):
        del self.index['certbotWheels']
        self.write_index()
        with self.assertRaisesRegex(ValueError, 'E_INDEX_SCHEMA'):
            self.prepare()
        self.prepare(origin='https://work.example.com', proxy_origin='https://admin.example.com',
                     without_email=False, agree_terms=False)
        config = json.loads((self.out/'setup-manifest.json').read_text())
        self.assertEqual(config['browserOrigin'], 'https://admin.example.com')
        self.assertNotIn('publicHttps', config)

    def test_optional_offline_cli_materials_are_indexed_and_verified(self):
        data=b'fixture';bundle=self.bundle/'cli'/'codex-linux-x64-npm-cache.tar';bundle.parent.mkdir();bundle.write_bytes(data)
        digest=hashlib.sha256(data).hexdigest()
        manifest=self.bundle/'cli'/'manifest.json';manifest.write_text(json.dumps({'version':1,'bundles':[{'tool':'codex','version':'1.2.3','file':bundle.name,'sha256':digest,'platform':'linux-x64-glibc'}]}))
        self.index['offlineCli']={'manifest':{'path':'cli/manifest.json','sha256':hashlib.sha256(manifest.read_bytes()).hexdigest()},
            'bundles':[{'path':'cli/'+bundle.name,'sha256':digest}]}
        self.write_index();self.assertTrue(self.prepare()['ok'])
        config=json.loads((self.out/'setup-manifest.json').read_text())
        self.assertEqual(config['offlineCli']['bundles'][0]['sha256'],digest)

    def test_bad_index_digest_and_bad_file_leave_no_manifests(self):
        with self.assertRaisesRegex(ValueError,'E_INDEX_HASH'):self.prepare(expected_index_sha256='0'*64)
        (self.bundle/self.index['wheels'][0]['path']).write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError,'E_INPUT_HASH'):self.prepare()
        self.assertEqual(list(self.out.iterdir()),[])
    def test_traversal_links_and_missing_terms_rejected(self):
        self.index['runtimes'][0]['path']='../escape';self.write_index()
        with self.assertRaisesRegex(ValueError,'E_INDEX_PATH'):self.prepare()
        self.index['runtimes'][0]['path']='runtime/node.tar';self.write_index()
        with self.assertRaisesRegex(ValueError,'E_ACME_TERMS'):self.prepare(agree_terms=False)
        path=self.bundle/'runtime/node.tar';path.unlink();path.symlink_to(self.bundle/'runtime/jdk.tar')
        with self.assertRaisesRegex(ValueError,'E_INPUT_LINK'):self.prepare()
        self.assertEqual(list(self.out.iterdir()),[])

if __name__=='__main__':unittest.main()
