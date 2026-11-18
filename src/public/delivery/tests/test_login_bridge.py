import contextlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from unittest.mock import patch

from harmony_delivery.signing import login_bridge as bridge


CODE = 'a' * 32
URL = 'https://cn.devecostudio.huawei.com/console/DevEcoIDE/apply?port=24680&appid=1009&code=' + CODE


class LoginBridgeTests(unittest.TestCase):
    def test_only_official_generated_url_shape_is_accepted(self):
        self.assertEqual(bridge._parse_official_url(URL)['port'], 24680)
        for value in (URL.replace('https:', 'http:'), URL.replace('cn.devecostudio.huawei.com', 'other.example'),
                      URL.replace('appid=1009', 'appid=1008'), URL + '&next=https://other.example',
                      URL.replace('port=24680', 'port=0'), URL.replace(CODE, 'not-a-code')):
            with self.subTest(value=value[:40]), self.assertRaises(bridge.BridgeError):
                bridge._parse_official_url(value)

    def test_callback_is_bound_to_same_code_china_site_and_single_local_target(self):
        received = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                received.append((self.path, self.headers['Host'], self.rfile.read(int(self.headers['Content-Length']))))
                self.send_response(302)
                self.send_header('Location', 'https://cn.devecostudio.huawei.com/console/DevEcoCLI/loginSuccess')
                self.end_headers()

            def log_message(self, *_):
                pass

        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        data = {'code': CODE, 'tempToken': 'opaque-token', 'siteId': '1'}
        bridge._forward_callback(server.server_port, data, CODE)
        self.assertEqual(received[0][0], '/callback')
        self.assertEqual(received[0][1], f'127.0.0.1:{server.server_port}')
        self.assertIn(b'tempToken=opaque-token', received[0][2])
        for changed in ({**data, 'code': 'b' * 32}, {**data, 'siteId': '5'},
                        {**data, 'tempToken': 'bad\r\nvalue'}, {**data, 'target': 'https://other.example'}):
            with self.assertRaises(bridge.BridgeError):
                bridge._forward_callback(server.server_port, changed, CODE)
        self.assertEqual(len(received), 1)

    def test_quit_callback_requires_same_nonce_and_fixed_reason(self):
        bridge._validate_quit({'code': CODE, 'quit': 'access_denied'}, CODE)
        for data in ({'code': 'b' * 32, 'quit': 'true'}, {'code': CODE, 'quit': 'other'},
                     {'code': CODE, 'quit': 'quit', 'target': 'elsewhere'}):
            with self.assertRaises(bridge.BridgeError):
                bridge._validate_quit(data, CODE)

    def test_cli_input_returns_one_bounded_json_object_without_raw_callback(self):
        session_id = 'f552c26b-7430-46ec-9adb-15be2fbe062e'
        request = json.dumps({'op': 'callback', 'id': session_id,
                              'callback': {'code': CODE, 'tempToken': 'opaque-token', 'siteId': '1'}}).encode()

        class FakeBridge:
            def __init__(self, *_args, **_kwargs):
                pass

            def callback(self, actual_id, data):
                self_id = actual_id
                assert self_id == session_id and data['tempToken'] == 'opaque-token'
                return {'status': 'accepted', 'expiresAt': '2026-11-04T12:00:00Z'}

        output = io.StringIO()
        with patch.object(bridge, 'LoginBridge', FakeBridge), patch('sys.stdin', io.TextIOWrapper(io.BytesIO(request))), contextlib.redirect_stdout(output):
            code = bridge.main(['--state-dir', '/private/state', '--deveco-home', '/sdk',
                                '--package-root', '/private/cli', '--home', '/private/home', '--node', '/runtime/node'])
        answer = json.loads(output.getvalue())
        self.assertEqual(code, 0)
        self.assertEqual(answer['data']['state'], 'starting')
        self.assertNotIn('opaque-token', output.getvalue())
        self.assertNotIn(CODE, output.getvalue())

    def test_account_probe_redacts_identity_and_does_not_start_login(self):
        for raw, expected in ((b'Current user: PRIVATE ACCOUNT\n', 'logged_in'),
                              (b'Not logged in\n', 'logged_out'), (b'Unexpected response\n', 'unknown')):
            with self.subTest(expected=expected), patch.object(bridge.subprocess, 'Popen') as popen:
                popen.return_value.communicate.return_value = (raw, b'')
                popen.return_value.returncode = 0
                self.assertEqual(bridge._official_account('/node', '/cli', {}, '/home'), expected)
                self.assertEqual(popen.call_args.args[0][-2:], ['auth', 'status'])

        class FakeBridge:
            def __init__(self, *_args, **_kwargs):
                pass

            def account(self):
                return {'cliInstalled': True, 'account': 'logged_in'}

        output = io.StringIO()
        with patch.object(bridge, 'LoginBridge', FakeBridge), patch('sys.stdin', io.TextIOWrapper(io.BytesIO(b'{"op":"account"}'))), contextlib.redirect_stdout(output):
            code = bridge.main(['--state-dir', '/private/state', '--deveco-home', '/sdk',
                                '--package-root', '/private/cli', '--home', '/private/home', '--node', '/runtime/node'])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(output.getvalue())['data'], {'cliInstalled': True, 'account': 'logged_in'})
        self.assertNotIn('PRIVATE ACCOUNT', output.getvalue())

    @unittest.skipUnless(os.name == 'posix', 'process groups require POSIX')
    def test_account_timeout_kills_only_its_spawned_process_group(self):
        with patch.object(bridge.subprocess, 'Popen') as popen, patch.object(bridge.os, 'killpg') as kill_group:
            child = popen.return_value
            child.pid = 12345
            child.communicate.side_effect = [subprocess.TimeoutExpired('auth status', 8), (b'', b'')]
            self.assertEqual(bridge._official_account('/node', '/cli', {}, '/home'), 'unknown')
            kill_group.assert_called_once_with(12345, signal.SIGKILL)

    def test_broker_environment_pins_clt_even_with_inherited_studio_variables(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            clt = root / 'clt'
            for name in ('hvigor/bin/hvigorw.js', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'):
                item = clt / name
                item.parent.mkdir(parents=True, exist_ok=True)
                item.write_text('fixture')
            jdk = root / 'jdk'
            (jdk / 'bin').mkdir(parents=True)
            for name in ('java', 'java.exe'):
                (jdk / 'bin' / name).write_text('fixture')
            with patch.dict(os.environ, {'JAVA_HOME': str(jdk), 'DEVECO_CLI_STUDIO_PATH': '/wrong/studio',
                                          'DEVECO_HOME': '/wrong/studio'}):
                env = bridge._cli_environment(root, root / 'node', clt, java_home=jdk)
            self.assertEqual(env['DEVECO_CLI_CLT_PATH'], str(clt.resolve()))
            self.assertNotIn('DEVECO_CLI_STUDIO_PATH', env)
            self.assertNotIn('DEVECO_HOME', env)
            self.assertEqual(env['JAVA_HOME'], str(jdk.resolve()))


@unittest.skipUnless(os.name == 'posix', 'worker uses a private Unix socket')
class WorkerIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.home = self.root / 'home'
        self.home.mkdir(mode=0o700)
        self.sdk = self.root / 'sdk-home'
        for name in ('tools/hvigor/bin/hvigorw.js', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'):
            path = self.sdk / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('fixture')
        self.package = self.root / 'node_modules/@deveco/deveco-cli'
        self.package.mkdir(parents=True)
        (self.package / 'package.json').write_text(json.dumps({'name': '@deveco/deveco-cli',
            'version': '1.3.10', 'bin': {'devecocli': 'cli.js'}}))
        (self.package / 'cli.js').write_text('fixture')
        common = self.package.parent / 'deveco-cli-common'
        (common / 'dist').mkdir(parents=True)
        (common / 'package.json').write_text(json.dumps({'name': '@deveco/deveco-cli-common', 'version': '1.3.10'}))
        (common / 'dist/cli.js').write_text('fixture')
        self.node = self.root / 'fake-node'
        self.node.write_text('''#!/usr/bin/python3
import os, pathlib, subprocess, sys, time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs
home = pathlib.Path(os.environ['HOME'])
if sys.argv[2:] == ['auth', 'status']:
    print('Current user: PRIVATE' if (home / '.authorized').exists() else 'Not logged in')
    sys.exit(0)
if sys.argv[2:] != ['auth', 'login', '--no-prompt']:
    sys.exit(2)
if (home / '.authorized').exists():
    sys.exit(0)
code = 'a' * 32
class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        data = parse_qs(self.rfile.read(int(self.headers['Content-Length'])).decode())
        if self.path != '/callback' or data.get('code') != [code] or data.get('siteId') != ['1']:
            self.send_response(400); self.end_headers(); return
        if (home / '.slow').exists(): time.sleep(3)
        (home / '.authorized').write_text('yes')
        self.send_response(302); self.send_header('Location', 'https://cn.devecostudio.huawei.com/console/DevEcoCLI/loginSuccess'); self.end_headers()
    def log_message(self, *_): pass
server = HTTPServer(('127.0.0.1', 0), Handler)
url = 'https://cn.devecostudio.huawei.com/console/DevEcoIDE/apply?port=%d&appid=1009&code=%s' % (server.server_port, code)
subprocess.run(['xdg-open', url], check=True)
server.handle_request()
server.server_close()
''')
        self.node.chmod(0o700)
        self.bridge = bridge.LoginBridge(self.root / 'state', self.sdk, self.package, self.home, self.node)

    def _wait_state(self, session_id, expected):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            result = self.bridge.status(session_id)
            if result['status'] == expected:
                return result
            time.sleep(0.05)
        self.fail(f'state did not become {expected}')

    def _kill_known_group(self, pid, start, boot):
        if bridge._same_process(pid, start, boot):
            try:
                os.killpg(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            deadline = time.monotonic() + 3
            while bridge._same_process(pid, start, boot) and time.monotonic() < deadline:
                time.sleep(0.01)

    def test_worker_survives_request_process_and_verifies_official_auth_status(self):
        session_id = str(uuid.uuid4())
        started = self.bridge.start(session_id)
        self.assertEqual(started['status'], 'pending')
        self.assertEqual(self.bridge.status(session_id)['authUrl'], started['authUrl'])
        accepted = self.bridge.callback(session_id, {'code': CODE, 'tempToken': 'opaque-token', 'siteId': '1'})
        self.assertEqual(accepted['status'], 'accepted')
        self._wait_state(session_id, 'logged_in')
        self.bridge._worker_process.wait(timeout=5)
        receipt = (self.root / 'state/last.json').read_text()
        self.assertNotIn(CODE, receipt)
        self.assertNotIn('opaque-token', receipt)
        self.assertEqual(self.bridge.account(), {'cliInstalled': True, 'account': 'logged_in'})

    def test_cancel_stops_only_own_cli_and_clears_authorization_url(self):
        session_id = str(uuid.uuid4())
        self.assertEqual(self.bridge.start(session_id)['status'], 'pending')
        self.assertEqual(self.bridge.cancel(session_id)['status'], 'cancelled')
        self._wait_state(session_id, 'cancelled')
        self.bridge._worker_process.wait(timeout=5)
        self.assertFalse((self.root / 'state/active').exists())
        self.assertNotIn(CODE, (self.root / 'state/last.json').read_text())
        self.assertEqual(self.bridge.account()['account'], 'logged_out')

    def test_cli_commands_reconnect_to_same_worker_across_processes(self):
        session_id = str(uuid.uuid4())
        args = [sys.executable, '-m', 'harmony_delivery.signing.login_bridge',
                '--state-dir', str(self.root / 'state'), '--deveco-home', str(self.sdk),
                '--package-root', str(self.package), '--home', str(self.home), '--node', str(self.node)]

        def invoke(request):
            result = subprocess.run(args, input=json.dumps(request).encode(), stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, timeout=20, check=False,
                                    cwd=str(Path(bridge.__file__).resolve().parents[2]))
            answer = json.loads(result.stdout)
            self.assertEqual(result.returncode, 0, answer)
            self.assertTrue(answer['ok'])
            return answer['data']

        started = invoke({'op': 'start', 'id': session_id})
        self.assertEqual(started['state'], 'waiting')
        self.assertEqual(invoke({'op': 'status', 'id': session_id})['authorizationUrl'], started['authorizationUrl'])
        self.assertEqual(invoke({'op': 'callback', 'id': session_id,
                                 'callback': {'code': CODE, 'tempToken': 'opaque-token', 'siteId': '1'}})['state'], 'starting')
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if invoke({'op': 'status', 'id': session_id})['state'] == 'authorized':
                break
            time.sleep(0.05)
        else:
            self.fail('authorization state was not recovered across processes')
        self.assertEqual(invoke({'op': 'account'}), {'cliInstalled': True, 'account': 'logged_in'})

    def test_quit_callback_cancels_owned_worker(self):
        session_id = str(uuid.uuid4())
        self.assertEqual(self.bridge.start(session_id)['status'], 'pending')
        result = self.bridge.callback(session_id, {'code': CODE, 'quit': 'access_denied'})
        self.assertEqual(result['status'], 'cancelled')
        self.bridge._worker_process.wait(timeout=5)
        self.assertFalse((self.root / 'state/active').exists())
        self.assertEqual(self.bridge.status(session_id)['status'], 'cancelled')
        self.assertEqual(self.bridge.account()['account'], 'logged_out')

    def test_callback_waits_for_a_slow_local_cli_response(self):
        (self.home / '.slow').write_text('yes')
        session_id = str(uuid.uuid4())
        self.assertEqual(self.bridge.start(session_id)['status'], 'pending')
        started = time.monotonic()
        result = self.bridge.callback(session_id, {'code': CODE, 'tempToken': 'opaque-token', 'siteId': '1'})
        self.assertEqual(result['status'], 'accepted')
        self.assertGreater(time.monotonic() - started, 2.5)
        self._wait_state(session_id, 'logged_in')
        self.bridge._worker_process.wait(timeout=5)

    def test_service_group_termination_recovers_stale_session_without_secret_files(self):
        old_id = str(uuid.uuid4())
        self.assertEqual(self.bridge.start(old_id)['status'], 'pending')
        owner = bridge._read_marker(self.root / 'state/active/owner.json')
        self.addCleanup(self._kill_known_group, owner['cliPid'], owner['cliStart'], owner['boot'])
        self._kill_known_group(owner['cliPid'], owner['cliStart'], owner['boot'])
        self._kill_known_group(owner['pid'], owner['start'], owner['boot'])
        self.bridge._worker_process.wait(timeout=5)
        self.assertEqual(self.bridge.status(old_id)['status'], 'failed')
        self.assertFalse((self.root / 'state/active').exists())
        receipt = (self.root / 'state/last.json').read_text()
        self.assertNotIn(CODE, receipt)
        new_id = str(uuid.uuid4())
        self.assertEqual(self.bridge.start(new_id)['status'], 'pending')
        self.bridge.cancel(new_id)
        self.bridge._worker_process.wait(timeout=5)

    def test_dead_worker_with_live_cli_blocks_recovery_until_cli_is_gone(self):
        old_id = str(uuid.uuid4())
        self.assertEqual(self.bridge.start(old_id)['status'], 'pending')
        owner = bridge._read_marker(self.root / 'state/active/owner.json')
        self.addCleanup(self._kill_known_group, owner['cliPid'], owner['cliStart'], owner['boot'])
        self._kill_known_group(owner['pid'], owner['start'], owner['boot'])
        self.bridge._worker_process.wait(timeout=5)
        with self.assertRaises(bridge.BridgeError) as caught:
            self.bridge.status(old_id)
        self.assertEqual(caught.exception.code, 'E_AUTH_SESSION_RESIDUAL')
        self.assertTrue((self.root / 'state/active').exists())
        self._kill_known_group(owner['cliPid'], owner['cliStart'], owner['boot'])
        self.assertEqual(self.bridge.status(old_id)['status'], 'failed')
        self.assertFalse((self.root / 'state/active').exists())


if __name__ == '__main__':
    unittest.main()
