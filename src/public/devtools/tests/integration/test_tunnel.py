"""Loopback-only checks of authenticated TLS and the framed device channel."""
import json
import socket
import unittest
from tests.integration.support import Relay, Wire


class TunnelTests(unittest.TestCase):
    def test_unknown_proxy_sessions_still_rejected(self):
        for command in ('READY', 'CLOSE', 'DATA'):
            with self.subTest(command=command), Relay() as relay, Wire(relay) as phone:
                phone.courier(relay)
                phone.send(command + ' s999999' + (' 1' if command == 'DATA' else ''))
                if command == 'DATA':
                    phone.sock.sendall(b'x')
                error = json.loads(phone.line('AUTH_ERROR ')[11:])
                self.assertEqual(error['code'], 'E_AUTH_ROLE')

    def test_closed_session_history_is_not_shared_with_a_replacement_phone_socket(self):
        with Relay() as relay, Wire(relay) as phone:
            credential = phone.courier(relay)
            hdc = socket.create_connection(('127.0.0.1', relay.proxy_port), timeout=5)
            sid = phone.line('OPEN ').split()[1]
            hdc.close()
            self.assertEqual(phone.line('CLOSE '), 'CLOSE ' + sid)
            with Wire(relay) as replacement:
                replacement.auth(credential)
                replacement.send('READY ' + sid)
                error = json.loads(replacement.line('AUTH_ERROR ')[11:])
                self.assertEqual(error['code'], 'E_AUTH_ROLE')

    def test_closed_proxy_late_frames_do_not_disconnect_authenticated_phone(self):
        for command in ('READY', 'CLOSE', 'DATA'):
            with self.subTest(command=command), Relay() as relay, Wire(relay) as phone:
                phone.courier(relay)
                hdc = socket.create_connection(('127.0.0.1', relay.proxy_port), timeout=5)
                sid = phone.line('OPEN ').split()[1]
                hdc.close()
                self.assertEqual(phone.line('CLOSE '), 'CLOSE ' + sid)
                if command == 'DATA':
                    # The obsolete payload contains a protocol-looking line. Its
                    # bytes must be consumed as data before parsing the next PING.
                    payload = b'UNKNOWN_COMMAND\n'
                    phone.sock.sendall(f'DATA {sid} {len(payload)}\n'.encode() + payload[:3])
                    phone.sock.sendall(payload[3:] + b'PING\n')
                else:
                    phone.send(command + ' ' + sid)
                    phone.send('PING')
                self.assertEqual(phone.line(('PONG', 'AUTH_ERROR ')), 'PONG')
                # A later device channel still works on the same TLS connection.
                with socket.create_connection(('127.0.0.1', relay.proxy_port), timeout=5) as active:
                    active.settimeout(5)
                    current = phone.line('OPEN ').split()[1]
                    phone.send('READY ' + current)
                    phone.sock.sendall(f'DATA {current} 2\nOK'.encode())
                    self.assertEqual(active.recv(2), b'OK')

    def test_binary_proxy_roundtrip(self):
        with Relay() as relay, Wire(relay) as phone:
            phone.courier(relay)
            with socket.create_connection(('127.0.0.1', relay.proxy_port), timeout=5) as hdc:
                hdc.settimeout(5)
                payload = b'hello\x00\xff\nframed device channel'
                hdc.sendall(payload)
                sid = phone.line('OPEN ').split()[1]
                phone.send('READY ' + sid)
                header = phone.line('DATA ').split()
                self.assertEqual(header[1], sid)
                self.assertEqual(phone.read(int(header[2])), payload)
                response = b'HDCD_ECHO:' + payload
                frame = f'DATA {sid} {len(response)}\n'.encode() + response
                phone.sock.sendall(frame[:7]); phone.sock.sendall(frame[7:])
                received = b''
                while len(received) < len(response): received += hdc.recv(4096)
                self.assertEqual(received, response)

    def test_offline_foreman_is_explicitly_not_accepted(self):
        with Relay() as relay, Wire(relay) as phone:
            phone.courier(relay)
            phone.send_json('CHAT', {'version':2, 'requestId':'offline', 'kind':'chat', 'sessionId':'default', 'text':'测试'})
            reply = json.loads(phone.line('CHAT-REPLY ')[11:])
            self.assertEqual(reply['requestId'], 'offline')
            self.assertEqual(reply['errorCode'], 'E_EXECUTOR_OFFLINE')

    def test_unready_proxy_queue_has_a_global_bound_and_closes_slow_sessions(self):
        with Relay() as relay, Wire(relay) as phone:
            phone.courier(relay)
            hdc_sockets = []
            try:
                for _ in range(6):
                    hdc = socket.create_connection(('127.0.0.1', relay.proxy_port), timeout=5)
                    hdc.settimeout(2)
                    hdc_sockets.append(hdc)
                    self.assertTrue(phone.line('OPEN ').startswith('OPEN '))
                    hdc.sendall(b'x' * (200 * 1024))
                try:
                    self.assertEqual(hdc_sockets[-1].recv(1), b'')
                except ConnectionResetError:
                    pass
            finally:
                for hdc in hdc_sockets:
                    hdc.close()

    def test_proxy_ready_deadline_and_raw_idle_timeout_release_hdc_sessions(self):
        with Relay(proxy_ready_timeout_ms=200, proxy_idle_timeout_ms=1000) as relay, Wire(relay) as phone:
            phone.courier(relay)
            with socket.create_connection(('127.0.0.1', relay.proxy_port), timeout=5) as hdc:
                hdc.settimeout(2)
                phone.line('OPEN ')
                self.assertEqual(hdc.recv(1), b'')

        with Relay(proxy_ready_timeout_ms=2000, proxy_idle_timeout_ms=250) as relay, Wire(relay) as phone:
            phone.courier(relay)
            with socket.create_connection(('127.0.0.1', relay.proxy_port), timeout=5) as hdc:
                hdc.settimeout(2)
                sid = phone.line('OPEN ').split()[1]
                phone.send('READY ' + sid)
                self.assertEqual(hdc.recv(1), b'')


if __name__ == '__main__': unittest.main()
