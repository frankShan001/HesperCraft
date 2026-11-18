"""Isolated emulator TLS, RESUME, background switch, and foreground recovery smoke.

The fixture uses the approved lab debug identity and a temporary CA. It never
contacts a real relay, phone, or AI service, and removes its HAP after testing.
"""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import socket
import ssl
import threading
import time

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding

from native_bootstrap_emulator import (BUNDLE, FILES_RELATIVE, build_signed,
                                       receive_public_key, signed_project, wait_for_debug_mount)
from tls_emulator_smoke import DEVECO, certificate_files, temporary_fixture
from ui_driver import Emulator


class RecoveryRelay:
    def __init__(self, certfile, keyfile, credential, bad_action_scope=False):
        self.credential = credential
        self.bad_action_scope = bad_action_scope
        self.listener = socket.socket()
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.bind(('127.0.0.1', 0))
        self.listener.listen(3)
        self.listener.settimeout(1)
        self.port = self.listener.getsockname()[1]
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.context.load_cert_chain(certfile, keyfile)
        self.thread = threading.Thread(target=self.serve, daemon=True)
        self.stop = threading.Event()
        self.first_sync = threading.Event()
        self.resumed = threading.Event()
        self.improve_rejected = threading.Event()
        self.second_auth = threading.Event()
        self.active = None
        self.events = []
        self.errors = []
        self.auth_count = 0

    def start(self): self.thread.start()

    @staticmethod
    def send(file, command, data):
        file.write((command + ' ' + json.dumps(data, separators=(',', ':')) + '\n').encode())
        file.flush()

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
                    file = secure.makefile('rwb')
                    authenticated = False
                    while not self.stop.is_set():
                        line = file.readline(24577)
                        if not line: break
                        command, _, payload = line.decode().strip().partition(' ')
                        self.events.append(command)
                        if command == 'AUTH':
                            expected = {'version': 2, 'credentialId': self.credential['credentialId'],
                                        'token': self.credential['token']}
                            if json.loads(payload) != expected: raise AssertionError('E_FIXTURE_AUTH')
                            authenticated = True
                            self.auth_count += 1
                            if self.auth_count > 1: self.second_auth.set()
                            self.send(file, 'AUTH_OK', {'version': 2, 'ownerId': self.credential['ownerId'],
                                'deviceId': self.credential['deviceId'], 'role': 'courier', 'foremanReady': True})
                        elif command == 'SYNC':
                            if not authenticated: raise AssertionError('E_FIXTURE_SYNC')
                            self.send(file, 'SYNC_DONE', {'cursor': 0, 'ownerId': self.credential['ownerId'],
                                'deviceId': self.credential['deviceId']})
                            if self.auth_count == 1:
                                self.send(file, 'TASK', {'version': 1, 'ownerId': self.credential['ownerId'],
                                    'deviceId': self.credential['deviceId'], 'taskId': 'fixture-resume-task',
                                    'requestId': 'fixture-resume-request', 'text': '临时测试任务', 'seq': 1,
                                    'state': 'failed', 'stage': 'failed', 'deliveryResumable': True,
                                    'error': {'code': 'E_FIXTURE_DELIVERY', 'message': '可继续交付'}})
                                self.first_sync.set()
                        elif command == 'RESUME':
                            if not authenticated or json.loads(payload) != {
                                'version': 1, 'taskId': 'fixture-resume-task'}:
                                raise AssertionError('E_FIXTURE_RESUME')
                            self.resumed.set()
                            base = {'version': 1, 'ownerId': self.credential['ownerId'],
                                    'deviceId': self.credential['deviceId'], 'taskId': 'fixture-resume-task',
                                    'requestId': 'fixture-resume-request', 'text': '临时测试任务'}
                            self.send(file, 'TASK', {**base, 'seq': 2, 'state': 'running', 'stage': 'installing'})
                            self.send(file, 'TASK', {**base, 'seq': 3, 'state': 'succeeded',
                                'stage': 'succeeded', 'summary': '临时恢复成功', 'canImprove': True})
                        elif command == 'CHAT':
                            value = json.loads(payload)
                            if not authenticated or value.get('kind') != 'improve' or \
                                    value.get('baseTaskId') != 'fixture-resume-task':
                                raise AssertionError('E_FIXTURE_IMPROVE')
                            self.send(file, 'ACTION_ERROR', {'version': 1, 'action': 'improve',
                                'requestId': value['requestId'], 'ownerId':
                                'different-owner' if self.bad_action_scope else self.credential['ownerId'],
                                'deviceId': self.credential['deviceId'],
                                'error': {'code': 'E_IMPROVE_BASE', 'message': '临时基线不可用'}})
                            self.improve_rejected.set()
                        elif command == 'PING':
                            file.write(b'PONG\n'); file.flush()
                        elif command in ('ACK', 'PONG'):
                            pass
                        else:
                            raise AssertionError('E_FIXTURE_COMMAND')
            except (ssl.SSLError, OSError):
                # A deliberate disconnect can interrupt a TLS read.
                pass
            except Exception as error:
                self.errors.append(type(error).__name__)
            finally:
                self.active = None

    def drop(self):
        if self.active:
            try: self.active.shutdown(socket.SHUT_RDWR)
            except OSError: pass
            try: self.active.close()
            except OSError: pass

    def close(self):
        self.stop.set()
        self.drop()
        self.listener.close()


def main(args):
    device = Emulator(args.hdc, args.target_index)
    with temporary_fixture() as directory:
        ca, pin, certfile, keyfile = certificate_files(directory)
        credential = {'version': 2, 'credentialId': 'recovery-fixture',
                      'token': os.urandom(24).hex(), 'ownerId': 'fixture-owner',
                      'deviceId': 'fixture-phone', 'role': 'courier'}
        server = RecoveryRelay(certfile, keyfile, credential, args.bad_action_scope)
        trust = {'version': 2, 'host': '127.0.0.1', 'port': 19138,
                 'serverName': 'localhost', 'ca': ca, 'serverCertSha256': pin}
        hap = build_signed(signed_project(directory, trust))
        installed = False
        mapping = None
        try:
            if 'success' not in device.run('install', '-r', str(hap)).lower():
                raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            server.start()
            if 'tcp:19138 ' in device.run('fport', 'ls'):
                raise RuntimeError('E_FIXTURE_PORT_BUSY')
            device.run('rport', 'tcp:19138', f'tcp:{server.port}')
            mapping = f'tcp:19138 tcp:{server.port}'
            device.shell(f'aa start -b {BUNDLE} -a EntryAbility')
            wait_for_debug_mount(device)
            device.wait(lambda rows: any(row.get('id') == 'nav-connection' for row in rows), timeout=20)
            public_der, public_key = receive_public_key(device, directory)
            plaintext = json.dumps(credential, separators=(',', ':')).encode()
            ciphertext = public_key.encrypt(plaintext, padding.OAEP(
                mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
            envelope = {'version': 1, 'keyId': hashlib.sha256(public_der).hexdigest(),
                        'ciphertext': base64.b64encode(ciphertext).decode()}
            envelope_file = directory / 'factory-bootstrap-envelope.json'
            envelope_file.write_text(json.dumps(envelope), encoding='utf-8')
            device.run('file', 'send', '-b', BUNDLE, str(envelope_file),
                       FILES_RELATIVE + 'factory-bootstrap-envelope.json')
            device.click('nav-connection')
            device.wait(device.contains('设备通道已连接'), timeout=25)
            if not server.first_sync.wait(5): raise RuntimeError('E_FIXTURE_INITIAL_SYNC')
            device.click('nav-create')
            device.wait(device.contains('继续交付'), timeout=12)
            device.click(text='继续交付')
            if not server.resumed.wait(8):
                raise RuntimeError('E_FIXTURE_RESUME_MISSING commands=' +
                                   ','.join(server.events[-12:]) + ' errors=' + ','.join(server.errors))
            device.wait(device.contains('临时恢复成功'), timeout=12)
            print('PASS: RESUME reused taskId and TASK updated the same row', flush=True)
            device.click(text='修改这个应用')
            device.wait(device.contains('正在修改已安装应用'), timeout=8)
            device.fill('prompt-input', 'add pause button')
            device.wait(lambda rows: any(row.get('id') == 'send-button' for row in rows), timeout=8)
            device.click('send-button')
            if not server.improve_rejected.wait(8): raise RuntimeError('E_FIXTURE_IMPROVE_MISSING')
            if args.bad_action_scope:
                device.click('nav-connection')
                device.wait(device.contains('E_ACTION_FORMAT'), timeout=12)
                print('PASS: mismatched ACTION_ERROR scope stopped the authenticated connection',
                      flush=True)
                return
            device.wait(device.contains('E_IMPROVE_BASE'), timeout=12)
            if 'CHAT' not in server.events: raise RuntimeError('E_FIXTURE_IMPROVE_WIRE')
            print('PASS: improve sent new CHAT with baseTaskId; unaccepted ACTION_ERROR preserved baseline',
                  flush=True)
            device.shell('uitest uiInput keyEvent Home')
            rows = device.layout()
            if any(row.get('id') == 'nav-connection' for row in rows):
                raise RuntimeError('E_FIXTURE_NOT_BACKGROUNDED')
            time.sleep(args.background_seconds)
            server.drop()
            device.shell(f'aa start -b {BUNDLE} -a EntryAbility')
            if not server.second_auth.wait(15): raise RuntimeError('E_FIXTURE_REAUTH')
            device.click('nav-connection')
            device.wait(device.contains('设备通道已连接'), timeout=15)
            device.node('background-status')
            if server.errors: raise RuntimeError('E_FIXTURE_RELAY')
            print('PASS: foreground return reauthenticated after background TLS disconnect; '
                  'background duration=' + str(args.background_seconds) + 's', flush=True)
        finally:
            if mapping:
                try: device.run('fport', 'rm', *mapping.split())
                except Exception: pass
            if installed:
                device.run('uninstall', BUNDLE)
            server.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hdc', default=str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'))
    parser.add_argument('--target-index', type=int, default=0)
    parser.add_argument('--background-seconds', type=int, default=90)
    parser.add_argument('--bad-action-scope', action='store_true')
    main(parser.parse_args())
