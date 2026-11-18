import base64
from contextlib import redirect_stderr
import hashlib
from io import StringIO
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from harmony_delivery import enroll_device as subject
from harmony_delivery import cli
from registry_fixture import execute


class LocalSftp:
    def __init__(self, root):
        self.root = Path(root); self.writes = []; self.closed = False
    def path(self, remote): return self.root / remote.lstrip('/')
    def mkdir(self, remote, mode=0o777): self.path(remote).mkdir(mode=mode)
    def chmod(self, remote, mode): self.path(remote).chmod(mode)
    def lstat(self, remote): return self.path(remote).lstat()
    def open(self, remote, mode):
        p = self.path(remote)
        if 'w' in mode:
            self.writes.append(remote)
            return p.open('xb')
        return p.open('rb')
    def posix_rename(self, source, target): os.replace(self.path(source), self.path(target))
    def remove(self, remote): self.path(remote).unlink()
    def rmdir(self, remote): self.path(remote).rmdir()
    def close(self): self.closed = True


class Client:
    def __init__(self, sftp):
        self.sftp = sftp; self.closed = False; self.registry_requests = []
        self.before_registry = None; self.after_registry_failure = False
    def open_sftp(self): return self.sftp
    def exec_command(self, command, timeout=30):
        return execute(self, command, self.sftp.path(subject.STATE).parent)
    def close(self): self.closed = True


class LocalHdc:
    def __init__(self, sftp, public, *, fail_probe=False, wrong_probe=False, fail_recv=False, fail_send=False):
        self.sftp = sftp; self.public = public; self.fail_probe = fail_probe
        self.wrong_probe = wrong_probe; self.fail_recv = fail_recv; self.fail_send = fail_send
        self.calls = []; self.envelope = None; self.public_path = None; self.envelope_path = None

    def __call__(self, argv):
        self.calls.append(argv)
        assert argv[:3] == ['hdc-fixture', '-t', 'usb-authorized-01']
        operation = argv[3:]
        if operation[:2] == ['shell', 'echo']:
            if self.fail_probe: return Result('[Fail] Device not found', 0)
            marker = 'not-the-probe' if self.wrong_probe else operation[2]
            return Result(marker + '\n')
        if operation[:3] == ['file', 'recv', '-b']:
            assert operation[3] == 'com.example.courierlab'
            assert operation[4] == subject.PHONE_PUBLIC
            self.public_path = Path(operation[5])
            if self.fail_recv: return Result('[Fail] receive rejected', 0)
            self.public_path.write_bytes(self.public)
            return Result('transfer complete\n')
        if operation[:3] == ['file', 'send', '-b']:
            assert operation[3] == 'com.example.courierlab'
            self.envelope_path = Path(operation[4])
            assert operation[5] == subject.PHONE_ENVELOPE
            if self.fail_send: return Result('[Fail] send rejected', 0)
            self.envelope = self.envelope_path.read_bytes()
            return Result('transfer complete\n')
        raise AssertionError('unexpected local HDC call')


class Result:
    def __init__(self, stdout='', returncode=0, stderr=''):
        self.stdout = stdout; self.returncode = returncode; self.stderr = stderr


class EnrollmentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.key = rsa.generate_private_key(public_exponent=65537,key_size=3072)
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.sftp = LocalSftp(self.temp.name); self.client = Client(self.sftp)
        self.sftp.path(subject.STATE).parent.mkdir(parents=True)
        self.state = {'version':2,'proxy':{'ownerId':'owner','deviceId':'device'},
            'credentials':[{'role':'courier','ownerId':'owner','deviceId':'device','revoked':False,'tokenHash':'old'},
                           {'role':'courier','ownerId':'owner','deviceId':'other','revoked':False,'tokenHash':'other'},
                           {'role':'foreman','ownerId':'owner','deviceId':'device','revoked':False,'tokenHash':'foreman'}],
            'invitations':[{'used':False}]}
        self.sftp.path(subject.STATE).write_text(json.dumps(self.state))
        self.public = self.key.public_key().public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)
        self.client_closed = None
        self.hdc = LocalHdc(self.sftp, self.public)
        self.connect_count = 0
    def connector(self):
        self.connect_count += 1
        self.client_closed = self.client
        return self.client
    def enroll(self, **kwargs):
        return subject.enroll('hdc-fixture', 'usb-authorized-01', bundle='com.example.courierlab',
                              connector=self.connector, runner=self.hdc, **kwargs)
    def test_envelope_decrypts_and_only_hash_is_persisted(self):
        result=self.enroll()
        self.assertEqual(result,{'status':'envelope_delivered'})
        envelope=json.loads(self.hdc.envelope); self.assertEqual(set(envelope),{'version','keyId','ciphertext'})
        self.assertEqual(envelope['version'],1); self.assertEqual(envelope['keyId'],hashlib.sha256(self.public).hexdigest())
        plaintext=self.key.decrypt(base64.b64decode(envelope['ciphertext']),padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=None))
        credential=json.loads(plaintext); self.assertEqual(credential['role'],'courier');self.assertEqual(credential['deviceId'],'device')
        state=json.loads(self.sftp.path(subject.STATE).read_text())
        self.assertTrue(state['credentials'][0]['revoked']);self.assertFalse(state['credentials'][1]['revoked']);self.assertFalse(state['credentials'][2]['revoked']);self.assertTrue(state['invitations'][0]['used'])
        self.assertEqual(state['credentials'][-1]['tokenHash'],hashlib.sha256(credential['token'].encode()).hexdigest())
        self.assertNotIn(credential['token'],json.dumps(state));self.assertNotIn(credential['token'],str(self.hdc.calls))
        self.assertNotIn(credential['token'],json.dumps(self.client.registry_requests))
        self.assertFalse(self.sftp.path(subject.LOCK).exists());self.assertTrue(self.sftp.closed)
        self.assertTrue(self.client.closed);self.assertEqual(self.connect_count,1)
        self.assertFalse(self.hdc.public_path.exists());self.assertFalse(self.hdc.envelope_path.exists())
        self.assertEqual([call[3:5] for call in self.hdc.calls], [['shell','echo'],['file','recv'],['file','send']])
    def test_wrong_key_rejected_without_state_change(self):
        self.public=rsa.generate_private_key(public_exponent=65537,key_size=2048).public_key().public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)
        self.hdc.public=self.public
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_PUBLIC_KEY'): self.enroll()
        self.assertEqual(self.connect_count,0)
        self.assertEqual(json.loads(self.sftp.path(subject.STATE).read_text()),self.state)
    def test_hdc_permission_error_and_locked_state_fail_closed(self):
        self.hdc.fail_probe=True
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_HDC'): self.enroll()
        self.assertEqual(self.connect_count,0)
        self.hdc.fail_probe=False
        self.sftp.path(subject.LOCK).write_text('occupied')
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_LOCKED'): self.enroll()
        self.assertTrue(self.sftp.path(subject.LOCK).exists());self.assertEqual(json.loads(self.sftp.path(subject.STATE).read_text()),self.state)
    def test_failed_delivery_is_not_success_and_credential_rotates(self):
        self.hdc.fail_send=True
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_DELIVERY'): self.enroll()
        state=json.loads(self.sftp.path(subject.STATE).read_text());self.assertTrue(state['credentials'][0]['revoked']);self.assertEqual(len(state['credentials']),4)
        self.assertFalse(self.hdc.envelope_path.exists())
    def test_scope_change_during_enrollment_rejects_before_state_write(self):
        def change_before_locked_read():
            changed = dict(self.state)
            changed['proxy'] = {'ownerId':'other-owner','deviceId':'other-device'}
            self.sftp.path(subject.STATE).write_text(json.dumps(changed))
        self.client.before_registry = change_before_locked_read
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_STATE_CHANGED'):
            self.enroll()
        self.assertIsNone(self.hdc.envelope)
        self.assertFalse(self.sftp.path(subject.LOCK).exists())

    def test_invalid_frame_and_oversize_identity_fail_without_mutation(self):
        self.hdc.wrong_probe=True
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_HDC'):self.enroll()
        self.assertEqual(self.connect_count,0)
        self.hdc.wrong_probe=False
        state=self.state.copy();state['proxy']={'ownerId':'a'*128,'deviceId':'b'*128};self.sftp.path(subject.STATE).write_text(json.dumps(state))
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_CREDENTIAL_SIZE'):self.enroll()
        self.assertEqual(json.loads(self.sftp.path(subject.STATE).read_text()),state)

    def test_invalid_target_and_exit_zero_fail_text_never_open_ssh(self):
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_TARGET'):
            subject.enroll('hdc-fixture', 'usb serial', connector=self.connector, runner=self.hdc)
        self.assertEqual(self.connect_count,0)
        self.hdc.fail_recv=True
        with self.assertRaisesRegex(subject.EnrollmentError,'E_ENROLL_HDC'):self.enroll()
        self.assertEqual(self.connect_count,0)
        self.assertEqual(json.loads(self.sftp.path(subject.STATE).read_text()),self.state)

    def test_public_key_error_has_static_next_step_without_input_details(self):
        message = str(subject.EnrollmentError('E_ENROLL_PUBLIC_KEY'))
        self.assertIn('E_ENROLL_PUBLIC_KEY', message)
        self.assertIn('打开已更新的 Courier', message)
        self.assertIn('独立 HDC target', message)
        self.assertNotIn(str(self.temp.name), message)
        self.assertNotIn('token', message.lower())

    def test_cli_prints_actionable_static_error_without_echoing_arguments(self):
        output = StringIO()
        with patch.object(subject, 'enroll', side_effect=subject.EnrollmentError('E_ENROLL_PUBLIC_KEY')):
            with redirect_stderr(output):
                with self.assertRaises(SystemExit) as caught:
                    cli.main(['enroll-device', '--hdc', 'private-hdc-path', '--target', 'usb-authorized-01'])
        self.assertEqual(caught.exception.code, 1)
        self.assertIn('E_ENROLL_PUBLIC_KEY', output.getvalue())
        self.assertIn('打开已更新的 Courier', output.getvalue())
        self.assertNotIn('private-hdc-path', output.getvalue())

if __name__=='__main__': unittest.main()
