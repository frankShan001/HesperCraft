"""Focused first Courier staging checks; no AGC, cloud node, or device calls."""
import json
from pathlib import Path
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from harmony_delivery.signing.first_courier import BUNDLE, FirstCourierSigningService, build, prepare, stage, warmup
from harmony_delivery.signing.agc_http import AGCError


SOURCE = Path(__file__).resolve().parents[2] / 'courier'
DESCRIPTOR = {
    'version':1,'kind':'harmony-node','nodeId':'00000000-0000-4000-8000-000000000001',
    'name':'isolated-test','apiBase':'https://test.example.net/console/api/v1',
    'consoleUrl':'https://test.example.net:9443/console/',
    'relay':{'host':'test.example.net','port':9100,'serverName':'test.example.net',
             'caPem':'-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n',
             'certSha256':'a'*64},
}


class FirstCourierTests(unittest.TestCase):
    def test_stage_excludes_production_identity_and_rewrites_node(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            result=stage(SOURCE,root,DESCRIPTOR,'app-0123456789abcdef')
            project=Path(result['project'])
            self.assertEqual(result['bundleName'],BUNDLE)
            self.assertEqual(json.loads((project/'AppScope/app.json5').read_text())['app']['bundleName'],BUNDLE)
            self.assertEqual(json.loads((project/'build-profile.json5').read_text())['app']['signingConfigs'],[])
            self.assertEqual(json.loads((project/'entry/src/main/resources/rawfile/relay-trust.json').read_text())['host'],'test.example.net')
            node=(project/'entry/src/main/ets/model/NodeManagement.ts').read_text(encoding='utf-8')
            self.assertIn('https://test.example.net/console/api/v1',node)
            self.assertNotIn('119.3.238.58',node)
            self.assertEqual(json.loads((project/'AppScope/resources/base/element/string.json').read_text(encoding='utf-8'))['string'][0]['value'],'快递员·首连验证')
            self.assertEqual(json.loads((project/'entry/src/main/resources/base/element/string.json').read_text(encoding='utf-8'))['string'][2]['value'],'快递员·首连验证')
            for forbidden in ('local.properties','build','node_modules','.certs'):
                self.assertFalse((project/forbidden).exists())
            FirstCourierSigningService(project,None,workspace_root=root,node='unused')._lab(unsigned=True)
            with self.assertRaises(AGCError):
                stage(SOURCE,root,DESCRIPTOR,'app-0123456789abcdef')

    def test_reject_production_node(self):
        with tempfile.TemporaryDirectory() as folder:
            descriptor=json.loads(json.dumps(DESCRIPTOR))
            descriptor['apiBase']='https://119.3.238.58/console/api/v1'
            with self.assertRaises(AGCError) as raised:
                stage(SOURCE,Path(folder),descriptor)
            self.assertEqual(raised.exception.code,'E_FIRST_COURIER_DESCRIPTOR')
            self.assertEqual(list(Path(folder).iterdir()),[])

    def test_prepare_routes_only_isolated_bundle_to_agc(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            project=Path(stage(SOURCE,root,DESCRIPTOR,'app-0123456789abcdef')['project'])
            private=root/'signing'; config=root/'agc-signing.json'; sdk=root/'sdk'
            with patch('harmony_delivery.signing.agc_cli._read_config',return_value={
                'clientId':'test-client','clientSecret':'test-secret','projectId':'test-project',
                'allowDeviceRegistration':False}), patch('harmony_delivery.signing.agc.prepare',
                    return_value={'status':'prepared','buildProfilePath':str(project/'build-profile.json5')}) as agc:
                result=prepare(project,root,private,config,sdk,'0123456789ABCDEF')
            self.assertEqual(result['status'],'prepared')
            self.assertEqual(agc.call_args.kwargs['bundle_name'],BUNDLE)
            self.assertEqual(agc.call_args.kwargs['source'], {'kind':'courier'})
            self.assertEqual(agc.call_args.kwargs['validator_factory'],FirstCourierSigningService)
            self.assertEqual(agc.call_args.kwargs['required_acls'],('ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM',))
            self.assertNotEqual(agc.call_args.kwargs['bundle_name'],'com.example.courier')

    def test_workshop_build_uses_own_identity_and_normal_debug_profile(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            result=stage(SOURCE,root,DESCRIPTOR,'app-0123456789abcdef',workshop=True)
            project=Path(result['project'])
            self.assertEqual(result,stage(SOURCE,root,DESCRIPTOR,'app-0123456789abcdef',workshop=True))
            self.assertEqual(result['bundleName'],'com.harmonyfactory.courier.n0123456789abcdef')
            self.assertEqual(json.loads((project/'AppScope/resources/base/element/string.json').read_text(encoding='utf-8'))['string'][0]['value'],'快递员')
            with patch('harmony_delivery.signing.agc_cli._read_config',return_value={
                    'clientId':'example','clientSecret':'fixture','projectId':'selected','allowDeviceRegistration':False}), patch(
                    'harmony_delivery.signing.agc.prepare',return_value={'status':'prepared'}) as agc:
                prepare(project,root,root/'signing',root/'agc.json',root/'sdk','0123456789ABCDEF')
                self.assertEqual(agc.call_args.kwargs['required_bundle'], result['bundleName'])
                self.assertEqual(agc.call_args.kwargs['required_acls'], ())

    def test_artifact_receipt_requires_verification(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            project=Path(stage(SOURCE,root,DESCRIPTOR,'app-0123456789abcdef')['project'])
            output=project/'entry/build/default/outputs/default/entry-default-signed.hap'
            output.parent.mkdir(parents=True)
            with zipfile.ZipFile(output, 'w') as archive:
                archive.writestr('resources/rawfile/relay-trust.json', (project/'entry/src/main/resources/rawfile/relay-trust.json').read_bytes())
            node=root/'node';node.write_bytes(b'node')
            java=root/'java';(java/'bin').mkdir(parents=True);(java/'bin/java').write_bytes(b'java')
            home=root/'home';home.mkdir()
            with patch('harmony_delivery.signing.first_courier.prepare',return_value={'status':'prepared'}), \
                 patch('harmony_delivery.signing.first_courier._official_verify',side_effect=AGCError('E_FIRST_COURIER_VERIFY')), \
                 patch('harmony_delivery.sdk_layout.sdk_layout',return_value={'hvigor':root/'hvigor'}):
                with self.assertRaises(AGCError):
                    build(project,root,root/'signing',root/'config.json',root/'sdk',node,java,home,'0123456789ABCDEF')
            self.assertFalse((project/'artifact.json').exists())
            with patch('harmony_delivery.signing.first_courier.prepare',return_value={'status':'prepared'}), \
                 patch('harmony_delivery.signing.first_courier._official_verify',return_value=('1.17.0',1000037)), \
                 patch('harmony_delivery.sdk_layout.sdk_layout',return_value={'hvigor':root/'hvigor'}):
                result=build(project,root,root/'signing',root/'config.json',root/'sdk',node,java,home,'0123456789ABCDEF')
            self.assertTrue(result['verified'])
            self.assertEqual(result['bundleName'],BUNDLE)
            self.assertEqual(len(result['deviceUdIDHash']),64)
            self.assertEqual(json.loads((project/'artifact.json').read_text())['sha256'],result['sha256'])

    def test_unsigned_warmup_requires_unsigned_only(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            project=Path(stage(SOURCE,root,DESCRIPTOR,'app-0123456789abcdef')['project'])
            output=project/'entry/build/default/outputs/default/entry-default-unsigned.hap'
            output.parent.mkdir(parents=True)
            with zipfile.ZipFile(output, 'w') as archive:
                archive.writestr('resources/rawfile/relay-trust.json', (project/'entry/src/main/resources/rawfile/relay-trust.json').read_bytes())
            node=root/'node';node.write_bytes(b'node')
            java=root/'java';(java/'bin').mkdir(parents=True);(java/'bin/java').write_bytes(b'java')
            home=root/'home';home.mkdir()
            with patch('harmony_delivery.sdk_layout.sdk_layout',return_value={'hvigor':root/'hvigor'}), \
                 patch('harmony_delivery.signing.first_courier.subprocess.run') as run:
                run.return_value.returncode=0
                result=warmup(project,root,root/'sdk',node,java,home)
            self.assertEqual(result['status'],'unsigned_ready')
            self.assertEqual(result['bundleName'],BUNDLE)
            (output.parent/'entry-default-signed.hap').write_bytes(b'bad')
            with patch('harmony_delivery.sdk_layout.sdk_layout',return_value={'hvigor':root/'hvigor'}), \
                 patch('harmony_delivery.signing.first_courier.subprocess.run') as run:
                run.return_value.returncode=0
                with self.assertRaises(AGCError):
                    warmup(project,root,root/'sdk',node,java,home)


if __name__=='__main__': unittest.main()
