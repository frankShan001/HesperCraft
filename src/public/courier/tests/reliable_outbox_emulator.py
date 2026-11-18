"""Isolated emulator test: Foreman STATUS recovery and same-ID CHAT outbox retry.

Uses a temporary TLS CA, approved lab debug identity, and explicit emulator target.
No real Relay, phone, AI, or production credential is contacted.
"""

import base64
import hashlib
import json
import os
from pathlib import Path
import socket
import ssl
import threading
import shlex

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding

from native_bootstrap_emulator import (BUNDLE, FILES_RELATIVE, build_signed,
                                       receive_public_key, signed_project, wait_for_debug_mount)
from tls_emulator_smoke import certificate_files, temporary_fixture
from ui_driver import Emulator

ROOT = Path(__file__).resolve().parents[4]
PORT = 19139


class RecoveryServer:
    def __init__(self, certfile, keyfile, credential):
        self.credential = credential
        self.listener = socket.socket()
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.bind(('127.0.0.1', 0))
        self.listener.listen(2)
        self.listener.settimeout(.5)
        self.port = self.listener.getsockname()[1]
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.context.load_cert_chain(certfile, keyfile)
        self.stop = threading.Event()
        self.initial_sync = threading.Event()
        self.foreman_sync = threading.Event()
        self.second_chat = threading.Event()
        self.errors = []
        self.chat_payloads = []
        self.auth_count = 0
        self.sync_count = 0
        self.foreman_up = False
        self.active = None
        self.file = None
        self.lock = threading.Lock()
        self.thread = threading.Thread(target=self.serve, daemon=True)

    def start(self): self.thread.start()

    def send(self, command, payload):
        with self.lock:
            if not self.file: return
            self.file.write((command + ' ' + json.dumps(payload, separators=(',', ':')) + '\n').encode())
            self.file.flush()

    def serve(self):
        while not self.stop.is_set():
            try:
                raw, _ = self.listener.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                with raw, self.context.wrap_socket(raw, server_side=True) as secure:
                    self.active = secure
                    self.file = secure.makefile('rwb')
                    authenticated = False
                    while not self.stop.is_set():
                        line = self.file.readline(24577)
                        if not line: break
                        command, _, payload = line.decode().strip().partition(' ')
                        if command == 'AUTH':
                            value = json.loads(payload)
                            if value != {'version': 2, 'credentialId': self.credential['credentialId'],
                                         'token': self.credential['token']}:
                                raise AssertionError('E_FIXTURE_AUTH')
                            authenticated = True
                            self.auth_count += 1
                            self.send('AUTH_OK', {'version': 2, 'ownerId': self.credential['ownerId'],
                                'deviceId': self.credential['deviceId'], 'role': 'courier',
                                'foremanReady': self.foreman_up})
                        elif command == 'SYNC':
                            if not authenticated: raise AssertionError('E_FIXTURE_SYNC_AUTH')
                            self.sync_count += 1
                            if self.foreman_up and self.sync_count == 2:
                                self.send('TASK', {'version': 1, 'ownerId': self.credential['ownerId'],
                                    'deviceId': self.credential['deviceId'], 'taskId': 'fixture-interrupted-task',
                                    'requestId': 'fixture-interrupted-request', 'text': '旧任务', 'seq': 1,
                                    'state': 'interrupted', 'stage': 'interrupted',
                                    'error': {'code': 'E_TASK_INTERRUPTED', 'message': '执行端重启'}})
                                self.foreman_sync.set()
                            self.send('SYNC_DONE', {'cursor': 1 if self.foreman_up else 0,
                                'ownerId': self.credential['ownerId'], 'deviceId': self.credential['deviceId']})
                            if self.sync_count == 1: self.initial_sync.set()
                        elif command == 'CHAT':
                            if not authenticated: raise AssertionError('E_FIXTURE_CHAT_AUTH')
                            value = json.loads(payload)
                            self.chat_payloads.append(value)
                            if len(self.chat_payloads) == 1:
                                secure.shutdown(socket.SHUT_RDWR)
                                break
                            if value != self.chat_payloads[0]: raise AssertionError('E_FIXTURE_DUPLICATE_ID')
                            self.send('TASK', {'version': 1, 'ownerId': self.credential['ownerId'],
                                'deviceId': self.credential['deviceId'], 'taskId': 'fixture-outbox-task',
                                'requestId': value['requestId'], 'text': value['text'], 'seq': 2,
                                'state': 'succeeded', 'stage': 'succeeded', 'summary': '同一请求完成'})
                            self.second_chat.set()
                        elif command == 'PING':
                            with self.lock:
                                self.file.write(b'PONG\n'); self.file.flush()
                        elif command in ('ACK', 'PONG'):
                            pass
                        else:
                            raise AssertionError('E_FIXTURE_COMMAND')
            except (ssl.SSLError, OSError):
                pass
            except Exception as error:
                self.errors.append(type(error).__name__)
            finally:
                self.file = None
                self.active = None

    def bring_foreman_online(self):
        self.foreman_up = True
        self.send('STATUS', {'foremanReady': True})

    def close(self):
        self.stop.set()
        if self.active:
            try: self.active.shutdown(socket.SHUT_RDWR)
            except OSError: pass
            try: self.active.close()
            except OSError: pass
        self.listener.close()


def main():
    config = json.loads((ROOT / 'local/config/device-lab.json').read_text(encoding='utf-8'))
    entry = config['devices'][1]
    if entry.get('model') != 'emulator': raise RuntimeError('E_FIXTURE_TARGET')
    device = Emulator(config['hdc'], target=entry['target'])
    with temporary_fixture() as directory:
        ca, pin, certfile, keyfile = certificate_files(directory)
        credential = {'version': 2, 'credentialId': 'outbox-fixture',
                      'token': os.urandom(24).hex(), 'ownerId': 'fixture-owner',
                      'deviceId': 'fixture-phone', 'role': 'courier'}
        server = RecoveryServer(certfile, keyfile, credential)
        trust = {'version': 2, 'host': '127.0.0.1', 'port': PORT,
                 'serverName': 'localhost', 'ca': ca, 'serverCertSha256': pin}
        hap = build_signed(signed_project(directory, trust))
        installed = False
        mapped = False
        try:
            if 'success' not in device.run('install', '-r', str(hap)).lower():
                raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            server.start()
            if f'tcp:{PORT} ' in device.run('fport', 'ls'):
                raise RuntimeError('E_FIXTURE_PORT_BUSY')
            device.run('rport', f'tcp:{PORT}', f'tcp:{server.port}')
            mapped = True
            device.shell(f'aa start -b {BUNDLE} -a EntryAbility')
            wait_for_debug_mount(device)
            device.wait(lambda rows: any(row.get('id') == 'nav-connection' for row in rows), timeout=20)
            public_der, public_key = receive_public_key(device, directory)
            plaintext = json.dumps(credential, separators=(',', ':')).encode()
            ciphertext = public_key.encrypt(plaintext, padding.OAEP(
                mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
            envelope = {'version': 1, 'keyId': hashlib.sha256(public_der).hexdigest(),
                        'ciphertext': base64.b64encode(ciphertext).decode()}
            path = directory / 'factory-bootstrap-envelope.json'
            path.write_text(json.dumps(envelope), encoding='utf-8')
            device.run('file', 'send', '-b', BUNDLE, str(path),
                       FILES_RELATIVE + 'factory-bootstrap-envelope.json')
            if not server.initial_sync.wait(25): raise RuntimeError('E_FIXTURE_INITIAL_SYNC')
            server.bring_foreman_online()
            if not server.foreman_sync.wait(10): raise RuntimeError('E_FIXTURE_STATUS_SYNC')
            device.click('nav-create')
            device.wait(device.contains('执行中断'), timeout=12)
            device.click('prompt-input')
            device.shell('uitest uiInput text ' + shlex.quote('fixture request after executor restart'))
            device.wait(lambda rows: any(row.get('id') == 'send-button' for row in rows), timeout=8)
            device.click('send-button')
            if not server.second_chat.wait(25): raise RuntimeError('E_FIXTURE_OUTBOX_RETRY')
            device.wait(device.contains('同一请求完成'), timeout=15)
            if len(server.chat_payloads) != 2 or server.chat_payloads[0] != server.chat_payloads[1]:
                raise RuntimeError('E_FIXTURE_OUTBOX_ID')
            if server.errors: raise RuntimeError('E_FIXTURE_SERVER')
            print('PASS: STATUS ready triggered SYNC and interrupted TASK; lost CHAT receipt retried same request ID',
                  flush=True)
        finally:
            if mapped:
                try: device.run('fport', 'rm', f'tcp:{PORT}', f'tcp:{server.port}')
                except Exception: pass
            if installed: device.run('uninstall', BUNDLE)
            server.close()


if __name__ == '__main__':
    main()
