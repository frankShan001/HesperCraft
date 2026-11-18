"""Local SSH host-key persistence tests; no network or machine credentials are used."""

from pathlib import Path
import stat
import tempfile
import unittest

import paramiko
import os

from harmony_delivery import ssh


class FakeClient:
    def __init__(self):
        self.host_keys = paramiko.HostKeys()

    def get_host_keys(self):
        return self.host_keys


class SshHostKeyTests(unittest.TestCase):
    def test_first_seen_key_is_private_and_persisted_for_stable_host_alias(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "private" / "known_hosts"
            alias = ssh.host_key_name("node.example", 2222)
            key = paramiko.RSAKey.generate(1024)
            client = FakeClient()
            policy = ssh.TOFUHostKeyPolicy(path, "", alias, paramiko)
            policy.missing_host_key(client, alias, key)

            self.assertTrue(path.is_file())
            if os.name != "nt":
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
                self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)
            loaded = paramiko.HostKeys()
            loaded.load(str(path))
            self.assertEqual(loaded.lookup(alias)[key.get_name()].asbytes(), key.asbytes())
            self.assertFalse(Path(str(path) + ".lock").exists())

    def test_pin_mismatch_does_not_save_key(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "known_hosts"
            alias = "node.example"
            key = paramiko.RSAKey.generate(1024)
            policy = ssh.TOFUHostKeyPolicy(path, "SHA256:" + "A" * 43, alias, paramiko)
            with self.assertRaisesRegex(ValueError, "E_SSH_HOSTKEY_PIN"):
                policy.missing_host_key(FakeClient(), alias, key)
            self.assertFalse(path.exists())
            self.assertFalse(Path(str(path) + ".lock").exists())

    def test_seen_host_cannot_silently_rotate_or_add_a_key_type(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "known_hosts"
            alias = "node.example"
            original = paramiko.RSAKey.generate(1024)
            changed = paramiko.RSAKey.generate(1024)
            ssh._store_tofu_key(path, alias, original, paramiko)
            with self.assertRaisesRegex(ValueError, "E_SSH_HOSTKEY_CHANGED"):
                ssh._store_tofu_key(path, alias, changed, paramiko)
            loaded = paramiko.HostKeys()
            loaded.load(str(path))
            self.assertEqual(loaded.lookup(alias)[original.get_name()].asbytes(), original.asbytes())

    def test_explicit_pin_rejects_conflicting_known_host_before_connect(self):
        key = paramiko.RSAKey.generate(1024)
        known = paramiko.HostKeys()
        known.add('node.example', key.get_name(), key)
        with self.assertRaisesRegex(ValueError, 'E_SSH_HOSTKEY_PIN'):
            ssh.verify_known_host_pin(known, 'node.example', 'SHA256:' + 'A' * 43)

    def test_path_rejects_symlink_before_resolving_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "target"
            target.write_text("fixture", encoding="utf-8")
            link = root / "known_hosts"
            try:
                link.symlink_to(target)
            except (OSError, NotImplementedError):
                self.skipTest("symlink creation is unavailable on this host")
            with self.assertRaisesRegex(ValueError, "E_SSH_KNOWN_HOSTS"):
                ssh._ensure_private_path(link)


if __name__ == "__main__":
    unittest.main()
