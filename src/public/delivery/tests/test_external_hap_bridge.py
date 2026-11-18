import io
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest import mock

from harmony_delivery import external_hap_bridge as bridge
from harmony_delivery.external_hap import ExternalHapError


class BridgeTests(unittest.TestCase):
    def request(self):
        return {'taskId': 'task-1', 'project': 'project', 'unsigned': 'unsigned',
                'unsignedSha256': 'a' * 64, 'baseline': 'baseline',
                'baselineSha256': 'b' * 64, 'bundleName': 'com.harmonyfactory.app.a' + 'a' * 16,
                'versionName': '1.0.1', 'versionCode': 2}

    def test_task_id_required_and_forwarded(self):
        request = self.request()
        with mock.patch.object(bridge.sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(json.dumps(request).encode()))), \
                mock.patch.object(bridge, 'sign_external_hap', return_value={'verified': True}) as sign:
            self.assertEqual(bridge.main(), {'ok': True, 'result': {'verified': True}})
            self.assertEqual(sign.call_args.kwargs['task_id'], 'task-1')
        del request['taskId']
        with mock.patch.object(bridge.sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(json.dumps(request).encode()))), \
                mock.patch.object(bridge, 'sign_external_hap') as sign:
            with self.assertRaises(ExternalHapError) as got:
                bridge.main()
            self.assertEqual(got.exception.code, 'E_EXTERNAL_INPUT')
            sign.assert_not_called()

    def test_bridge_failure_emits_only_static_code(self):
        root = Path(__file__).resolve().parents[1]
        env = {**os.environ, 'PYTHONPATH': str(root)}
        result = subprocess.run([sys.executable, '-m', 'harmony_delivery.external_hap_bridge'],
                                input=b'{"unexpected":"value"}', stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, env=env, timeout=10, check=False)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.strip(), b'{"ok":false,"code":"E_EXTERNAL_INPUT","retryable":false}')
        self.assertEqual(result.stderr, b'')
        request=self.request();request['unsignedSha256']='wrong'
        result=subprocess.run([sys.executable,'-m','harmony_delivery.external_hap_bridge'],
                              input=json.dumps(request).encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                              env=env,timeout=10,check=False)
        self.assertEqual(result.returncode,1)
        self.assertEqual(result.stdout.strip(),b'{"ok":false,"code":"E_EXTERNAL_INPUT","retryable":true}')
        self.assertEqual(result.stderr,b'')


if __name__ == '__main__':
    unittest.main()
