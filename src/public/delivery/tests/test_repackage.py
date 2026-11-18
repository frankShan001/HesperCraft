"""Verified re-signing preserves application payload, version and signing inputs."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
import uuid
import zipfile
from harmony_delivery.repackage import repackage


class RepackageTests(unittest.TestCase):
    def test_unstructured_input_is_rejected_before_any_signing(self):
        for value in (None, [], {}, {'candidate': '../outside.hap'}):
            with self.assertRaises(ValueError):
                repackage(value)

    @unittest.skipUnless(os.environ.get('HARMONY_REPACKAGE_PROJECT'), 'explicit existing SDK fixture required')
    def test_real_sdk_retains_payload_version_and_signing_inputs(self):
        import json5
        project=Path(os.environ['HARMONY_REPACKAGE_PROJECT']).resolve(strict=True)
        workspace=project.parent.parent
        self.assertEqual(project.parent.name,'apps')
        candidate=project/'entry/build/default/outputs/default/entry-default-signed.hap'
        digest=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
        with zipfile.ZipFile(candidate) as source:
            app=json.loads(source.read('pack.info'))['summary']['app']
            content={n:hashlib.sha256(source.read(n)).hexdigest() for n in source.namelist()}
        config=json5.loads((project/'build-profile.json5').read_text(encoding='utf-8'))
        inputs={project/'build-profile.json5'}
        for entry in config['app']['signingConfigs']:
            for name in ('storeFile','certpath','profile'):
                value=entry['material'].get(name)
                if value:inputs.add((project/value).resolve(strict=True))
        before={str(p):digest(p) for p in inputs}
        task_id='repackage-proof-'+uuid.uuid4().hex
        output=None
        try:
            artifacts=workspace/'external-artifacts';artifacts.mkdir(exist_ok=True)
            with tempfile.TemporaryDirectory(prefix='repackage-input-',dir=artifacts) as temp:
                staged=Path(temp)/'input.hap';shutil.copyfile(candidate,staged)
                result=repackage({'project':str(project),'candidate':str(staged),'sha256':digest(candidate),
                    'baseline':str(candidate),'baselineSha256':digest(candidate),'bundleName':app['bundleName'],
                    'versionName':app['version']['name'],'versionCode':app['version']['code'],
                    'devecoHome':os.environ['HARMONY_REPACKAGE_SDK'],'workspaceRoot':str(workspace),'taskId':task_id})
            self.assertTrue(result['verified']);output=Path(result['path'])
            with zipfile.ZipFile(output) as signed:
                self.assertEqual(content,{n:hashlib.sha256(signed.read(n)).hexdigest() for n in signed.namelist()})
            self.assertEqual({str(p):digest(p) for p in inputs},before)
        finally:
            if output:
                folder=output.parent
                marker=json.loads((folder/'owner.json').read_bytes())
                self.assertEqual(marker['taskId'],task_id)
                self.assertEqual(folder.parent,workspace)
                self.assertTrue(folder.name.startswith('external-sign-'))
                shutil.rmtree(folder)


if __name__=='__main__':unittest.main()
