import argparse
import io
import json
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import background_lab_phone as phone


def snapshot(**changes):
    obj = {'version': 1, 'updatedAt': 100000, 'requestId': 'req', 'action': 'snapshot',
           'acl': 'granted', 'mode': 'TASK_KEEPING', 'taskState': '已登记', 'tick': 1,
           'errors': [], 'reasons': []}
    obj.update(changes)
    return json.dumps(obj).encode()


class PhoneLabTest(unittest.TestCase):
    def test_authorization_duration_and_hash_checked_before_io(self):
        for allowed, seconds, sha in [(False, 180, 'a' * 64), (True, 9, 'a' * 64),
                                      (True, 14401, 'a' * 64), (True, 180, 'bad')]:
            args = argparse.Namespace(allow_physical=allowed, background_seconds=seconds,
                                      expected_sha256=sha, project='ignored', output='ignored')
            with patch.object(phone.ssh, 'connect') as connect:
                with self.assertRaises(phone.ObservationError): phone.observe(args)
                connect.assert_not_called()

    def test_snapshot_schema_freshness_and_size(self):
        self.assertEqual(phone.parse_snapshot(snapshot(), 'snapshot', 'req', 100000)['acl'], 'granted')
        self.assertIsNone(phone.parse_snapshot(snapshot(), 'snapshot', 'other', 100000))
        self.assertIsNone(phone.parse_snapshot(snapshot(), 'snapshot', 'req', 100001))
        for data in [snapshot() + b' ' * phone.MAX_SNAPSHOT, snapshot(acl='other'),
                     snapshot(errors=[{'code': 'PRIVATE', 'number': 0}]),
                     snapshot(extra='private'), b'{"version":1,"version":1}']:
            with self.assertRaises(phone.ObservationError):
                phone.parse_snapshot(data, 'snapshot', 'req', 0)

    def test_recv_is_private_bounded_and_cleanup(self):
        class FakeSftp:
            def __init__(self, size): self.size, self.events = size, []
            def mkdir(self, path, mode): self.events.append(('mkdir', mode))
            def chmod(self, path, mode): self.events.append(('chmod', mode))
            def open(self, path, mode): return io.BytesIO(b'{}')
            def lstat(self, path): return SimpleNamespace(st_mode=stat.S_IFREG | 0o600, st_size=self.size)
            def remove(self, path): self.events.append(('remove',))
            def rmdir(self, path): self.events.append(('rmdir',))
            def close(self): self.events.append(('close',))
        for size in [2, phone.MAX_SNAPSHOT + 1]:
            sftp = FakeSftp(size)
            with patch.object(phone, '_remote_hdc') as recv:
                if size == 2:
                    self.assertEqual(phone.receive(SimpleNamespace(open_sftp=lambda: sftp), phone.SNAPSHOT,
                                                   phone.MAX_SNAPSHOT, bundle=True), b'{}')
                else:
                    with self.assertRaises(phone.ObservationError):
                        phone.receive(SimpleNamespace(open_sftp=lambda: sftp), phone.SNAPSHOT,
                                      phone.MAX_SNAPSHOT, bundle=True)
                self.assertIn('-b', recv.call_args.args[1])
                self.assertIn(('mkdir', 0o700), sftp.events)
                self.assertIn(('chmod', 0o600), sftp.events)
                self.assertEqual(sftp.events[-3:], [('remove',), ('rmdir',), ('close',)])

    def test_guard_and_cleanup_intent_use_only_fixed_actions(self):
        with patch.object(phone, 'shell', return_value='FACTORY_CLEANUP_SCHEDULED') as shell:
            phone.schedule_cleanup(object(), 180)
            command = shell.call_args.args[1]
            self.assertIn('sleep 300;', command)
            self.assertIn('--ps labAction stop', command)
            self.assertIn(phone.RETURN, command)
            self.assertIn('setsid nohup', command)
        with self.assertRaises(phone.ObservationError): phone.schedule_cleanup(object(), 9)

    def test_scheduled_snapshot_is_correlated_and_only_device_fires_intent(self):
        with patch.object(phone, 'shell', side_effect=['1700000000', 'FACTORY_SNAPSHOT_SCHEDULED']) as shell:
            scheduled = phone.schedule_snapshot(object(), 120)
            self.assertEqual(scheduled['earliestMs'], 1700000120000)
            command = shell.call_args_list[1].args[1]
            self.assertIn('sleep 120;', command)
            self.assertIn('--ps labAction snapshot', command)
            self.assertIn(scheduled['request'], command)
            self.assertIn(phone.RETURN, command)
        clock = [0.0]
        scheduled = {'request': 'req', 'earliestMs': 100000}
        with patch.object(phone, '_probe_device') as probe, \
             patch.object(phone, 'receive', side_effect=[snapshot(updatedAt=99999), snapshot(updatedAt=100000)]), \
             patch.object(phone, 'shell') as shell, \
             patch.object(phone.time, 'monotonic', side_effect=lambda: clock[0]), \
             patch.object(phone.time, 'sleep', side_effect=lambda value: clock.__setitem__(0, clock[0] + value)):
            result = phone.read_scheduled_snapshot(object(), scheduled)
            self.assertEqual(result['updatedAt'], 100000)
            self.assertEqual(probe.call_count, 2)
            shell.assert_not_called()

    def test_foreground_guard_marker_is_unique_and_clear_is_scoped(self):
        with patch.object(phone, 'shell', return_value='FACTORY_GUARD_SCHEDULED') as shell:
            marker = phone.schedule_guard(object())
            self.assertRegex(marker, r'^/data/local/tmp/factory-lab-foreground-[a-f0-9]{24}$')
            self.assertIn('if [ -f ' + marker, shell.call_args.args[1])
        markers = [marker]
        with patch.object(phone, 'shell', return_value='FACTORY_GUARD_CLEARED') as shell:
            phone.clear_markers(object(), markers)
            self.assertEqual(markers, [])
            self.assertIn(marker, shell.call_args.args[1])
        with self.assertRaises(phone.ObservationError):
            phone.clear_markers(object(), ['/data/local/tmp/unowned'])

    def test_intent_sequence_and_stop_cleanup(self):
        class Client:
            def close(self): pass
        client = Client()
        events = []
        clock = [100.0]
        before = {'acl': 'granted', 'mode': 'TASK_KEEPING', 'taskState': '已登记',
                  'tick': 1, 'errors': [], 'reasons': [], 'updatedAt': 1}
        stopped = {**before, 'mode': '未选择', 'taskState': '已停止'}
        artifact = {'sha256': 'a' * 64, 'versionCode': 1, 'versionName': '1.0.0'}
        def action(_client, name, guards):
            events.append(name)
            return stopped if name == 'stop' else before
        def read_snapshot(_client, scheduled):
            events.append('scheduled_snapshot_read')
            return before
        def shell(_client, command, timeout=8):
            events.append(command)
            if command == 'param get const.product.model': return 'physical'
            if command == 'echo FACTORY_LAB_PROBE':
                if events.count(command) == 1: raise RuntimeError('PRIVATE')
                return 'FACTORY_LAB_PROBE'
            return 'ok'
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'result.json'
            args = argparse.Namespace(allow_physical=True, background_seconds=40, expected_sha256='a' * 64,
                                      project=directory, output=str(output))
            with patch.object(phone, 'output_path', return_value=output), \
                 patch.object(phone, 'artifact_info', return_value=artifact), \
                 patch.object(phone, 'verify_install', return_value=True), \
                 patch.object(phone.ssh, 'connect', return_value=client), \
                 patch.object(phone, 'schedule_cleanup', side_effect=lambda *a: (events.append('cleanup_guard') or '/data/local/tmp/factory-lab-guard-test')), \
                 patch.object(phone, 'schedule_snapshot', return_value={'request': 'req', 'marker': '/data/local/tmp/factory-lab-snapshot-' + 'c' * 24, 'earliestMs': 0}), \
                 patch.object(phone, 'read_scheduled_snapshot', side_effect=read_snapshot), \
                 patch.object(phone, 'action', side_effect=action), \
                 patch.object(phone, 'shell', side_effect=shell), \
                 patch.object(phone, '_probe_device'), \
                 patch.object(phone, 'confirm_courier', return_value=True), \
                 patch.object(phone, 'clear_markers', side_effect=lambda client, markers: markers.clear()), \
                 patch.object(phone.time, 'monotonic', side_effect=lambda: clock[0]), \
                 patch.object(phone.time, 'sleep', side_effect=lambda value: clock.__setitem__(0, clock[0] + value)):
                self.assertEqual(phone.observe(args), 0)
            self.assertLess(events.index('cleanup_guard'), events.index('startTaskKeeping'))
            self.assertLess(events.index('startTaskKeeping'), events.index('scheduled_snapshot_read'))
            self.assertLess(events.index('scheduled_snapshot_read'), events.index('stop'))
            self.assertEqual(events[-1], phone.RETURN)
            result = json.loads(output.read_text(encoding='utf-8'))
            self.assertEqual(result['method'], 'device_scheduled_intent')
            self.assertIsNone(result['cleanupError'])
            self.assertTrue(result['stopConfirmed'])
            self.assertEqual(result['stopState']['taskState'], '已停止')
            self.assertRegex(result['runnerSha256'], r'^[a-f0-9]{64}$')
            self.assertEqual(result['probeReachable'], 1)
            self.assertEqual(result['probeUnavailable'], 1)
            self.assertFalse(result['evidence']['continuousBackgroundProven'])
            self.assertNotIn('physical', json.dumps(result))

    def test_stop_failure_is_never_reported_success_and_keeps_guard(self):
        class Client:
            def close(self): pass
        state = {'acl': 'granted', 'mode': 'TASK_KEEPING', 'taskState': '已登记',
                 'tick': 1, 'errors': [], 'reasons': [], 'updatedAt': 1}
        clock = [100.0]
        events = []
        def action(_client, name, guards):
            if name == 'stop': raise RuntimeError('PRIVATE')
            return state
        def shell(_client, command, timeout=8):
            events.append(command)
            if command == 'param get const.product.model': return 'physical'
            if command == 'echo FACTORY_LAB_PROBE': return 'FACTORY_LAB_PROBE'
            return 'ok'
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'result.json'
            args = argparse.Namespace(allow_physical=True, background_seconds=10, expected_sha256='a' * 64,
                                      project=directory, output=str(output))
            artifact = {'sha256': 'a' * 64, 'versionCode': 1, 'versionName': '1.0.0'}
            with patch.object(phone, 'output_path', return_value=output), \
                 patch.object(phone, 'artifact_info', return_value=artifact), \
                 patch.object(phone, 'verify_install', return_value=True), \
                 patch.object(phone.ssh, 'connect', return_value=Client()), \
                 patch.object(phone, 'schedule_cleanup', return_value='/data/local/tmp/factory-lab-guard-test'), \
                 patch.object(phone, 'schedule_snapshot', return_value={'request': 'req', 'marker': '/data/local/tmp/factory-lab-snapshot-' + 'c' * 24, 'earliestMs': 0}), \
                 patch.object(phone, 'read_scheduled_snapshot', return_value=state), \
                 patch.object(phone, 'action', side_effect=action), patch.object(phone, 'shell', side_effect=shell), \
                 patch.object(phone, '_probe_device'), \
                 patch.object(phone, 'confirm_courier', return_value=True), \
                 patch.object(phone, 'clear_markers', side_effect=lambda client, markers: markers.clear()), \
                 patch.object(phone.time, 'monotonic', side_effect=lambda: clock[0]), \
                 patch.object(phone.time, 'sleep', side_effect=lambda value: clock.__setitem__(0, clock[0] + value)):
                self.assertEqual(phone.observe(args), 1)
            result = json.loads(output.read_text(encoding='utf-8'))
            self.assertEqual(result['cleanupError'], 'E_LAB_STOP')
            self.assertEqual(result['status'], 'failed')
            self.assertFalse(result['stopConfirmed'])
            self.assertIsNone(result['stopState'])
            self.assertFalse(any(event.startswith('rm -f /data/local/tmp/factory-lab-guard-') for event in events))
            self.assertNotIn('PRIVATE', json.dumps(result))

    def test_final_unconfirmed_return_is_failure_and_final_guards_remain(self):
        class Client:
            def close(self): pass
        state = {'acl': 'granted', 'mode': 'TASK_KEEPING', 'taskState': '已登记',
                 'tick': 1, 'errors': [], 'reasons': [], 'updatedAt': 1}
        clock = [100.0]
        cleared = []
        def action(_client, name, guards):
            guards.append('/data/local/tmp/factory-lab-foreground-' + 'a' * 24)
            return {**state, 'taskState': '已停止'} if name == 'stop' else state
        def clear(_client, markers):
            cleared.append(list(markers)); markers.clear()
        def shell(_client, command, timeout=8):
            if command == 'param get const.product.model': return 'physical'
            if command == 'echo FACTORY_LAB_PROBE': return 'FACTORY_LAB_PROBE'
            return 'ok'
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'result.json'
            args = argparse.Namespace(allow_physical=True, background_seconds=10, expected_sha256='a' * 64,
                                      project=directory, output=str(output))
            artifact = {'sha256': 'a' * 64, 'versionCode': 1, 'versionName': '1.0.0'}
            with patch.object(phone, 'output_path', return_value=output), \
                 patch.object(phone, 'artifact_info', return_value=artifact), \
                 patch.object(phone, 'verify_install', return_value=True), \
                 patch.object(phone.ssh, 'connect', return_value=Client()), \
                 patch.object(phone, 'schedule_cleanup', return_value='/data/local/tmp/factory-lab-guard-' + 'b' * 24), \
                 patch.object(phone, 'schedule_snapshot', return_value={'request': 'req', 'marker': '/data/local/tmp/factory-lab-snapshot-' + 'c' * 24, 'earliestMs': 0}), \
                 patch.object(phone, 'read_scheduled_snapshot', return_value=state), \
                 patch.object(phone, 'action', side_effect=action), patch.object(phone, 'shell', side_effect=shell), \
                 patch.object(phone, '_probe_device'), \
                 patch.object(phone, 'confirm_courier', side_effect=[True, True, False, False]), \
                 patch.object(phone, 'clear_markers', side_effect=clear), \
                 patch.object(phone.time, 'monotonic', side_effect=lambda: clock[0]), \
                 patch.object(phone.time, 'sleep', side_effect=lambda value: clock.__setitem__(0, clock[0] + value)):
                self.assertEqual(phone.observe(args), 1)
            result = json.loads(output.read_text(encoding='utf-8'))
            self.assertEqual(result['courierReturn'], 'failed')
            self.assertEqual(result['status'], 'failed')
            self.assertEqual(len(cleared), 2)

    def test_return_command_unknown_can_be_confirmed_after_scoped_reconnect(self):
        events = []
        def shell(_client, command, timeout=8):
            events.append(command)
            raise RuntimeError('PRIVATE')
        with patch.object(phone, 'shell', side_effect=shell), \
             patch.object(phone, '_probe_device') as probe, \
             patch.object(phone, 'confirm_courier', return_value=True):
            phases = []
            self.assertTrue(phone.return_and_confirm(object(), phases.append))
            self.assertEqual(events, [phone.RETURN])
            self.assertEqual(phases, ['return_courier', 'confirm_courier'])
            self.assertEqual(probe.call_count, 1)
            self.assertEqual(probe.call_args.kwargs, {'fast': True})


if __name__ == '__main__': unittest.main()
