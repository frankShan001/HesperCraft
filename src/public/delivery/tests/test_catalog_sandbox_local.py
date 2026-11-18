import io
import json
import os
import stat
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from harmony_delivery import catalog_sandbox


class LocalSandboxTests(unittest.TestCase):
    def _reference(self, command):
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', delete=False) as handle:
            json.dump({'executorCommand': command}, handle)
            name = handle.name
        info = SimpleNamespace(st_mode=stat.S_IFREG | 0o600, st_uid=0, st_nlink=1, st_size=os.path.getsize(name))
        try:
            with patch.object(catalog_sandbox, 'EXECUTOR_FILE', name), \
                 patch.object(catalog_sandbox, '_trusted_regular') as trusted, \
                 patch.object(catalog_sandbox.os, 'fstat', return_value=info):
                result = catalog_sandbox._executor_command()
            return result, trusted.call_args_list
        finally:
            os.unlink(name)

    def test_trusted_four_argument_executor_reference(self):
        command = ['/usr/bin/sudo', '-n', '/opt/harmony-node/runtime/node-v24/bin/node', catalog_sandbox.LOCAL_SCRIPT]
        result, checks = self._reference(command)
        self.assertEqual(result, command)
        self.assertEqual(len(checks), 4)
        self.assertEqual([call.args[0] for call in checks[1:]],
                         [command[0], command[2], command[3]])

    def test_executor_rejects_extra_arg_or_wrong_script(self):
        base = ['/usr/bin/sudo', '-n', '/opt/harmony-node/runtime/node-v24/bin/node', catalog_sandbox.LOCAL_SCRIPT]
        for command in (base + ['--extra'], base[:3] + ['/tmp/helper.cjs'],
                        ['/bin/sh', '-n', base[2], base[3]],
                        base[:2] + ['/opt/runtime/bash', base[3]]):
            with self.subTest(command_length=len(command)):
                with self.assertRaisesRegex(ValueError, 'E_SANDBOX_EXECUTOR'):
                    self._reference(command)

    def test_executor_rejects_missing_reference_without_spawn(self):
        with patch.object(catalog_sandbox, '_trusted_regular', side_effect=ValueError('E_SANDBOX_EXECUTOR')), \
             patch.object(catalog_sandbox.subprocess, 'Popen') as spawn:
            with self.assertRaisesRegex(ValueError, 'E_SANDBOX_EXECUTOR'):
                catalog_sandbox._local({'operation': 'probe'})
        spawn.assert_not_called()

    def test_path_guard_rejects_writable_symlink_nonroot_and_hardlink(self):
        target = catalog_sandbox.EXECUTOR_FILE
        def status(path, *, bad=None):
            last = path == target
            mode = (stat.S_IFREG | 0o600) if last else (stat.S_IFDIR | 0o755)
            uid, links = 0, 1
            if bad == 'writable' and path == '/etc/harmony-node': mode |= 0o020
            if bad == 'symlink' and path == '/etc/harmony-node': mode = stat.S_IFLNK | 0o777
            if bad == 'nonroot' and last: uid = 1000
            if bad == 'hardlink' and last: links = 2
            return SimpleNamespace(st_mode=mode, st_uid=uid, st_nlink=links)
        with patch.object(catalog_sandbox.os, 'lstat', side_effect=status):
            catalog_sandbox._trusted_regular(target)
        for bad in ('writable', 'symlink', 'nonroot', 'hardlink'):
            with self.subTest(bad=bad), patch.object(catalog_sandbox.os, 'lstat', side_effect=lambda path: status(path, bad=bad)):
                with self.assertRaisesRegex(ValueError, 'E_SANDBOX_EXECUTOR'):
                    catalog_sandbox._trusted_regular(target)
        with self.assertRaisesRegex(ValueError, 'E_SANDBOX_EXECUTOR'):
            catalog_sandbox._trusted_regular('/etc/harmony-node/../sandbox-executor.json')

    def test_oversized_request_stops_before_executor_read(self):
        with patch.object(catalog_sandbox, '_executor_command') as reference:
            with self.assertRaisesRegex(ValueError, 'E_SANDBOX_REQUEST'):
                catalog_sandbox._local({'payload': 'x' * 8192})
        reference.assert_not_called()

    @unittest.skipIf(os.name == 'nt', 'Linux local-helper transport uses POSIX pipe selectors')
    def test_local_output_and_deadline(self):
        output = b'{"ok":true,"result":{"built":true}}'
        command = [sys.executable, '-c', 'import sys;sys.stdin.buffer.read();sys.stdout.buffer.write(' + repr(output) + ')']
        with patch.object(catalog_sandbox, '_executor_command', return_value=command), \
             patch.object(catalog_sandbox.sys, 'stdout', new_callable=io.StringIO) as printed:
            catalog_sandbox.STREAM_MODE = False
            catalog_sandbox._local({'operation': 'probe'})
        self.assertTrue(json.loads(printed.getvalue())['result']['built'])
        sleeper = [sys.executable, '-c', 'import time;time.sleep(2)']
        with patch.object(catalog_sandbox, '_executor_command', return_value=sleeper), \
             patch.object(catalog_sandbox, 'LOCAL_DEADLINE', 0.1):
            with self.assertRaisesRegex(ValueError, 'E_SANDBOX_TIMEOUT'):
                catalog_sandbox._local({'operation': 'probe'})


if __name__ == '__main__':
    unittest.main()
