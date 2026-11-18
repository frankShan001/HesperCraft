from __future__ import annotations

import contextlib
import hashlib
import io
import ipaddress
import json
import os
import stat
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.x509.oid import ExtendedKeyUsageOID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import pairing


class PairingCliTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name) / "pairing"

    def run_cli(self, *args: str) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = pairing.main([*args])
        return code, stdout.getvalue(), stderr.getvalue()

    def initialize(self) -> tuple[dict, dict, dict]:
        result = self.run_cli(
            "init",
            "--directory",
            str(self.directory),
            "--host",
            "203.0.113.17",
            "--port",
            "9100",
        )
        self.assertEqual(result[0], 0, result[2])
        state = json.loads((self.directory / "relay-state.json").read_text(encoding="utf-8"))
        foreman = json.loads((self.directory / "foreman-pairing.json").read_text(encoding="utf-8"))
        trust = json.loads((self.directory / "trust.json").read_text(encoding="utf-8"))
        initial_code = (self.directory / "pairing-code.txt").read_text(encoding="utf-8").strip()
        self.assertNotIn(initial_code, result[1])
        return state, foreman, trust

    def test_init_cert_chain_fingerprint_and_scoped_documents(self) -> None:
        state, foreman, trust = self.initialize()
        ca_cert = x509.load_pem_x509_certificate((self.directory / "ca.pem").read_bytes())
        server_cert = x509.load_pem_x509_certificate((self.directory / "server-cert.pem").read_bytes())
        ca_key = serialization.load_pem_private_key((self.directory / "ca-key.pem").read_bytes(), password=None)
        server_key = serialization.load_pem_private_key((self.directory / "server-key.pem").read_bytes(), password=None)

        self.assertEqual(ca_key.key_size, 3072)
        self.assertEqual(server_key.key_size, 3072)
        self.assertEqual(server_cert.issuer, ca_cert.subject)
        ca_key.public_key().verify(
            server_cert.signature,
            server_cert.tbs_certificate_bytes,
            padding.PKCS1v15(),
            server_cert.signature_hash_algorithm,
        )
        san = server_cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        self.assertIn(ipaddress.ip_address("203.0.113.17"), san.get_values_for_type(x509.IPAddress))
        self.assertIn("harmony-factory.local", san.get_values_for_type(x509.DNSName))
        self.assertEqual(
            server_cert.fingerprint(hashes.SHA256()).hex(),
            foreman["serverCertSha256"],
        )
        self.assertEqual(foreman["serverCertSha256"], trust["serverCertSha256"])
        self.assertLessEqual(
            abs((server_cert.not_valid_before_utc - datetime.now(timezone.utc)).total_seconds()), 5 * 60 + 10
        )
        self.assertEqual((server_cert.not_valid_after_utc - server_cert.not_valid_before_utc).days, 90)
        self.assertEqual((ca_cert.not_valid_after_utc - ca_cert.not_valid_before_utc).days, 1825)
        self.assertEqual(foreman["role"], "foreman")
        self.assertEqual(trust.keys(), {"version", "host", "port", "serverName", "ca", "serverCertSha256"})
        self.assertEqual(state.keys(), {"version", "credentials", "invitations", "proxy"})
        credential = state["credentials"][0]
        self.assertEqual(credential["role"], "foreman")
        self.assertEqual(credential["tokenHash"], hashlib.sha256(foreman["token"].encode()).hexdigest())
        self.assertNotIn(foreman["token"], json.dumps(state))
        self.assertNotIn(foreman["token"], json.dumps(trust))
        self.assertNotIn(credential["credentialId"], json.dumps(trust))
        self.assertNotIn(credential["ownerId"], json.dumps(trust))
        self.assertEqual(state["proxy"], {"ownerId": credential["ownerId"], "deviceId": credential["deviceId"]})
        self.assertEqual(foreman["ownerId"], state["proxy"]["ownerId"])
        self.assertEqual(foreman["deviceId"], state["proxy"]["deviceId"])
        self.assertEqual(len(state["invitations"]), 1)
        initial_invitation = state["invitations"][0]
        initial_code = (self.directory / "pairing-code.txt").read_text(encoding="utf-8").strip()
        self.assertEqual(initial_invitation["codeHash"], hashlib.sha256(initial_code.encode()).hexdigest())
        self.assertEqual(initial_invitation["ownerId"], state["proxy"]["ownerId"])
        self.assertEqual(initial_invitation["deviceId"], state["proxy"]["deviceId"])
        self.assertEqual(initial_invitation["role"], "courier")
        self.assertFalse(initial_invitation["used"])
        self.assertNotIn(initial_code, json.dumps(state))
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(self.directory.stat().st_mode), 0o700)
            for name in (
                "server-key.pem",
                "ca-key.pem",
                "relay-state.json",
                "foreman-pairing.json",
                "trust.json",
                "pairing-code.txt",
            ):
                self.assertEqual(stat.S_IMODE((self.directory / name).stat().st_mode), 0o600)

    def test_init_refuses_existing_state_without_overwriting(self) -> None:
        self.initialize()
        original = (self.directory / "relay-state.json").read_bytes()
        result = self.run_cli("init", "--directory", str(self.directory), "--host", "203.0.113.17")
        self.assertEqual(result[0], 1)
        self.assertEqual((self.directory / "relay-state.json").read_bytes(), original)

    def test_invite_expiry_and_reissue_invalidates_prior_code(self) -> None:
        self.initialize()
        before_ms = int(time.time() * 1000)
        first = self.run_cli("invite", "--directory", str(self.directory), "--minutes", "10")
        self.assertEqual(first[0], 0, first[2])
        first_code = (self.directory / "pairing-code.txt").read_text(encoding="utf-8").strip()
        state = json.loads((self.directory / "relay-state.json").read_text(encoding="utf-8"))
        first_invitation = state["invitations"][1]
        self.assertEqual(first_invitation["codeHash"], hashlib.sha256(first_code.encode()).hexdigest())
        self.assertGreaterEqual(first_invitation["expiresAt"], before_ms + 9 * 60_000)
        self.assertLessEqual(first_invitation["expiresAt"], before_ms + 10 * 60_000 + 1000)
        self.assertFalse(first_invitation["used"])
        self.assertTrue(state["invitations"][0]["used"])
        self.assertNotIn(first_code, json.dumps(state))
        self.assertNotIn(first_code, first[1])

        second = self.run_cli("invite", "--directory", str(self.directory), "--minutes", "2")
        self.assertEqual(second[0], 0, second[2])
        second_code = (self.directory / "pairing-code.txt").read_text(encoding="utf-8").strip()
        state = json.loads((self.directory / "relay-state.json").read_text(encoding="utf-8"))
        self.assertNotEqual(first_code, second_code)
        self.assertTrue(state["invitations"][0]["used"])
        self.assertTrue(state["invitations"][1]["used"])
        self.assertFalse(state["invitations"][2]["used"])
        self.assertEqual(state["invitations"][2]["role"], "courier")
        self.assertEqual(state["invitations"][2]["ownerId"], state["proxy"]["ownerId"])
        self.assertEqual(state["invitations"][2]["deviceId"], state["proxy"]["deviceId"])
        self.assertNotIn(second_code, json.dumps(state))
        self.assertNotIn(second_code, second[1])

        expired = dict(state["invitations"][1], expiresAt=before_ms - 1)
        self.assertLess(expired["expiresAt"], int(time.time() * 1000))

    def test_revoke_marks_all_credentials_for_role(self) -> None:
        state, _, _ = self.initialize()
        old_code = (self.directory / "pairing-code.txt").read_text(encoding="utf-8").strip()
        state["credentials"].append(
            {
                "credentialId": "courier-credential",
                "tokenHash": "a" * 64,
                "ownerId": state["credentials"][0]["ownerId"],
                "deviceId": "courier-device",
                "role": "courier",
                "revoked": False,
            }
        )
        (self.directory / "relay-state.json").write_text(json.dumps(state), encoding="utf-8")
        result = self.run_cli("revoke", "--directory", str(self.directory), "--role", "courier")
        self.assertEqual(result[0], 0, result[2])
        updated = json.loads((self.directory / "relay-state.json").read_text(encoding="utf-8"))
        self.assertTrue(updated["credentials"][1]["revoked"])
        self.assertFalse(updated["credentials"][0]["revoked"])
        self.assertTrue(updated["invitations"][0]["used"])
        self.assertFalse((self.directory / "pairing-code.txt").exists())

        retry = self.run_cli("invite", "--directory", str(self.directory))
        self.assertEqual(retry[0], 0, retry[2])
        new_code = (self.directory / "pairing-code.txt").read_text(encoding="utf-8").strip()
        refreshed = json.loads((self.directory / "relay-state.json").read_text(encoding="utf-8"))
        self.assertNotEqual(old_code, new_code)
        self.assertTrue(refreshed["invitations"][0]["used"])
        self.assertFalse(refreshed["invitations"][1]["used"])

    def test_revoke_courier_invalidates_initial_invite_without_credentials(self) -> None:
        state, _, _ = self.initialize()
        self.assertFalse(any(item["role"] == "courier" for item in state["credentials"]))
        old_code = (self.directory / "pairing-code.txt").read_text(encoding="utf-8").strip()
        result = self.run_cli("revoke", "--directory", str(self.directory), "--role", "courier")
        self.assertEqual(result[0], 0, result[2])
        updated = json.loads((self.directory / "relay-state.json").read_text(encoding="utf-8"))
        self.assertTrue(updated["invitations"][0]["used"])
        self.assertEqual(updated["invitations"][0]["codeHash"], hashlib.sha256(old_code.encode()).hexdigest())
        self.assertFalse((self.directory / "pairing-code.txt").exists())

    def test_state_lock_prevents_invite_or_revoke_overwrite(self) -> None:
        self.initialize()
        state_path = self.directory / "relay-state.json"
        original = state_path.read_bytes()
        lock_path = self.directory / "relay-state.json.lock"
        lock_path.write_text("held by another process", encoding="utf-8")

        invite_result = self.run_cli("invite", "--directory", str(self.directory))
        revoke_result = self.run_cli("revoke", "--directory", str(self.directory), "--role", "foreman")
        self.assertEqual(invite_result[0], 1)
        self.assertEqual(revoke_result[0], 1)
        self.assertIn("E_PAIRING_BUSY", invite_result[2])
        self.assertIn("停止 Relay 后检查", invite_result[2])
        self.assertEqual(state_path.read_bytes(), original)
        self.assertTrue(lock_path.exists(), "CLI must not remove a lock it did not create")


if __name__ == "__main__":
    unittest.main()
