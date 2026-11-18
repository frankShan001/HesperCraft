import contextlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from harmony_delivery import cli
from harmony_delivery.signing.factory import FactorySigningService
from harmony_delivery.signing.deveco import SigningError
from harmony_delivery.environment import inspect_environment
from harmony_delivery.courier_update import CourierUpdateService, UpdateError


class FactoryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name); self.work = self.root/'workspaces'; self.project = self.work/'apps'/'app-1234567890abcdef'
        (self.project/'AppScope').mkdir(parents=True); (self.project/'entry/src/main').mkdir(parents=True)
        self.write(self.project/'app-definition.json', {'version':1,'appId':'app-1234567890abcdef','bundleName':'com.harmonyfactory.app.a1234567890abcdef','name':'天气','createdAt':'2026-11-03T12:00:00Z'})
        self.write(self.project/'AppScope/app.json5', {'app':{'bundleName':'com.harmonyfactory.app.a1234567890abcdef'}})
        self.write(self.project/'entry/src/main/module.json5', {'module':{}})
        self.unsigned = {'app':{'signingConfigs':[], 'products':[{'name':'default'}]}}
        self.write(self.project/'build-profile.json5', self.unsigned)
        self.home = self.root/'studio'
        for name in ('tools/hvigor/bin/hvigorw.js','sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'):
            p=self.home/name; p.parent.mkdir(parents=True,exist_ok=True); p.write_text('tool')
        self.package=self.root/'package'; (self.package/'bin').mkdir(parents=True)
        self.write(self.package/'package.json', {'name':'@deveco/deveco-cli','version':'1.3.10','bin':{'devecocli':'bin/cli.js'}})
        (self.package/'bin/cli.js').write_text('tool')
        self.calls=[]; self.checks=[]
        self.service=FactorySigningService(self.project,self.home,workspace_root=self.work,package_root=self.package,
                                           node='node',runner=self.runner,profile_checker=lambda *a:self.checks.append(a))
    def write(self,path,data): path.write_text(json.dumps(data),encoding='utf-8')
    def runner(self,args,**kwargs):
        self.calls.append(args)
        if 'generate' in args:
            (self.project/'profile.p7b').write_bytes(b'profile')
            self.write(self.project/'build-profile.json5',{'app':{'signingConfigs':[{'name':'debug','material':{'profile':'profile.p7b'}}],'products':[{'name':'default','signingConfig':'debug'}]}})
        return subprocess.CompletedProcess(args,0,b'Current user: SECRET\n',b'')
    def test_new_sign_once_and_content_check(self):
        result=self.service.prepare()
        self.assertEqual(result['status'],'prepared'); self.assertEqual(self.checks[0][1:],('com.harmonyfactory.app.a1234567890abcdef', []))
        self.assertNotIn('SECRET',json.dumps(result))
        self.write(self.project/'build-profile.json5',self.unsigned)
        with self.assertRaises(SigningError): self.service.prepare()
        self.assertEqual(sum('generate' in c for c in self.calls),1)
    def test_new_identity_must_match_own_app_id(self):
        definition=self.project/'app-definition.json'; app=self.project/'AppScope/app.json5'
        bundle='com.hespercraft.generated.a1234567890abcdef'
        data=json.loads(definition.read_text(encoding='utf-8')); data['bundleName']=bundle; self.write(definition,data)
        self.write(app,{'app':{'bundleName':bundle}})
        self.assertEqual(self.service._lab(unsigned=True)[0],self.project)
        data['bundleName']='com.hespercraft.generated.afedcba0987654321'; self.write(definition,data)
        self.write(app,{'app':{'bundleName':data['bundleName']}})
        with self.assertRaises(SigningError): self.service._lab(unsigned=True)

    def test_reject_existing_or_wrong_identity_without_cli(self):
        self.write(self.project/'AppScope/app.json5', {'app':{'bundleName':'com.example.courier'}})
        with self.assertRaises(SigningError): self.service.prepare()
        self.assertEqual(self.calls,[])
    def test_prepare_app_cli_routes_and_redacts(self):
        with patch('harmony_delivery.signing.factory.FactorySigningService') as constructor, contextlib.redirect_stdout(io.StringIO()) as out:
            constructor.return_value.prepare.return_value = {'status':'prepared', 'buildProfilePath':'private-node-path'}
            self.assertEqual(cli.main(['signing','prepare-app','--project',str(self.project),'--deveco-home',str(self.home)]),0)
            self.assertEqual(json.loads(out.getvalue())['status'],'prepared')
            constructor.return_value.prepare.assert_called_once()

    def test_definition_rejects_extra_or_duplicate_fields(self):
        path=self.project/'app-definition.json'
        original=path.read_text(encoding='utf-8')
        for content in (original[:-1]+', "extra":1}', original[:-1]+', "version":1}'):
            path.write_text(content,encoding='utf-8')
            with self.assertRaises(SigningError): self.service.prepare()
            self.assertEqual(self.calls,[])

    def test_environment_redacts(self):
        output=inspect_environment(self.home,signing_service=self.service)
        self.assertEqual(next(c for c in output['checks'] if c['code']=='OFFICIAL_AUTH')['status'],'ready')
        self.assertNotIn('SECRET',json.dumps(output)); self.assertNotIn(str(self.root),json.dumps(output))

    def test_private_cli_package_root_is_explicit_and_absolute(self):
        with patch.dict(os.environ, {'DEVECO_CLI_PACKAGE_ROOT':str(self.package)}):
            service=FactorySigningService(self.project,self.home,workspace_root=self.work,node='node')
            self.assertEqual(service._tool(),(self.package/'bin/cli.js').resolve())
        with patch.dict(os.environ, {'DEVECO_CLI_PACKAGE_ROOT':'relative/package'}):
            service=FactorySigningService(self.project,self.home,workspace_root=self.work,node='node')
            with self.assertRaises(SigningError) as caught: service._tool()
            self.assertEqual(caught.exception.code,'E_SIGNING_TOOL')

    def test_official_toolchain_env_selects_clt_and_discards_conflicting_studio_paths(self):
        clt=self.root/'command-line-tools'
        for name in ('hvigor/bin/hvigorw.js','sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'):
            item=clt/name;item.parent.mkdir(parents=True,exist_ok=True);item.write_text('tool')
        (clt/'version.txt').write_text('# Version: 6.0.2.200\n')
        jdk=self.root/'jdk'
        (jdk/'bin').mkdir(parents=True)
        for name in ('java','java.exe'):(jdk/'bin'/name).write_text('tool')
        captured=[]
        def runner(args,**kwargs):
            captured.append(kwargs['env'])
            return subprocess.CompletedProcess(args,0,b'Not logged in\n',b'')
        service=FactorySigningService(self.project,clt,workspace_root=self.work,package_root=self.package,
                                      node='node',runner=runner)
        with patch.dict(os.environ, {'JAVA_HOME':str(jdk),'DEVECO_CLI_STUDIO_PATH':str(self.home),
                                  'DEVECO_CLI_CLT_PATH':str(self.home),'DEVECO_HOME':str(self.home),
                                  'DEVECO_PATH':str(self.home),'DEVECO_CLI_DISABLE_UPDATE':'1'}):
            self.assertEqual(service._run(['auth','status'])[0],0)
        env=captured[0]
        self.assertEqual(env['DEVECO_CLI_CLT_PATH'],str(clt.resolve()))
        self.assertNotIn('DEVECO_CLI_STUDIO_PATH',env)
        self.assertNotIn('DEVECO_HOME',env)
        self.assertNotIn('DEVECO_PATH',env)
        self.assertEqual(env['JAVA_HOME'],str(jdk.resolve()))
        self.assertNotIn('DEVECO_CLI_DISABLE_UPDATE',env)

    def test_official_toolchain_env_selects_studio_without_inherited_clt(self):
        captured=[]
        def runner(args,**kwargs):
            captured.append(kwargs['env'])
            return subprocess.CompletedProcess(args,0,b'Not logged in\n',b'')
        self.service.runner=runner
        with patch.dict(os.environ, {'DEVECO_CLI_CLT_PATH':'/wrong/clt','DEVECO_HOME':'/wrong/studio',
                                  'DEVECO_PATH':'/wrong/path','JAVA_HOME':''}):
            self.assertEqual(self.service._run(['auth','status'])[0],0)
        env=captured[0]
        self.assertEqual(env['DEVECO_CLI_STUDIO_PATH'],str(self.home.resolve()))
        self.assertNotIn('DEVECO_CLI_CLT_PATH',env)
        self.assertEqual(env['DEVECO_HOME'],str(self.home.resolve()))


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup); root=Path(self.tmp.name)
        self.manifest=root/'manifest.json'; self.receipt=root/'receipt.json'
        self.m={'bundleName':'com.harmonyfactory.courier.firstconnect','version':'1.8.0','versionCode':1000019,'notes':'notes','sha256':'a'*64,
                'baselineVersion':'1.7.1','baselineVersionCode':1000017,'baselineSha256':'b'*64,'hap':str(root/'new.hap'),'baselineHap':str(root/'old.hap')}
        self.manifest.write_text(json.dumps(self.m)); self.service=CourierUpdateService(self.manifest,self.receipt,str(root/'studio'))
    def patches(self):
        return patch.multiple('harmony_delivery.courier_update.upgrade_courier',
            _pack_info=lambda *a: {}, check_upgrade=lambda *a,**k:{'verified':True,'sha256':'a'*64})
    def test_safe_check_and_preflight_no_device(self):
        with self.patches(), patch('harmony_delivery.courier_update.upgrade_courier.dispatch_upgrade') as send:
            self.assertTrue(self.service.preflight()['verified']); self.assertNotIn('baselineHap',self.service.check()); send.assert_not_called()
    def test_uncertain_dispatch_permanently_blocks_repeat(self):
        with self.patches(), patch('harmony_delivery.courier_update.upgrade_courier.dispatch_upgrade', side_effect=RuntimeError()) as send:
            for expected in ('E_UPDATE_UNCERTAIN','E_UPDATE_ALREADY_ATTEMPTED'):
                with self.assertRaises(UpdateError) as caught: self.service.dispatch()
                self.assertEqual(caught.exception.code,expected)
            self.assertEqual(send.call_count,1); self.assertEqual(self.service.status()['status'],'dispatching')
    def test_proven_pre_dispatch_failure_records_failed_and_blocks_repeat(self):
        from harmony_delivery.upgrade_courier import UpgradeError
        self.service.local_hdc=True
        with self.patches(), patch('harmony_delivery.courier_update.upgrade_courier.dispatch_upgrade', side_effect=UpgradeError('E_UPDATE_PRE_DISPATCH','offline')) as send:
            with self.assertRaises(UpdateError) as caught:self.service.dispatch(phone_package_id='c'*64)
            self.assertEqual(caught.exception.code,'E_UPDATE_PRE_DISPATCH')
            self.assertEqual(self.service.status()['status'],'failed')
            self.assertEqual(json.loads(self.receipt.read_text())['verificationError'],'E_UPDATE_PRE_DISPATCH')
            with self.assertRaises(UpdateError):self.service.dispatch(phone_package_id='c'*64)
            self.assertEqual(send.call_count,1)
    def test_success_dispatched_cannot_repeat(self):
        with self.patches(), patch('harmony_delivery.courier_update.upgrade_courier.dispatch_upgrade') as send:
            self.assertEqual(self.service.dispatch()['status'],'dispatched')
            with self.assertRaises(UpdateError): self.service.dispatch()
            self.assertEqual(send.call_count,1)
    def test_bundle_is_required_and_bound_across_update(self):
        bundle = self.m['bundleName']
        with patch('harmony_delivery.courier_update.upgrade_courier._pack_info') as pack,              patch('harmony_delivery.courier_update.upgrade_courier.check_upgrade', return_value={'verified': True, 'sha256': 'a'*64}) as check,              patch('harmony_delivery.courier_update.upgrade_courier.dispatch_upgrade') as dispatch:
            self.service.dispatch()
            self.assertEqual(pack.call_args.args[-1], bundle)
            self.assertEqual(check.call_args.kwargs['bundle_name'], bundle)
            self.assertEqual(dispatch.call_args.kwargs['bundle_name'], bundle)
        self.receipt.write_text(json.dumps({'status':'dispatched','sha256':'a'*64,'bundleName':'com.example.courier'}))
        with self.assertRaises(UpdateError): self.service.status()
        self.m.pop('bundleName'); self.manifest.write_text(json.dumps(self.m))
        with self.assertRaises(UpdateError): self.service.check()

    def test_invalid_manifest_blocks(self):
        self.m['baselineVersion']='invalid'; self.manifest.write_text(json.dumps(self.m))
        with self.assertRaises(UpdateError): self.service.check()

    def test_adopt_only_verified_matching_baseline(self):
        next_manifest=self.manifest.parent/'next.json'; next_receipt=self.manifest.parent/'next-receipt.json'
        next_data={**self.m, 'version':'1.9.0', 'versionCode':1000020, 'sha256':'c'*64,
                   'baselineVersion':'1.8.0', 'baselineVersionCode':1000019, 'baselineSha256':'a'*64}
        next_manifest.write_text(json.dumps(next_data))
        with self.assertRaises(UpdateError): self.service.adopt_verified(next_manifest,next_receipt)
        self.service._save({'status':'verified','sha256':'a'*64,'bundleName':self.m['bundleName']})
        self.assertEqual(self.service.adopt_verified(next_manifest,next_receipt)['status'],'available')
        with self.assertRaises(UpdateError): self.service.adopt_verified(next_manifest,next_receipt)
