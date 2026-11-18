"""Local, isolated TLS fixtures for Relay integration tests."""
import hashlib
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[5]


def stop_process(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


class Relay:
    def __init__(self, *, auth_timeout_ms=None, heartbeat_interval_ms=None, heartbeat_timeout_ms=None,
                 proxy_ready_timeout_ms=None, proxy_idle_timeout_ms=None, capture_events=False,
                 event_log_path=None):
        self.capture_events = capture_events
        self.event_log_path = Path(event_log_path) if event_log_path is not None else None
        self._event_log_file = None
        self.event_log = ''
        self.timing = {
            'RELAY_AUTH_TIMEOUT_MS': auth_timeout_ms,
            'RELAY_HEARTBEAT_INTERVAL_MS': heartbeat_interval_ms,
            'RELAY_HEARTBEAT_TIMEOUT_MS': heartbeat_timeout_ms,
            'RELAY_PROXY_READY_TIMEOUT_MS': proxy_ready_timeout_ms,
            'RELAY_PROXY_IDLE_TIMEOUT_MS': proxy_idle_timeout_ms,
        }

    def command(self, *args):
        subprocess.run([sys.executable, str(ROOT / 'src/public/relay/scripts/pairing.py'), *args,
                        '--directory', str(self.directory)], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)

    def __enter__(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='harmony-relay-test-')
        self.directory = Path(self.tmp.name) / 'pairing'
        with socket.socket() as first, socket.socket() as second:
            first.bind(('127.0.0.1', 0)); second.bind(('127.0.0.1', 0))
            self.reg_port = first.getsockname()[1]; self.proxy_port = second.getsockname()[1]
        self.command('init', '--host', '127.0.0.1', '--port', str(self.reg_port))
        self.trust = json.loads((self.directory / 'trust.json').read_text(encoding='utf-8'))
        self.foreman_profile = self.directory / 'foreman-pairing.json'
        environment = {**os.environ, 'REG_PORT': str(self.reg_port), 'PROXY_PORT': str(self.proxy_port),
                 'TLS_CERT_FILE': str(self.directory / 'server-cert.pem'),
                 'TLS_KEY_FILE': str(self.directory / 'server-key.pem'),
                 'RELAY_STATE_FILE': str(self.directory / 'relay-state.json')}
        environment.update({name: str(value) for name, value in self.timing.items() if value is not None})
        try:
            if self.event_log_path is not None:
                self._event_log_file = self.event_log_path.open('wb')
            stdout = (self._event_log_file if self._event_log_file is not None else
                      subprocess.PIPE if self.capture_events else subprocess.DEVNULL)
            self.process = subprocess.Popen(['node', str(ROOT / 'src/public/relay/src/server.js')], cwd=ROOT,
                env=environment, stdout=stdout, stderr=subprocess.DEVNULL)
        except Exception:
            self._close_event_log_file()
            self.tmp.cleanup()
            raise
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                self._close_event_log_file()
                self.tmp.cleanup(); raise RuntimeError('Local relay exited before it became ready')
            try:
                with socket.create_connection(('127.0.0.1', self.reg_port), timeout=.2):
                    return self
            except OSError:
                time.sleep(.05)
        stop_process(self.process)
        self._close_event_log_file()
        self.tmp.cleanup()
        raise TimeoutError('Local relay did not become ready')

    def _close_event_log_file(self):
        if self._event_log_file is not None:
            try: self._event_log_file.close()
            finally: self._event_log_file = None

    def invite(self):
        self.command('invite')
        return (self.directory / 'pairing-code.txt').read_text(encoding='utf-8').strip()

    def foreman(self):
        profile = json.loads(self.foreman_profile.read_text(encoding='utf-8'))
        return {key: profile[key] for key in ('version', 'credentialId', 'token')}

    def revoke(self, role):
        self.command('revoke', '--role', role)

    def __exit__(self, *args):
        stop_process(self.process)
        if self.capture_events:
            output, _ = self.process.communicate(timeout=5)
            self.event_log = (output or b'').decode('utf-8', errors='replace')
        if self.event_log_path is not None:
            self._close_event_log_file()
            try: self.event_log = self.event_log_path.read_text(encoding='utf-8', errors='replace')
            except OSError: self.event_log = ''
        self.tmp.cleanup()


class Wire:
    def __init__(self, relay, *, auto_pong=True):
        context = ssl.create_default_context(cadata=relay.trust['ca'])
        raw = socket.create_connection(('127.0.0.1', relay.reg_port), timeout=5)
        try:
            self.sock = context.wrap_socket(raw, server_hostname=relay.trust['serverName'])
            digest = hashlib.sha256(self.sock.getpeercert(binary_form=True)).hexdigest()
            if digest != relay.trust['serverCertSha256'].lower():
                raise ssl.SSLError('certificate pin mismatch')
        except Exception:
            raw.close(); raise
        self.sock.settimeout(8); self.buffer = b''
        self.auto_pong = auto_pong

    def __enter__(self): return self
    def __exit__(self, *args): self.sock.close()
    def send(self, text): self.sock.sendall((text + '\n').encode('utf-8'))
    def send_json(self, verb, value): self.send(verb + ' ' + json.dumps(value, ensure_ascii=False, separators=(',', ':')))
    def receive(self):
        data = self.sock.recv(65536)
        if not data: raise EOFError('Local test connection closed unexpectedly')
        self.buffer += data
    def line(self, prefix):
        deadline = time.monotonic() + 10
        prefixes = (prefix,) if isinstance(prefix, str) else prefix
        while time.monotonic() < deadline:
            while b'\n' not in self.buffer: self.receive()
            line, self.buffer = self.buffer.split(b'\n', 1)
            text = line.decode('utf-8')
            if text == 'PING':
                if self.auto_pong: self.send('PONG')
            elif text.startswith(prefixes): return text
        raise TimeoutError('Expected local protocol response was not received')
    def read(self, length):
        while len(self.buffer) < length: self.receive()
        data, self.buffer = self.buffer[:length], self.buffer[length:]
        return data
    def pair(self, code):
        self.send_json('PAIR', {'version': 2, 'code': code})
        return json.loads(self.line('PAIRED ')[7:])
    def auth(self, credential):
        self.send_json('AUTH', {'version': 2, 'credentialId': credential['credentialId'], 'token': credential['token']})
        return json.loads(self.line('AUTH_OK ')[8:])
    def courier(self, relay):
        credential = self.pair(relay.invite()); self.auth(credential); return credential
