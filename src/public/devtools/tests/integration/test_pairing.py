"""Authentication, one-use pairing, revocation and isolation on loopback TLS."""
import hashlib
import json
import socket
import time
import unittest
from tests.integration.support import Relay, Wire


class PairingTests(unittest.TestCase):
    def assert_rejected(self, wire, forbidden_prefix):
        try:
            wire.sock.settimeout(2)
            while True:
                while b'\n' not in wire.buffer: wire.receive()
                line, wire.buffer = wire.buffer.split(b'\n', 1)
                text = line.decode('utf-8')
                if text.startswith('STATUS '): continue
                if text == 'PING': wire.send('PONG'); continue
                self.assertFalse(text.startswith(forbidden_prefix))
                self.assertTrue('ERROR' in text or 'DENIED' in text, 'unexpected response to forbidden request')
                break
        except (EOFError, ConnectionResetError, BrokenPipeError, ssl_error()):
            pass

    def test_unpaired_and_bad_credential_are_rejected(self):
        with Relay() as relay:
            with Wire(relay) as wire:
                wire.send_json('CHAT', {'version':2, 'requestId':'bad', 'kind':'chat', 'sessionId':'default', 'text':'test'})
                self.assert_rejected(wire, 'TASK ')
            with Wire(relay) as wire:
                wire.send_json('AUTH', {'version':2, 'credentialId':'unknown', 'token':'invalid-token-placeholder'})
                self.assert_rejected(wire, 'AUTH_OK ')

    def test_invite_cannot_be_reused_and_revoked_credential_cannot_authenticate(self):
        with Relay() as relay:
            code = relay.invite()
            with Wire(relay) as wire:
                credential = wire.pair(code); wire.auth(credential)
            with Wire(relay) as wire:
                wire.send_json('PAIR', {'version':2, 'code':code})
                self.assert_rejected(wire, 'PAIRED ')
            relay.revoke('courier')
            with Wire(relay) as wire:
                wire.send_json('AUTH', {'version':2, 'credentialId':credential['credentialId'], 'token':credential['token']})
                self.assert_rejected(wire, 'AUTH_OK ')

    def test_courier_cannot_impersonate_foreman_or_target_another_device(self):
        with Relay() as relay, Wire(relay) as first, Wire(relay) as second:
            first_credential = first.courier(relay)
            # AUTH_OK precedes the server's observation write. STATUS is the
            # barrier before this fixture edits the registry in another process.
            first.line('STATUS ')
            # The production invitation is deliberately single-device; construct an
            # unrelated authenticated identity in the isolated fixture for isolation checks.
            second_credential = {'credentialId':'foreign-device', 'token':'test-only-foreign-token-0123456789',
                                 'ownerId':first_credential['ownerId'], 'deviceId':'foreign-device'}
            state_path = relay.directory / 'relay-state.json'
            state = json.loads(state_path.read_text(encoding='utf-8'))
            state['credentials'].append({'credentialId':second_credential['credentialId'],
                'tokenHash':hashlib.sha256(second_credential['token'].encode()).hexdigest(),
                'ownerId':second_credential['ownerId'], 'deviceId':second_credential['deviceId'],
                'role':'courier', 'revoked':False})
            tmp = state_path.with_suffix('.test.tmp')
            tmp.write_text(json.dumps(state), encoding='utf-8'); tmp.replace(state_path)
            second.auth(second_credential)
            second.line('STATUS ')
            first.send_json('TASK', {'version':1, 'ownerId':second_credential['ownerId'],
                                    'deviceId':second_credential['deviceId'], 'taskId':'forged',
                                    'requestId':'forged', 'text':'test', 'seq':1,
                                    'state':'succeeded', 'stage':'succeeded'})
            self.assert_rejected(first, 'TASK ')
            second.sock.settimeout(.3)
            with self.assertRaises(socket.timeout): second.sock.recv(4096)

    def test_resume_is_scoped_and_routed_or_returns_safe_offline_error(self):
        with Relay() as relay, Wire(relay) as phone:
            credential = phone.courier(relay)
            phone.send_json('RESUME', {'version': 1, 'taskId': 'task-123'})
            response = json.loads(phone.line('ACTION_ERROR ')[13:])
            self.assertEqual(response, {
                'version': 1, 'action': 'resume', 'taskId': 'task-123',
                'ownerId': credential['ownerId'], 'deviceId': credential['deviceId'],
                'error': {'code': 'E_EXECUTOR_OFFLINE', 'message': '执行端未连接，任务暂时无法恢复。'},
            })
            with Wire(relay) as foreman:
                foreman.auth(relay.foreman())
                phone.send_json('RESUME', {'version': 1, 'taskId': 'task-123'})
                routed = json.loads(foreman.line('RESUME ')[7:])
                self.assertEqual(routed, {'version': 1, 'taskId': 'task-123',
                    'ownerId': credential['ownerId'], 'deviceId': credential['deviceId']})

    def test_resume_rejects_invalid_task_ids_and_wrong_role(self):
        with Relay() as relay:
            with Wire(relay) as phone:
                phone.courier(relay)
                phone.send_json('RESUME', {'version': 1, 'taskId': '../other'})
                self.assert_rejected(phone, 'ACTION_ERROR ')
            with Wire(relay) as foreman:
                foreman.auth(relay.foreman())
                foreman.send_json('RESUME', {'version': 1, 'taskId': 'task-123'})
                self.assert_rejected(foreman, 'RESUME ')
            with Wire(relay) as courier:
                credential = courier.courier(relay)
                courier.send_json('ACTION_ERROR', {'version': 1, 'action': 'resume', 'taskId': 'task-123',
                    'ownerId': credential['ownerId'], 'deviceId': credential['deviceId'],
                    'error': {'code': 'E_TASK_NOT_FOUND', 'message': 'ignored'}})
                self.assert_rejected(courier, 'ACTION_ERROR ')

    def test_foreman_action_error_requires_scope_and_static_safe_message(self):
        with Relay() as relay, Wire(relay) as phone:
            credential = phone.courier(relay)
            valid = {'version': 1, 'action': 'resume', 'taskId': 'task-123',
                'ownerId': credential['ownerId'], 'deviceId': credential['deviceId'],
                'error': {'code': 'E_TASK_NOT_FOUND', 'message': '未找到可恢复的任务。'}}
            with Wire(relay) as foreman:
                foreman.auth(relay.foreman())
                foreman.send_json('ACTION_ERROR', valid)
                forwarded = json.loads(phone.line('ACTION_ERROR ')[13:])
                self.assertEqual(forwarded, {'version': 1, 'action': 'resume', 'taskId': 'task-123',
                    'ownerId': credential['ownerId'], 'deviceId': credential['deviceId'],
                    'error': {'code': 'E_TASK_NOT_FOUND', 'message': '未找到可恢复的任务。'}})

            with Wire(relay) as foreman:
                foreman.auth(relay.foreman())
                uncertain = {**valid, 'error': {'code': 'E_RESUME_UNCERTAIN', 'message': 'dynamic details ignored'}}
                foreman.send_json('ACTION_ERROR', uncertain)
                normalized = json.loads(phone.line('ACTION_ERROR ')[13:])
                self.assertEqual(normalized['error'], {'code': 'E_RESUME_UNCERTAIN',
                    'message': '安装可能已开始，请先核对手机上的实际版本，避免重复安装。'})
                self.assertEqual(normalized['ownerId'], credential['ownerId'])
                self.assertEqual(normalized['deviceId'], credential['deviceId'])
                write_failed = {**valid, 'error': {'code': 'E_TASK_WRITE', 'message': 'dynamic write error'}}
                foreman.send_json('ACTION_ERROR', write_failed)
                normalized = json.loads(phone.line('ACTION_ERROR ')[13:])
                self.assertEqual(normalized['error'], {'code': 'E_TASK_WRITE',
                    'message': '任务状态写入失败，请稍后重试。'})
                unknown = {**valid, 'error': {'code': 'E_PROVIDER_DETAIL_123', 'message': 'untrusted detail'}}
                foreman.send_json('ACTION_ERROR', unknown)
                normalized = json.loads(phone.line('ACTION_ERROR ')[13:])
                self.assertEqual(normalized['error'], {'code': 'E_RESUME_FAILED',
                    'message': '任务恢复失败，请稍后重试。'})

            with Wire(relay) as foreman:
                foreman.auth(relay.foreman())
                cross_scope = {**valid, 'deviceId': 'another-device'}
                foreman.send_json('ACTION_ERROR', cross_scope)
                self.assert_rejected(foreman, 'ACTION_ERROR ')

    def test_chat_routes_scoped_message_target_and_safe_action_error(self):
        with Relay() as relay, Wire(relay) as phone, Wire(relay) as foreman:
            credential = phone.courier(relay)
            foreman.auth(relay.foreman())
            phone.send_json('CHAT', {'version': 2, 'requestId': 'request-1', 'kind': 'chat',
                'sessionId':'session-1', 'appId':'app-123', 'text': '改进已完成的项目'})
            forwarded = json.loads(foreman.line('CHAT ')[5:])
            self.assertEqual(forwarded['appId'], 'app-123')
            self.assertEqual(forwarded['sessionId'], 'session-1')
            self.assertEqual(forwarded['ownerId'], credential['ownerId'])
            self.assertEqual(forwarded['deviceId'], credential['deviceId'])
            self.assertEqual(forwarded['kind'], 'chat')

            task = {'version': 1, 'ownerId': credential['ownerId'], 'deviceId': credential['deviceId'],
                'taskId': 'task-123', 'requestId': 'request-1', 'text': 'done', 'seq': 1,
                'state': 'succeeded', 'stage': 'succeeded', 'canImprove': True}
            foreman.send_json('TASK', task)
            self.assertTrue(json.loads(phone.line('TASK ')[5:])['canImprove'])

            foreman.send_json('ACTION_ERROR', {'version': 1, 'action': 'improve', 'requestId': 'request-2',
                'ownerId': credential['ownerId'], 'deviceId': credential['deviceId'],
                'error': {'code': 'E_IMPROVE_BASE',
                    'message': '无法基于该任务继续改进；请确认任务已有成功结果。'}})
            error = json.loads(phone.line('ACTION_ERROR ')[13:])
            self.assertEqual(error, {'version': 1, 'action': 'improve', 'requestId': 'request-2',
                'ownerId': credential['ownerId'], 'deviceId': credential['deviceId'],
                'error': {'code': 'E_IMPROVE_BASE',
                    'message': '无法基于该任务继续改进；请确认任务已有成功结果。'}})

            phone.send_json('CHAT', {'version': 2, 'requestId': 'request-3', 'kind': 'chat',
                'sessionId':'session-1', 'text': '不允许覆盖scope', 'ownerId': 'spoofed-owner'})
            self.assert_rejected(phone, 'CHAT-REPLY ')
            with Wire(relay) as reconnected:
                reconnected.auth(credential)
                reconnected.send_json('CHAT', {'version': 2, 'requestId': 'request-4', 'kind': 'chat',
                    'sessionId':'session-1', 'text': 'Foreman仍可处理有效请求'})
                routed = json.loads(foreman.line('CHAT ')[5:])
                self.assertEqual(routed['ownerId'], credential['ownerId'])
                self.assertEqual(routed['deviceId'], credential['deviceId'])

    def test_chat_admission_errors_are_scoped_sanitized_and_keep_transport(self):
        with Relay() as relay, Wire(relay) as phone, Wire(relay) as foreman:
            credential=phone.courier(relay)
            foreman.auth(relay.foreman())
            for code,expected in [('E_SESSION_ARCHIVED','E_SESSION_ARCHIVED'),('E_PROVIDER_UNKNOWN','E_ACTION_FAILED')]:
                foreman.send_json('ACTION_ERROR',{'version':1,'action':'chat','requestId':'declined-chat',
                    'ownerId':credential['ownerId'],'deviceId':credential['deviceId'],
                    'error':{'code':code,'message':'private provider output must not be forwarded'}})
                error=json.loads(phone.line('ACTION_ERROR ')[13:])
                self.assertEqual(error['action'],'chat')
                self.assertEqual(error['requestId'],'declined-chat')
                self.assertEqual(error['error']['code'],expected)
                self.assertNotIn('private',error['error']['message'])
                phone.send('PING');self.assertEqual(phone.line('PONG'),'PONG')
                foreman.send('PING');self.assertEqual(foreman.line('PONG'),'PONG')

    def test_notification_operations_route_requests_and_results_symmetrically(self):
        with Relay() as relay, Wire(relay) as phone, Wire(relay) as foreman:
            credential=phone.courier(relay)
            foreman.auth(relay.foreman())
            for index,op in enumerate(['notifications.status','notifications.register','notifications.unregister']):
                request_id='notification-'+str(index)
                phone.send_json('WORKSPACE',{'version':1,'requestId':request_id,'op':op,'args':{}})
                forwarded=json.loads(foreman.line('WORKSPACE ')[10:])
                self.assertEqual(forwarded['op'],op)
                self.assertEqual(forwarded['ownerId'],credential['ownerId'])
                data={'tokenStored':False,'canAttemptRemotePush':False,'code':'E_PUSH_CONFIG_MISSING','pending':0,'dead':0}
                foreman.send_json('WORKSPACE_RESULT',{'version':1,'requestId':request_id,'op':op,
                    'ownerId':credential['ownerId'],'deviceId':credential['deviceId'],'ok':True,'data':data})
                result=json.loads(phone.line('WORKSPACE_RESULT ')[17:])
                self.assertEqual(result['op'],op);self.assertEqual(result['data'],data)
                phone.send('PING');self.assertEqual(phone.line('PONG'),'PONG')
                foreman.send('PING');self.assertEqual(foreman.line('PONG'),'PONG')

    def test_old_chat_is_declined_without_execution_or_transport_loss(self):
        with Relay() as relay, Wire(relay) as phone, Wire(relay) as foreman:
            credential=phone.courier(relay)
            foreman.auth(relay.foreman())
            phone.send_json('CHAT',{'version':1,'requestId':'old-create','kind':'create',
                'text':'must never execute','ownerId':'spoofed-owner'})
            error=json.loads(phone.line('CHAT-REPLY ')[11:])
            self.assertEqual(error['errorCode'],'E_CLIENT_UPDATE_REQUIRED')
            self.assertEqual(error['requestId'],'old-create')
            phone.send('PING');self.assertEqual(phone.line('PONG'),'PONG')
            phone.send_json('CHAT',{'version':2,'requestId':'new-chat','kind':'chat','sessionId':'session-1','text':'valid'})
            forwarded=json.loads(foreman.line('CHAT ')[5:])
            self.assertEqual(forwarded['requestId'],'new-chat')

    def test_ordinary_chat_cannot_smuggle_a_base_task_id(self):
        with Relay() as relay:
          with Wire(relay) as phone:
            phone.courier(relay)
            phone.send_json('CHAT', {'version': 2, 'requestId': 'request-1', 'kind': 'chat',
                'sessionId':'session-1', 'baseTaskId': 'task-123', 'text': '普通聊天'})
            self.assert_rejected(phone, 'CHAT-REPLY ')
          with Wire(relay) as phone:
            phone.courier(relay)
            phone.send_json('CHAT', {'version': 2, 'requestId': 'request-2', 'kind': 'improve',
                'sessionId':'session-1', 'baseTaskId': 123, 'text': '改进'})
            self.assert_rejected(phone, 'CHAT-REPLY ')

    def test_chat_requires_valid_session_id(self):
        with Relay() as relay:
          for value in (None, '', '../invalid'):
            with Wire(relay) as phone:
                phone.courier(relay)
                payload = {'version':2, 'requestId':'no-session', 'kind':'chat', 'text':'测试'}
                if value is not None: payload['sessionId'] = value
                phone.send_json('CHAT', payload)
                self.assert_rejected(phone, 'CHAT-REPLY ')

    def test_authentication_deadline_closes_unauthenticated_tls_peer(self):
        with Relay(auth_timeout_ms=250, heartbeat_interval_ms=100, heartbeat_timeout_ms=300) as relay:
            with Wire(relay) as wire:
                response = wire.line('AUTH_ERROR ')
                self.assertIn('E_AUTH_REQUIRED', response)
                wire.sock.settimeout(2)
                self.assertEqual(wire.sock.recv(1024), b'')

    def test_security_event_logs_are_static_and_tls_rejects_are_rate_limited(self):
        with Relay(capture_events=True) as relay:
            with Wire(relay) as wire:
                credential = wire.courier(relay)
            time.sleep(.1)
        lines = relay.event_log.splitlines()
        allowed = {'RELAY_READY: TLS and paired device routing enabled', 'ENROLLMENT_ACCEPTED',
            'RELAY_AUTH_COURIER', 'RELAY_DISCONNECT_COURIER', 'RELAY_TLS_REJECT'}
        self.assertTrue(set(lines) <= allowed)
        self.assertIn('ENROLLMENT_ACCEPTED', lines)
        self.assertIn('RELAY_AUTH_COURIER', lines)
        self.assertIn('RELAY_DISCONNECT_COURIER', lines)
        self.assertNotIn(credential['token'], relay.event_log)

        with Relay(capture_events=True) as relay:
            for _ in range(8):
                with socket.create_connection(('127.0.0.1', relay.reg_port), timeout=2) as raw:
                    raw.sendall(b'not a TLS handshake')
            time.sleep(.2)
        lines = relay.event_log.splitlines()
        self.assertLessEqual(lines.count('RELAY_TLS_REJECT'), 5)
        self.assertTrue(set(lines) <= allowed)

    def test_missing_pong_kicks_authenticated_peer(self):
        with Relay(auth_timeout_ms=2000, heartbeat_interval_ms=100, heartbeat_timeout_ms=300) as relay:
            with Wire(relay, auto_pong=False) as wire:
                wire.courier(relay)
                wire.sock.settimeout(2)
                received = b''
                while True:
                    data = wire.sock.recv(4096)
                    if not data:
                        break
                    received += data
                self.assertIn(b'PING\n', received)


def ssl_error():
    import ssl
    return ssl.SSLError


if __name__ == '__main__': unittest.main()



