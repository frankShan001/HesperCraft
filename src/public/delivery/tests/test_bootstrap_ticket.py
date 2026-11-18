"""Local-only fixtures for one-time Courier bootstrap ticket delivery."""

import hashlib
import json
import os
from pathlib import Path
import shlex
import tempfile
import time
import unittest
from unittest.mock import patch

from harmony_delivery import bootstrap_ticket as subject
from harmony_delivery import enroll_device, upgrade_courier
from registry_fixture import execute


class LocalSftp:
    def __init__(self, root):
        self.root = Path(root)
        self.closed = False
        self.removals = []
        self.fail_rename = False
        self.fail_ticket_cleanup = False

    def path(self, remote):
        return self.root / remote.lstrip('/')

    def open(self, remote, mode):
        path = self.path(remote)
        if 'x' in mode:
            return path.open('xb')
        if 'w' in mode:
            return path.open('wb')
        return path.open('rb')

    def chmod(self, remote, mode):
        self.path(remote).chmod(mode)

    def lstat(self, remote):
        return self.path(remote).lstat()

    def posix_rename(self, source, target):
        if self.fail_rename:
            raise OSError('fixture rename failure')
        os.replace(self.path(source), self.path(target))

    def remove(self, remote):
        self.removals.append(remote)
        if self.fail_ticket_cleanup and '/bootstrap-ticket-' in remote:
            raise OSError('fixture cleanup failure')
        self.path(remote).unlink()

    def close(self):
        self.closed = True


class FakeChannel:
    def __init__(self, status):
        self.status = status

    def recv_exit_status(self):
        return self.status


class FakeStdout:
    def __init__(self, status):
        self.channel = FakeChannel(status)

    def read(self):
        return b''


class FakeClient:
    def __init__(self, sftp):
        self.sftp = sftp
        self.commands = []
        self.phone_files = {}
        self.sent_ticket = None
        self.fail_send = False
        self.fsync_status = 0
        self.closed = False
        self.registry_requests = []
        self.before_registry = None
        self.after_registry_failure = False

    def open_sftp(self):
        return self.sftp

    def exec_command(self, command, timeout=20):
        self.commands.append(command)
        self.after_registry_failure = self.fsync_status != 0
        return execute(self, command, self.sftp.path(enroll_device.STATE).parent)

    def close(self):
        self.closed = True

    def run_hdc(self, command, timeout=60):
        self.commands.append(command)
        wrapped = command.split('; rc=$?', 1)[0]
        argv = shlex.split(wrapped)
        self.assert_wrapper(argv)
        args = argv[3:]
        upgrade_wrapper = True
        output = ''
        exit_code = 0

        if args[:3] == ['tconn', upgrade_courier.HDC_TARGET, '-remove']:
            output = '[Fail] no existing connection'
            exit_code = 1
            marker = upgrade_courier.PROBE_MARKER + '_REMOVE_UNUSED'
        elif args[:2] == ['tconn', upgrade_courier.HDC_TARGET]:
            output = 'connect requested'
            marker = upgrade_courier.PROBE_MARKER + '_TCONN'
        elif args[:3] == ['-t', upgrade_courier.HDC_TARGET, 'shell'] and args[3:4] == ['echo']:
            output = args[4] + '\n'
            marker = upgrade_courier.PROBE_MARKER + '_ECHO'
        elif args[:5] == ['-t', enroll_device.HDC_TARGET, 'file', 'send', '-b']:
            upgrade_wrapper = False
            bundle, source, destination = args[5], args[6], args[7]
            assert bundle == enroll_device.BUNDLE
            assert destination == subject.PHONE_TICKET
            data = self.sftp.path(source).read_bytes()
            self.sent_ticket = data
            if not self.fail_send:
                self.phone_files[destination] = data
            else:
                output = '[Fail] permission denied'
                exit_code = 1
        else:
            raise AssertionError('unexpected HDC command')

        if upgrade_wrapper:
            return output + f'\n__COURIER_HDC_EXIT:{exit_code}__\n', ''
        return output + f'\n{enroll_device.MARKER}:{exit_code}\n', ''

    @staticmethod
    def assert_wrapper(argv):
        assert argv[0] == 'timeout'
        assert argv[2] == upgrade_courier.HDC
        if '-t' in argv:
            index = argv.index('-t')
            assert argv[index + 1] in (upgrade_courier.HDC_TARGET, enroll_device.HDC_TARGET)


class BootstrapTicketTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.sftp = LocalSftp(self.root)
        private = self.sftp.path(subject.PRIVATE)
        private.mkdir(parents=True)
        self.client = FakeClient(self.sftp)
        self.state = {
            'version': 2,
            'credentials': [{'credentialId': 'foreman-fixture', 'role': 'foreman', 'revoked': False}],
            'invitations': [
                {'codeHash': 'a' * 64, 'ownerId': 'owner-fixture', 'deviceId': 'device-fixture',
                 'role': 'courier', 'used': False, 'expiresAt': 4_000_000_000_000},
                {'codeHash': 'b' * 64, 'ownerId': 'owner-fixture', 'deviceId': 'device-fixture',
                 'role': 'courier', 'used': True, 'expiresAt': 1},
            ],
            'proxy': {'ownerId': 'owner-fixture', 'deviceId': 'device-fixture'},
        }
        self.state_path = self.sftp.path(enroll_device.STATE)
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        self.state_path.write_text(json.dumps(self.state), encoding='utf-8')

    def provision(self):
        with patch.object(subject.ssh, 'run', side_effect=lambda client, command, timeout=60:
                          client.run_hdc(command, timeout=timeout)):
            return subject.provision(self.client)

    def test_delivers_scoped_ticket_while_state_contains_only_hash_and_cleanup_is_complete(self):
        start = int(time.time() * 1000)
        result = self.provision()
        self.assertEqual(result, {'status': 'ticket_delivered', 'expiresInSeconds': 900})
        phone_ticket = json.loads(self.client.phone_files[subject.PHONE_TICKET])
        self.assertEqual(set(phone_ticket), {'version', 'code', 'ownerId', 'deviceId'})
        self.assertEqual(phone_ticket['version'], 1)
        self.assertEqual(phone_ticket['ownerId'], self.state['proxy']['ownerId'])
        self.assertEqual(phone_ticket['deviceId'], self.state['proxy']['deviceId'])
        self.assertEqual(len(phone_ticket['code']), 43)

        state = json.loads(self.state_path.read_text(encoding='utf-8'))
        self.assertEqual(state['credentials'], self.state['credentials'])
        self.assertTrue(all(item['used'] for item in state['invitations'][:-1]))
        ticket_invitation = state['invitations'][-1]
        self.assertEqual(ticket_invitation['codeHash'], hashlib.sha256(phone_ticket['code'].encode('utf-8')).hexdigest())
        self.assertEqual(ticket_invitation['ownerId'], state['proxy']['ownerId'])
        self.assertEqual(ticket_invitation['deviceId'], state['proxy']['deviceId'])
        self.assertEqual(ticket_invitation['role'], 'courier')
        self.assertFalse(ticket_invitation['used'])
        self.assertGreaterEqual(ticket_invitation['expiresAt'], start + 900_000)
        self.assertLessEqual(ticket_invitation['expiresAt'], int(time.time() * 1000) + 900_000)
        self.assertNotIn(phone_ticket['code'], self.state_path.read_text(encoding='utf-8'))
        self.assertTrue(all(phone_ticket['code'] not in command for command in self.client.commands))
        self.assertNotIn(phone_ticket['code'], json.dumps(self.client.registry_requests))
        self.assertEqual(list(self.sftp.path(subject.PRIVATE).iterdir()), [self.state_path])
        self.assertFalse(self.sftp.path(enroll_device.LOCK).exists())
        self.assertTrue(self.sftp.closed)

    def test_hdc_delivery_failure_leaves_hash_only_ticket_and_cleans_lock_and_files(self):
        self.client.fail_send = True
        with self.assertRaisesRegex(RuntimeError, 'E_BOOTSTRAP_DELIVERY'):
            self.provision()
        ticket = json.loads(self.client.sent_ticket)
        state = json.loads(self.state_path.read_text(encoding='utf-8'))
        self.assertEqual(state['invitations'][-1]['codeHash'], hashlib.sha256(ticket['code'].encode()).hexdigest())
        self.assertNotIn(ticket['code'], self.state_path.read_text(encoding='utf-8'))
        self.assertFalse(self.sftp.path(enroll_device.LOCK).exists())
        self.assertEqual(list(self.sftp.path(subject.PRIVATE).iterdir()), [self.state_path])

    def test_state_persist_failure_does_not_deliver_ticket_and_cleans_lock(self):
        self.client.fsync_status = 1
        with self.assertRaisesRegex(RuntimeError, 'E_BOOTSTRAP_STATE'):
            self.provision()
        self.assertNotIn(subject.PHONE_TICKET, self.client.phone_files)
        state = json.loads(self.state_path.read_text(encoding='utf-8'))
        self.assertEqual(len(state['invitations']), len(self.state['invitations']) + 1)
        self.assertFalse(self.sftp.path(enroll_device.LOCK).exists())
        self.assertEqual(list(self.sftp.path(subject.PRIVATE).iterdir()), [self.state_path])

    def test_preexisting_lock_is_preserved_and_ticket_is_not_written(self):
        lock_path = self.sftp.path(enroll_device.LOCK)
        lock_path.write_text('owned by another operation', encoding='utf-8')
        with self.assertRaisesRegex(RuntimeError, 'E_BOOTSTRAP_STATE'):
            self.provision()
        self.assertEqual(lock_path.read_text(encoding='utf-8'), 'owned by another operation')
        self.assertEqual(json.loads(self.state_path.read_text(encoding='utf-8')), self.state)
        self.assertNotIn(subject.PHONE_TICKET, self.client.phone_files)
        self.assertEqual(set(path.name for path in self.sftp.path(subject.PRIVATE).iterdir()),
                         {self.state_path.name, Path(enroll_device.LOCK).name})

    def test_state_write_failure_cleans_owned_temp_and_lock_without_mutating_state(self):
        self.sftp.fail_rename = True
        with self.assertRaisesRegex(RuntimeError, 'E_BOOTSTRAP_STATE'):
            self.provision()
        self.assertEqual(json.loads(self.state_path.read_text(encoding='utf-8')), self.state)
        self.assertFalse(self.sftp.path(enroll_device.LOCK).exists())
        self.assertEqual(list(self.sftp.path(subject.PRIVATE).iterdir()), [self.state_path])
        self.assertNotIn(subject.PHONE_TICKET, self.client.phone_files)


if __name__ == '__main__':
    unittest.main()
