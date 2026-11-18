"""No real device/network; verifies the private signing bridge's fixed scope."""
from pathlib import Path
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from harmony_delivery.device_identity import parse_udid, query_local, query_ssh, IdentityError


class DeviceIdentityTests(unittest.TestCase):
    def test_realistic_and_documented_udid_output(self):
        for identity in ('A1' * 32, '23CADE0C'):
            self.assertEqual(parse_udid('udid of current device is :\n' + identity + '\r\n'), identity)
            self.assertEqual(parse_udid(identity), identity)
        for raw in ('[Fail]'+('a'*64), 'a'*64+'\n'+'b'*64, 'a'*64+'\nnoise', 'not a device', 'x'*5000):
            with self.assertRaises(IdentityError):
                parse_udid(raw)

    def test_explicit_target_no_global_restart_or_enumeration(self):
        calls = []
        hdc = str(Path('/tools/hdc').absolute())
        def run(args):
            calls.append(args)
            return SimpleNamespace(returncode=0, stdout='A1'*32, stderr='')
        self.assertEqual(query_local(hdc, 'known-usb-device', runner=run), 'A1'*32)
        self.assertEqual(calls, [[hdc, '-t', 'known-usb-device', 'shell', 'bm', 'get', '--udid']])
        for target in ('', '../x', 'device;other'):
            with self.assertRaises(IdentityError):
                query_local(hdc, target, runner=run)
        self.assertEqual(len(calls), 1)

    def test_timeout_is_safe_and_ssh_target_is_fixed(self):
        def timeout(args):
            raise subprocess.TimeoutExpired(args, 10)
        with self.assertRaises(IdentityError) as error:
            query_local(str(Path('/tools/hdc').absolute()), 'known-device', runner=timeout)
        self.assertEqual(error.exception.code, 'E_DEVICE_OFFLINE')
        client = SimpleNamespace(close=lambda: None)
        commands = []
        def run(_client, command, timeout):
            commands.append(command)
            return ('A1'*32, '')
        with patch('harmony_delivery.ssh.run', side_effect=run):
            self.assertEqual(query_ssh(connector=lambda: client), 'A1'*32)
        self.assertEqual(len(commands), 2)
        self.assertTrue(all('127.0.0.1:7101' in command for command in commands))
        self.assertTrue(all('kill' not in command and 'list targets' not in command for command in commands))


if __name__ == '__main__':
    unittest.main()
