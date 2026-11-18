import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace

ROOT=Path(__file__).resolve().parents[4]
SCRIPT=ROOT/'src/public/control-plane/scripts/setup-node.py'
spec=importlib.util.spec_from_file_location('node_setup',SCRIPT)
setup=importlib.util.module_from_spec(spec);spec.loader.exec_module(setup)


@unittest.skipUnless(sys.platform=='linux','Linux setup preflight and downloads')
class SetupNodeTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='setup-node-test-');self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name)

    def test_http_fixture_hash_idempotence_conflict_and_transport_gate(self):
        payload=b'public fixture material'
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200);self.end_headers();self.wfile.write(payload)
            def log_message(self,*_):pass
        server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        url='http://127.0.0.1:'+str(server.server_port)+'/fixture'
        record={'name':'python/fixture+build.whl','url':url,'sha256':hashlib.sha256(payload).hexdigest(),'licenseAccepted':True}
        cache=self.base/'cache'
        with self.assertRaisesRegex(ValueError,'E_DOWNLOAD_URL'):setup.fetch_downloads([record],cache)
        self.assertFalse(cache.exists())
        bad={**record,'sha256':'0'*64}
        with self.assertRaisesRegex(ValueError,'E_DOWNLOAD_HASH'):setup.fetch_downloads([bad],cache,allow_fixture_http=True)
        self.assertFalse((cache/record['name']).exists())
        setup.fetch_downloads([record],cache,allow_fixture_http=True)
        setup.fetch_downloads([record],cache,allow_fixture_http=True)
        target=cache/record['name'];self.assertEqual(target.read_bytes(),payload)
        target.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'E_DOWNLOAD_CONFLICT'):setup.fetch_downloads([record],cache,allow_fixture_http=True)
        self.assertEqual(target.read_bytes(),b'changed')
        with self.assertRaisesRegex(ValueError,'E_DOWNLOAD_SCHEMA'):setup.validate_downloads([{**record,'licenseAccepted':False}],True)

    def test_download_rejects_symlink_parent(self):
        external=self.base/'external';external.mkdir();cache=self.base/'cache';cache.mkdir()
        (cache/'link').symlink_to(external,target_is_directory=True)
        record={'name':'link/file','url':'http://127.0.0.1/fixture','sha256':'0'*64,'licenseAccepted':True}
        with self.assertRaisesRegex(ValueError,'E_DOWNLOAD_PATH'):setup.fetch_downloads([record],cache,allow_fixture_http=True)
        self.assertEqual(list(external.iterdir()),[])

    def test_host_resume_skips_apt_after_partial_bootstrap(self):
        calls=[]
        class Host:
            @staticmethod
            def prepare(**kwargs):
                calls.append(kwargs)
                return {'ok':True,'code':'HOST_READY'}
        self.assertTrue(setup.prepare_host(Host,execute=True)['ok'])
        self.assertEqual(calls,[{'with_containers':True}])

    def test_host_installs_only_missing_and_preserves_refusal_guidance(self):
        calls=[]
        class Host:
            @staticmethod
            def prepare(**kwargs):
                calls.append(kwargs)
                return ({'ok':False,'code':'E_HOST_DEPENDENCIES'} if not kwargs.get('execute')
                        else {'ok':False,'code':'E_EXISTING_NODE','next':'preserve existing node'})
        with self.assertRaises(setup.StageFailure) as caught: setup.prepare_host(Host,execute=True)
        self.assertEqual(caught.exception.next_step,'preserve existing node')
        self.assertEqual(calls,[{'with_containers':True},{'execute':True,'fresh':True,'with_containers':True}])

    def test_download_progress_and_deadline_remove_partial(self):
        class Source:
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def read(self,n): return b'x'
        class Opener:
            def open(self,*args,**kwargs): return Source()
        record={'name':'slow','url':'https://example.invalid/x','sha256':'0'*64,'licenseAccepted':True}
        ticks=iter([0,6,12]); events=[]
        with self.assertRaisesRegex(ValueError,'E_DOWNLOAD_TIMEOUT'):
            setup.fetch_downloads([record],self.base/'cache',opener=Opener(),allow_fixture_http=True,
                progress=events.append,clock=lambda:next(ticks),deadline_seconds=10)
        self.assertEqual([x['status'] for x in events],['starting','downloading'])
        self.assertNotIn('example.invalid',str(events))
        self.assertEqual(list((self.base/'cache').iterdir()),[])

    def test_disk_preflight_and_resource_reporting(self):
        resources=setup.resource_checks()
        self.assertIn('cpuCount',resources); self.assertIn('memoryMiB',resources)
        self.assertIn('targetFreeGiB',resources); self.assertIn('cacheFreeGiB',resources)
        with self.assertRaisesRegex(ValueError,'E_DISK_SPACE'):
            setup.require_disk_space({'targetFreeGiB':0.5,'cacheFreeGiB':2})
        setup.require_disk_space({'targetFreeGiB':2,'cacheFreeGiB':2})

    def test_python_failure_is_attributed_without_raw_subprocess_output(self):
        with self.assertRaises(setup.StageFailure) as caught:
            setup.invoke([sys.executable,'-c','import sys; print("SETUP_PHASE:python"); print("private diagnostic",file=sys.stderr); sys.exit(1)'])
        self.assertEqual(caught.exception.phase,'python')
        self.assertEqual(str(caught.exception),'E_PYTHON_FAILED')

    def test_sdk_warmup_error_is_preserved_with_actionable_guidance(self):
        self.assertIn('CLT/SDK',setup.ADVICE['E_SDK_WARMUP'])
        with self.assertRaisesRegex(setup.StageFailure,'E_SDK_WARMUP'):
            setup.invoke([sys.executable,'-c','import sys,json; print(json.dumps(dict(error="E_SDK_WARMUP",sdkErrorCodes=["00302039"])));sys.exit(1)'])

    def test_ai_runtime_structured_error_from_stdout_is_preserved(self):
        with self.assertRaisesRegex(setup.StageFailure,'E_AI_RUNTIME_PLATFORM'):
            setup.invoke([sys.executable,'-c', 'import sys,json; print(json.dumps(dict(ok=False,code="E_AI_RUNTIME_PLATFORM")));sys.exit(1)'])

    def test_relay_readiness_retries_refusal_then_verifies_pin(self):
        certificate=b'public certificate';trust={'ca':'unused','serverName':'node.test','serverCertSha256':hashlib.sha256(certificate).hexdigest()}
        attempts=[]
        class Socket:
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def getpeercert(self,binary_form=False):return certificate
        class Context:
            def wrap_socket(self,raw,server_hostname):
                self.assert_name=server_hostname;return raw
        def connect(address,timeout):
            attempts.append((address,timeout))
            if len(attempts)==1:raise ConnectionRefusedError()
            return Socket()
        context=Context();setup.wait_relay_tls(trust,timeout=1,interval=0.001,connector=connect,context=context)
        self.assertEqual(len(attempts),2);self.assertEqual(context.assert_name,'node.test')

    def test_relay_readiness_timeout_is_bounded(self):
        attempts=[];trust={'ca':'unused','serverName':'node.test','serverCertSha256':'0'*64}
        def connect(address,timeout):attempts.append(timeout);raise ConnectionRefusedError()
        with self.assertRaisesRegex(ValueError,'E_RELAY_TIMEOUT'):
            setup.wait_relay_tls(trust,timeout=.03,interval=.005,connector=connect,context=object())
        self.assertGreater(len(attempts),1);self.assertTrue(all(x<=.03 for x in attempts))

    def test_relay_certificate_and_pin_fail_immediately(self):
        import ssl
        trust={'ca':'unused','serverName':'node.test','serverCertSha256':'0'*64};calls=[]
        class Socket:
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def getpeercert(self,binary_form=False):return b'wrong certificate'
        def connect(*args,**kwargs):calls.append(1);return Socket()
        class BadCert:
            def wrap_socket(self,*args,**kwargs):raise ssl.SSLCertVerificationError('invalid cert')
        class BadPin:
            def wrap_socket(self,raw,**kwargs):return raw
        for context in (BadCert(),BadPin()):
            calls.clear()
            with self.assertRaisesRegex(ValueError,'E_RELAY_TLS'):
                setup.wait_relay_tls(trust,timeout=1,connector=connect,context=context)
            self.assertEqual(len(calls),1)

    def test_offline_cli_hash_staging_retry_and_conflict(self):
        content=b'public offline cli fixture';bundle=self.base/'codex-linux-x64-npm-cache.tar';bundle.write_bytes(content)
        sha=hashlib.sha256(content).hexdigest()
        manifest=self.base/'manifest.json';manifest.write_text(json.dumps({'version':1,'bundles':[{'tool':'codex','version':'1.2.3','file':bundle.name,'sha256':sha,'bytes':len(content),'platform':'linux-x64-glibc'}]}))
        records=[{'path':str(bundle),'sha256':sha}]
        config={'manifest':{'path':str(manifest),'sha256':setup.digest(manifest)},'bundles':records}
        source,paths=setup.validate_offline_cli(config)
        boot=SimpleNamespace(check_real=lambda p,allow_missing=False:p,check_root_controlled_parents=lambda p:None)
        dest=self.base/'offline-cli'
        setup.stage_offline_cli(boot,source,paths,config['manifest']['sha256'],records,dest=dest,owner_uid=os.geteuid())
        setup.stage_offline_cli(boot,source,paths,config['manifest']['sha256'],records,dest=dest,owner_uid=os.geteuid())
        self.assertEqual((dest/bundle.name).read_bytes(),content)
        (dest/bundle.name).unlink()
        setup.stage_offline_cli(boot,source,paths,config['manifest']['sha256'],records,dest=dest,owner_uid=os.geteuid())
        self.assertEqual((dest/bundle.name).read_bytes(),content)
        (dest/bundle.name).write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'E_OFFLINE_CONFLICT'):
            setup.stage_offline_cli(boot,source,paths,config['manifest']['sha256'],records,dest=dest,owner_uid=os.geteuid())
        self.assertEqual((dest/bundle.name).read_bytes(),b'changed')
        bundle.write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError,'E_INPUT_HASH'):setup.validate_offline_cli(config)

    def test_offline_cli_rejects_manifest_mismatch_and_existing_empty_directory(self):
        bundle=self.base/'codex-linux-x64-npm-cache.tar';bundle.write_bytes(b'fixture')
        sha=setup.digest(bundle);manifest=self.base/'manifest.json'
        manifest.write_text(json.dumps({'version':1,'bundles':[{'tool':'claude','version':'1.2.3','file':bundle.name,'sha256':sha,'platform':'linux-x64-glibc'}]}))
        config={'manifest':{'path':str(manifest),'sha256':setup.digest(manifest)},'bundles':[{'path':str(bundle),'sha256':sha}]}
        with self.assertRaisesRegex(ValueError,'E_OFFLINE_MANIFEST'):setup.validate_offline_cli(config)
        dest=self.base/'existing';dest.mkdir(mode=0o700)
        boot=SimpleNamespace(check_real=lambda p,allow_missing=False:p,check_root_controlled_parents=lambda p:None)
        with self.assertRaisesRegex(ValueError,'E_OFFLINE_CONFLICT'):
            setup.stage_offline_cli(boot,manifest,[bundle],config['manifest']['sha256'],config['bundles'],dest=dest,owner_uid=os.geteuid())
        self.assertEqual(list(dest.iterdir()),[])

    def test_six_offline_bundles_include_dsh_and_are_hash_checked(self):
        tools=('codex','claude','gemini','qwen','codebuddy','deepseek_harness');records=[];items=[]
        for tool in tools:
            file=self.base/(tool+'-linux-x64-npm-cache.tar');file.write_bytes(tool.encode());sha=setup.digest(file)
            records.append({'path':str(file),'sha256':sha})
            items.append({'tool':tool,'version':'1.2.3','file':file.name,'sha256':sha,'platform':'linux-x64-glibc'})
        manifest=self.base/'index.json';manifest.write_text(json.dumps({'version':1,'bundles':items}))
        config={'manifest':{'path':str(manifest),'sha256':setup.digest(manifest)},'bundles':records}
        self.assertEqual(len(setup.validate_offline_cli(config)[1]),6)
        records[-1]['sha256']='0'*64
        with self.assertRaisesRegex(ValueError,'E_INPUT_HASH'):setup.validate_offline_cli(config)

    def test_codearts_offline_copy_is_private_repeatable_and_conflict_safe(self):
        source=self.base/'official.tar.gz';source.write_bytes(b'public fixture');sha=setup.digest(source)
        dest=self.base/'offline-native-cli'
        boot=SimpleNamespace(check_real=lambda p,allow_missing=False:p,check_root_controlled_parents=lambda p:None)
        setup.stage_codearts_cli(boot,source,sha,dest=dest,owner_uid=os.geteuid())
        setup.stage_codearts_cli(boot,source,sha,dest=dest,owner_uid=os.geteuid())
        target=dest/'codearts-cn-linux-x64-native.tar.gz'
        self.assertEqual(dest.stat().st_mode & 0o777,0o700);self.assertEqual(target.stat().st_mode & 0o777,0o600)
        target.write_bytes(b'different')
        with self.assertRaisesRegex(ValueError,'E_OFFLINE_CONFLICT'):setup.stage_codearts_cli(boot,source,sha,dest=dest,owner_uid=os.geteuid())
        self.assertEqual(target.read_bytes(),b'different')

    def test_fresh_intent_preserves_existing_node_and_resumes_only_same_input(self):
        boot=SimpleNamespace(CONTROL=self.base/'control',ROOT=self.base/'node',
            check_real=lambda p,allow_missing=False:p,check_root_controlled_parents=lambda p:None)
        relay=self.base/'relay';intent=self.base/'private'/'setup.json';config=self.base/'input.json'
        config.write_text('{"v":1}')
        boot.ROOT.mkdir()
        with self.assertRaisesRegex(ValueError,'E_EXISTING_NODE'):
            setup.fresh_intent(boot,config,'a'*64,'https://a.test','https://a.test:9443',intent=intent,relay=relay,owner_uid=os.geteuid(),units=())
        self.assertFalse(intent.exists());boot.ROOT.rmdir()
        setup.fresh_intent(boot,config,'a'*64,'https://a.test','https://a.test:9443',intent=intent,relay=relay,owner_uid=os.geteuid(),units=())
        original=intent.read_bytes();boot.ROOT.mkdir()
        setup.fresh_intent(boot,config,'a'*64,'https://a.test','https://a.test:9443',intent=intent,relay=relay,owner_uid=os.geteuid(),units=())
        with self.assertRaisesRegex(ValueError,'E_SETUP_CONFLICT'):
            setup.fresh_intent(boot,config,'a'*64,'https://other.test','https://a.test:9443',intent=intent,relay=relay,owner_uid=os.geteuid(),units=())
        self.assertEqual(intent.read_bytes(),original)

    def test_real_package_preflight_and_tampered_wheel(self):
        node=os.environ.get('HARMONY_TEST_LINUX_NODE','');loader=Path('/lib64/ld-linux-x86-64.so.2')
        if not node or not loader.is_file():self.skipTest('Linux Node fixture not supplied')
        out=self.base/'release';out.mkdir()
        result=subprocess.run([str(loader),node,str(ROOT/'src/public/control-plane/scripts/package-node.cjs'),
            '--output-directory',str(out)],capture_output=True,text=True,timeout=60)
        self.assertEqual(result.returncode,0,result.stderr)
        package=json.loads(result.stdout);archive=Path(package['archive'])
        artifacts=[]
        for kind in ('node','jdk','harmony-clt'):
            p=self.base/(kind+'.tar');p.write_bytes(('fixture '+kind).encode())
            artifacts.append({'kind':kind,'path':str(p),'sha256':setup.digest(p),'archiveRoot':'jdk-17.0.21+9' if kind=='jdk' else kind})
        runtime=self.base/'runtime.json';runtime.write_text(json.dumps({'version':1,'artifacts':artifacts}))
        wheels=self.base/'wheels';wheels.mkdir();records=[]
        for line in (ROOT/'src/public/control-plane/scripts/requirements-linux.lock').read_text().splitlines():
            if not line or line.startswith('#'):continue
            name,version=line.split('==');filename=name.replace('-','_')+'-'+version+'-py3-none-any.whl'
            p=wheels/filename;p.write_bytes(('fixture '+filename).encode());records.append({'name':filename,'sha256':setup.digest(p)})
        config={'version':1,'package':{'path':str(archive),'sha256':package['sha256']},
            'runtimeManifest':{'path':str(runtime),'sha256':setup.digest(runtime)},'wheelhouse':str(wheels),'wheels':records,
            'pnpmDirectory':str(ROOT/'local/generated/hvigor-pnpm-10.28.2'),'origin':'https://node.example.test',
            'browserOrigin':'','mobilePort':8766}
        file=self.base/'setup.json';file.write_text(json.dumps(config))
        checked=setup.preflight(file);self.assertEqual(checked[5],'https://node.example.test')
        planned=subprocess.run([sys.executable,str(SCRIPT),'--config',str(file)],capture_output=True,text=True,timeout=60)
        self.assertEqual(planned.returncode,0,planned.stderr)
        report=json.loads(planned.stdout.splitlines()[-1])
        self.assertIs(report['ready'],False)
        self.assertEqual([s['id'] for s in report['stages']],['preflight','host','runtime','control','python','warmup','relay','foreman','publicHTTPS'])
        (wheels/records[0]['name']).write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError,'E_WHEEL_HASH'):setup.preflight(file)
        failed=subprocess.run([sys.executable,str(SCRIPT),'--config',str(file)],capture_output=True,text=True,timeout=60)
        self.assertNotEqual(failed.returncode,0)
        self.assertEqual(json.loads(failed.stdout.splitlines()[-1])['stages'][0]['code'],'E_WHEEL_HASH')


if __name__=='__main__':unittest.main()
