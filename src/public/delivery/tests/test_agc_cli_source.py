"""Check the real JSON bridge preserves bounded source fields without AGC calls."""
import io
import json
import unittest
from unittest.mock import patch

from harmony_delivery.signing import agc_cli


class SourceBridgeTests(unittest.TestCase):
    def test_prepare_and_recover_forward_source(self):
        source = {'kind': 'external', 'repository': 'https://example.org/owner/repo',
                  'commit': 'a' * 40, 'subPath': ''}
        for operation in ('prepare', 'recover'):
            with self.subTest(operation=operation):
                value = {'op': operation, 'project': '/work/apps/app-0123456789abcdef',
                         'appId': 'app-0123456789abcdef', 'bundleName': 'com.hespercraft.generated.a0123456789abcdef',
                         'configPath': '/private/agc.json', 'deviceUdid': 'fixture-device',
                         'devecoHome': '/sdk', 'privateRoot': '/private/signing',
                         'workspaceRoot': '/work', 'source': source}
                if operation == 'prepare': value['encryptionConfigDir'] = '/private/crypto'
                config = {'clientId': 'fixture', 'clientSecret': 'never-print', 'projectId': 'project'}
                output = io.StringIO()
                with patch('sys.stdin', io.TextIOWrapper(io.BytesIO(json.dumps(value).encode()))), \
                     patch('sys.stdout', output), patch.object(agc_cli, '_read_config', return_value=config), \
                     patch.object(agc_cli, '_device_allowed', return_value=False), \
                     patch('harmony_delivery.signing.agc.' + operation, return_value={'status': 'prepared'}) as call:
                    self.assertEqual(agc_cli.main(), 0)
                self.assertEqual(call.call_args.kwargs['source'], source)
                self.assertEqual(json.loads(output.getvalue()), {'ok': True, 'data': {'status': 'prepared'}})
                self.assertNotIn('never-print', output.getvalue())


if __name__ == '__main__':
    unittest.main()
