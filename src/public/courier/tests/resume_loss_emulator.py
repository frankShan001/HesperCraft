"""Emulator-only native RESUME loss and recovery regression.

The fixture uses a temporary TLS CA and the approved lab debug identity.
It never contacts a production Relay, phone, Foreman, or AI engine. The
device target must be explicit, and the script refuses non-emulator models.
"""

import argparse
import base64
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import ssl
import threading
import time

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding

from native_bootstrap_emulator import (BUNDLE, FILES_RELATIVE, SOURCE, build_signed,
                                       receive_public_key, signed_project, wait_for_debug_mount)
from tls_emulator_smoke import certificate_files, temporary_fixture
from ui_driver import Emulator

ROOT = Path(__file__).resolve().parents[4]
TASK_ID = 'fixture-resume-loss-task'
REQUEST_ID = 'fixture-resume-loss-request'


class ResumeLossRelay:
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
        self.first_sync = threading.Event()
        self.first_resume = threading.Event()
        self.reconnected_sync = threading.Event()
        self.second_resume = threading.Event()
        self.online_recovery_sync = threading.Event()
        self.auth_count = 0
        self.sync_count = 0
        self.resume_count = 0
        self.task_send_count = 0
        self.foreman_ready = True
        self.errors = []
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

    def sync_done(self, offline=False):
        # Mirrors Relay server.js offline SYNC_DONE {cursor: afterSeq, offline:true}.
        body = {'cursor': 1, 'offline': True} if offline else {
            'cursor': 1, 'ownerId': self.credential['ownerId'],
            'deviceId': self.credential['deviceId']}
        self.send('SYNC_DONE', body)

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
                            expected = {'version': 2, 'credentialId': self.credential['credentialId'],
                                        'token': self.credential['token']}
                            if json.loads(payload) != expected: raise AssertionError('E_FIXTURE_AUTH')
                            authenticated = True
                            self.auth_count += 1
                            self.send('AUTH_OK', {'version': 2, 'ownerId': self.credential['ownerId'],
                                'deviceId': self.credential['deviceId'], 'role': 'courier',
                                'foremanReady': self.foreman_ready})
                        elif command == 'SYNC':
                            if not authenticated: raise AssertionError('E_FIXTURE_SYNC_AUTH')
                            value = json.loads(payload)
                            expected_cursor = 0 if self.sync_count == 0 else 1
                            if value != {'version': 1, 'afterSeq': expected_cursor}:
                                raise AssertionError('E_FIXTURE_SYNC_CURSOR')
                            self.sync_count += 1
                            if self.sync_count == 1:
                                self.send('TASK', {'version': 1, 'ownerId': self.credential['ownerId'],
                                    'deviceId': self.credential['deviceId'], 'taskId': TASK_ID,
                                    'requestId': REQUEST_ID, 'text': '临时恢复任务', 'seq': 1,
                                    'state': 'failed', 'stage': 'failed', 'deliveryResumable': True,
                                    'error': {'code': 'E_FIXTURE_DELIVERY', 'message': '等待继续交付'}})
                                self.task_send_count += 1
                                self.sync_done()
                                self.first_sync.set()
                            else:
                                self.sync_done(offline=not self.foreman_ready)
                                if self.sync_count == 2: self.reconnected_sync.set()
                                if self.sync_count >= 3 and self.foreman_ready:
                                    self.online_recovery_sync.set()
                        elif command == 'RESUME':
                            if not authenticated or json.loads(payload) != {'version': 1, 'taskId': TASK_ID}:
                                raise AssertionError('E_FIXTURE_RESUME')
                            self.resume_count += 1
                            if self.resume_count == 1:
                                self.first_resume.set()
                                try: secure.shutdown(socket.SHUT_RDWR)
                                except OSError: pass
                                break
                            if self.resume_count == 2:
                                # A same-connection completion must not unlock this attempt.
                                self.sync_done()
                                self.second_resume.set()
                            else:
                                raise AssertionError('E_FIXTURE_AUTO_RESUME')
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

    def foreman_offline(self):
        self.foreman_ready = False
        self.send('STATUS', {'foremanReady': False})
        self.sync_done(offline=True)

    def foreman_online(self):
        self.foreman_ready = True
        self.send('STATUS', {'foremanReady': True})

    def close(self):
        self.stop.set()
        if self.active:
            try: self.active.shutdown(socket.SHUT_RDWR)
            except OSError: pass
            try: self.active.close()
            except OSError: pass
        self.listener.close()


def has_button(device, text):
    return any(row.get('text') == text for row in device.layout())


def assert_pending(device, stage):
    device.wait(lambda rows: any(row.get('text') == '等待工厂确认' for row in rows), timeout=10)
    if has_button(device, '继续交付'):
        raise RuntimeError('E_FIXTURE_PREMATURE_RESUME_' + stage)


def run_case(args, result):
    config = json.loads((ROOT / 'local/config/device-lab.json').read_text(encoding='utf-8'))
    entry = config['devices'][args.target_index]
    if entry.get('model') != 'emulator': raise RuntimeError('E_FIXTURE_TARGET')
    if args.device_port < 1024 or args.device_port > 65535:
        raise RuntimeError('E_FIXTURE_PORT')
    device = Emulator(config['hdc'], target=entry['target'])
    with temporary_fixture() as directory:
        ca, pin, certfile, keyfile = certificate_files(directory)
        credential = {'version': 2, 'credentialId': 'resume-loss-fixture',
                      'token': os.urandom(24).hex(), 'ownerId': 'fixture-owner',
                      'deviceId': 'fixture-phone', 'role': 'courier'}
        server = ResumeLossRelay(certfile, keyfile, credential)
        trust = {'version': 2, 'host': '127.0.0.1', 'port': args.device_port,
                 'serverName': 'localhost', 'ca': ca, 'serverCertSha256': pin}
        hap = build_signed(signed_project(directory, trust))
        result['fixtureHapSha256'] = hashlib.sha256(hap.read_bytes()).hexdigest()
        sources = ['entry/src/main/ets/service/TunnelService.ets',
                   'entry/src/main/ets/model/Conversation.ts',
                   'entry/src/main/ets/pages/Index.ets']
        hashes_by_file = {name: hashlib.sha256((SOURCE / name).read_bytes()).hexdigest()
                          for name in sources}
        result['sourceSha256'] = hashes_by_file
        result['sourceCombinedSha256'] = hashlib.sha256(''.join(
            f'{name}\0{hashes_by_file[name]}\n' for name in sources).encode()).hexdigest()
        installed = False
        mapped = False
        try:
            if 'success' not in device.run('install', '-r', str(hap)).lower():
                raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            server.start()
            if f'tcp:{args.device_port} ' in device.run('fport', 'ls'):
                raise RuntimeError('E_FIXTURE_PORT_BUSY')
            device.run('rport', f'tcp:{args.device_port}', f'tcp:{server.port}')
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
            if not server.first_sync.wait(25): raise RuntimeError('E_FIXTURE_INITIAL_SYNC')
            device.click('nav-create')
            device.wait(lambda rows: any(row.get('text') == '继续交付' for row in rows), timeout=15)
            result['assertions']['initialTaskShown'] = True
            device.click(text='继续交付')
            if not server.first_resume.wait(8): raise RuntimeError('E_FIXTURE_FIRST_RESUME')
            result['assertions']['firstResumeReceived'] = True
            if not server.reconnected_sync.wait(35): raise RuntimeError('E_FIXTURE_RECONNECT_SYNC')
            device.wait(lambda rows: any(row.get('text') == '继续交付' for row in rows), timeout=15)
            result['assertions']['reconnectSameSeqRestoredButton'] = True
            if server.resume_count != 1: raise RuntimeError('E_FIXTURE_AUTO_RESUME')
            result['assertions']['noAutomaticResumeAfterReconnect'] = True
            device.click(text='继续交付')
            if not server.second_resume.wait(8): raise RuntimeError('E_FIXTURE_SECOND_RESUME')
            if server.auth_count != 2: raise RuntimeError('E_FIXTURE_EXTRA_TLS')
            time.sleep(1)
            assert_pending(device, 'SAME_CONNECTION')
            result['assertions']['sameConnectionDoneStayedPending'] = True
            server.foreman_offline()
            time.sleep(1)
            assert_pending(device, 'OFFLINE_DONE')
            if server.auth_count != 2: raise RuntimeError('E_FIXTURE_EXTRA_TLS')
            result['assertions']['offlineDoneStayedPending'] = True
            server.foreman_online()
            if not server.online_recovery_sync.wait(12): raise RuntimeError('E_FIXTURE_ONLINE_SYNC')
            device.wait(lambda rows: any(row.get('text') == '继续交付' for row in rows), timeout=12)
            time.sleep(1)
            if server.resume_count != 2 or server.errors or server.auth_count != 2 or server.task_send_count != 1:
                raise RuntimeError('E_FIXTURE_RELAY')
            result['assertions']['foremanOnlineRestoredButton'] = True
            result['assertions']['noUnexpectedTlsReconnect'] = True
            result['assertions']['noDuplicateTaskOrAutomaticResume'] = True
            print('PASS: RESUME loss recovered after reconnect SYNC; same-connection/offline DONE stayed pending; '
                  'Foreman online SYNC restored button without auto RESUME', flush=True)
        finally:
            result['counts'] = {'auth': server.auth_count, 'sync': server.sync_count,
                                'resume': server.resume_count, 'taskSent': server.task_send_count}
            if mapped:
                try: device.run('fport', 'rm', f'tcp:{args.device_port}', f'tcp:{server.port}')
                except Exception: pass
            if installed: device.run('uninstall', BUNDLE)
            server.close()


def main(args):
    output = None
    if args.output:
        output = Path(args.output).resolve()
        allowed = (ROOT / 'local/soak').resolve()
        if not output.is_relative_to(allowed) or output.suffix.lower() != '.json':
            raise RuntimeError('E_FIXTURE_OUTPUT_PATH')
    result = {'status': 'running',
              'startedUtc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'finishedUtc': None, 'fixtureHapSha256': None,
              'sourceSha256': {}, 'sourceCombinedSha256': None,
              'counts': {'auth': 0, 'sync': 0, 'resume': 0, 'taskSent': 0},
              'assertions': {'initialTaskShown': False, 'firstResumeReceived': False,
                             'reconnectSameSeqRestoredButton': False,
                             'noAutomaticResumeAfterReconnect': False,
                             'sameConnectionDoneStayedPending': False,
                             'offlineDoneStayedPending': False,
                             'foremanOnlineRestoredButton': False,
                             'noUnexpectedTlsReconnect': False,
                             'noDuplicateTaskOrAutomaticResume': False}}
    try:
        run_case(args, result)
        result['status'] = 'passed'
    except Exception as error:
        message = str(error)
        result['status'] = 'failed'
        result['errorCode'] = message if re.fullmatch(r'E_[A-Z0-9_]{1,64}', message) else 'E_FIXTURE_FAILED'
        raise
    finally:
        result['finishedUtc'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        if output:
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target-index', type=int, required=True)
    parser.add_argument('--device-port', type=int, default=19147)
    parser.add_argument('--output', help='safe JSON result under local/soak only')
    main(parser.parse_args())
