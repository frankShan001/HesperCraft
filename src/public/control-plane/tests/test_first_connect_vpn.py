import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'first-connect-vpn.py'
spec = importlib.util.spec_from_file_location('first_connect_vpn', SCRIPT)
vpn = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vpn)


class FirstConnectVpnTests(unittest.TestCase):
    def test_password_rotation_rolls_back_when_daemon_rejects_update(self):
        import json
        old = {'server': '120.46.159.29', 'username': 'harmony-phone', 'password': 'a' * 43}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'state.json').write_text(json.dumps(old))
            with patch.object(vpn.os, 'fchmod', create=True), patch.object(vpn, 'BASE', root), patch.object(vpn, 'CONFIG', root/'swanctl.conf'), patch.object(vpn, 'read_state', return_value=dict(old)), patch.object(vpn, 'call', side_effect=[RuntimeError('rejected'), b'']):
                with self.assertRaises(RuntimeError):
                    vpn.rotate_password()
                self.assertEqual(json.loads((root/'state.json').read_text()), old)
                self.assertEqual((root/'swanctl.conf').read_text(), vpn.swan_config(old['server'], old['password']))

    def test_config_limits_gateway_and_avoids_lease_collision(self):
        config = vpn.swan_config('120.46.159.29', 'a' * 43)
        self.assertIn('local_ts = 10.251.77.1/32', config)
        self.assertIn('addrs = 10.251.77.2-10.251.77.254', config)
        self.assertIn('auth = eap-mschapv2', config)
        self.assertNotIn('0.0.0.0/0', config)
        self.assertNotIn(';', config)

    def test_config_rejects_injection_and_private_server(self):
        for server in ('127.0.0.1', '120.46.159.29\nother', '::1'):
            with self.assertRaises(ValueError):
                vpn.swan_config(server, 'a' * 43)
        with self.assertRaises(ValueError):
            vpn.swan_config('120.46.159.29', 'x\nsecret = injected')

    def test_refresh_validates_before_replacing_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.object(vpn.os, 'fchmod', create=True), patch.object(vpn, 'BASE', root), patch.object(vpn, 'CONFIG', root / 'swanctl.conf'), patch.object(vpn, 'cert_material', return_value=(b'cert', b'key', b'-----BEGIN CERTIFICATE-----\na\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nb\n-----END CERTIFICATE-----', b'ca')), patch.object(vpn, 'call') as call:
                vpn.refresh('120.46.159.29')
                self.assertEqual((root / 'private/server.pem').read_bytes(), b'key')
                self.assertEqual((root / 'public/root-ca.pem').read_bytes(), b'ca')
                self.assertEqual(len(list((root / 'x509ca').glob('intermediate-*.pem'))), 2)
                self.assertIn('--clear', call.call_args.args[0])
            with patch.object(vpn, 'BASE', root), patch.object(vpn, 'cert_material', side_effect=RuntimeError('invalid')):
                with self.assertRaises(RuntimeError):
                    vpn.refresh('120.46.159.29')
                self.assertEqual((root / 'private/server.pem').read_bytes(), b'key')

    def test_firewall_guards_pool_and_is_idempotent(self):
        chains = {'INPUT': [], 'FORWARD': []}
        def fake_call(argv, **kwargs):
            action, chain, *rest = argv[2:]
            if action == '-S':
                return ('\n'.join('-A ' + chain + ' ' + rule for rule in chains[chain])).encode()
            if action == '-N':
                chains[chain] = []
            elif action == '-A':
                chains[chain].append(' '.join(rest))
            elif action == '-I':
                chains[chain].insert(0, ' '.join(rest[1:]))
            return b''
        def fake_run(argv, **kwargs):
            from types import SimpleNamespace
            name = argv[-1]
            if name not in chains:
                return SimpleNamespace(returncode=1, stdout=b'')
            return SimpleNamespace(returncode=0, stdout=fake_call(argv))
        with patch.object(vpn.os, 'geteuid', return_value=0, create=True), patch.object(vpn, 'read_state'), patch.object(vpn.shutil, 'which', return_value='/usr/sbin/iptables'), patch.object(vpn, 'call', side_effect=fake_call), patch.object(vpn.subprocess, 'run', side_effect=fake_run):
            vpn.firewall()
            first = {name: list(rules) for name, rules in chains.items()}
            vpn.firewall()
            self.assertEqual(chains, first)
            self.assertEqual(len(chains['FORWARD']), 2)
            self.assertEqual(chains['HARMONY_FVPN_IN'][-1], '-j DROP')
            self.assertEqual(chains['HARMONY_FVPN_FWD'], ['-j DROP'])

    def test_apparmor_preserves_local_rules_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'local').mkdir()
            names = ('usr.sbin.swanctl', 'usr.sbin.charon-systemd')
            for name in names:
                (root / name).write_text('#include <local/' + name + '>\n')
                (root / 'local' / name).write_text('# existing rule\n')
            with patch.object(vpn.os, 'fchmod', create=True), patch.object(vpn, 'APPARMOR_ROOT', root), patch.object(vpn, 'call') as call:
                vpn.configure_apparmor()
                first = [(root / 'local' / n).read_text() for n in names]
                vpn.configure_apparmor()
                self.assertEqual(first, [(root / 'local' / n).read_text() for n in names])
                self.assertTrue(all(x.startswith('# existing rule\n') for x in first))
                self.assertTrue(all(x.count(vpn.APPARMOR_BEGIN) == 1 for x in first))
                self.assertEqual(call.call_count, 4)

    def test_apparmor_refuses_incomplete_managed_block(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'local').mkdir()
            name = 'usr.sbin.swanctl'
            (root / name).write_text('#include <local/' + name + '>\n')
            (root / 'local' / name).write_text(vpn.APPARMOR_BEGIN + '\n')
            with patch.object(vpn, 'APPARMOR_ROOT', root):
                with self.assertRaisesRegex(RuntimeError, 'conflicting'):
                    vpn.configure_apparmor()


if __name__ == '__main__':
    unittest.main()
