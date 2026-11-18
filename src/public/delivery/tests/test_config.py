import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from harmony_delivery.config import load_config

class DeliveryConfigTests(unittest.TestCase):
    def test_ssh_host_key_settings_are_loaded_from_environment(self):
        with patch.dict(os.environ, {
            'SERVER_KNOWN_HOSTS': 'C:/private/known_hosts',
            'SERVER_HOST_KEY_SHA256': 'SHA256:' + 'A' * 43,
        }, clear=True):
            result = load_config()
        self.assertEqual(result['SERVER_KNOWN_HOSTS'], 'C:/private/known_hosts')
        self.assertEqual(result['SERVER_HOST_KEY_SHA256'], 'SHA256:' + 'A' * 43)

    def test_delivery_override_then_common_and_explicit_environment(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); common=root/'common.env'; delivery=root/'delivery.env'
            common.write_text('SERVER_HOST=common-host\nSERVER_PW=common-password\n',encoding='utf-8')
            delivery.write_text('SERVER_HOST=delivery-host\nSERVER_PW=delivery-password\n',encoding='utf-8')
            with patch.dict(os.environ,{'FACTORY_ENV_FILE':str(common),'FACTORY_DELIVERY_ENV_FILE':str(delivery)},clear=True):
                result=load_config(); self.assertEqual(result['SERVER_HOST'],'delivery-host'); self.assertEqual(result['SERVER_PW'],'delivery-password')
                os.environ['SERVER_HOST']='explicit-host'; self.assertEqual(load_config()['SERVER_HOST'],'explicit-host')
                del os.environ['FACTORY_DELIVERY_ENV_FILE']; self.assertEqual(load_config()['SERVER_PW'],'common-password')
    def test_missing_selected_file_does_not_fallback_to_common(self):
        with tempfile.TemporaryDirectory() as directory:
            common=Path(directory)/'common.env';common.write_text('SERVER_HOST=unexpected\n',encoding='utf-8')
            with patch.dict(os.environ,{'FACTORY_ENV_FILE':str(common),'FACTORY_DELIVERY_ENV_FILE':str(Path(directory)/'missing.env')},clear=True):
                self.assertNotIn('SERVER_HOST',load_config())

if __name__ == '__main__': unittest.main()
