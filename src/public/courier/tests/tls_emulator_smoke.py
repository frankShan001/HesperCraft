"""Explicit emulator-only RSA bootstrap/TLS/task UI smoke test with temporary credentials.

Builds an unsigned, isolated Courier fixture under the OS temporary directory.
The production trust file and private build profile are never copied or read.
Only a target confirmed by the device itself as ``emulator`` is operated on.
"""

import argparse
import base64
from contextlib import contextmanager
import datetime
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from ui_driver import Emulator


ROOT = Path(__file__).resolve().parents[4]
SOURCE = ROOT / 'src/public/courier'
DEVECO = Path(r'C:\Program Files\Huawei\DevEco Studio')
FIXTURE_BUNDLE = 'com.example.couriertlsfixture'


@contextmanager
def temporary_fixture():
    directory = Path(tempfile.mkdtemp(prefix='courier-tls-emulator-')).resolve()
    if directory.parent != Path(tempfile.gettempdir()).resolve() or \
            not directory.name.startswith('courier-tls-emulator-'):
        raise RuntimeError('E_FIXTURE_TEMP_PATH')
    try:
        yield directory
    finally:
        cleanup_path = '\\\\?\\' + str(directory) if os.name == 'nt' else str(directory)
        for attempt in range(30):
            shutil.rmtree(cleanup_path, ignore_errors=True)
            if not directory.exists(): break
            time.sleep(.5)
        else:
            raise RuntimeError('E_FIXTURE_CLEANUP')


def certificate_files(directory):
    now = datetime.datetime.now(datetime.timezone.utc)
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'Temporary Courier Test CA')])
    ca = (x509.CertificateBuilder().subject_name(ca_name).issuer_name(ca_name)
          .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
          .not_valid_before(now - datetime.timedelta(minutes=1))
          .not_valid_after(now + datetime.timedelta(days=1))
          .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
          .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False,
                                      key_encipherment=False, data_encipherment=False,
                                      key_agreement=False, key_cert_sign=True, crl_sign=True,
                                      encipher_only=False, decipher_only=False), critical=True)
          .sign(ca_key, hashes.SHA256()))
    leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    leaf = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'localhost')]))
            .issuer_name(ca_name).public_key(leaf_key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(hours=8))
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]),
                           critical=False)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(ca_key, hashes.SHA256()))
    certfile = directory / 'server.pem'
    keyfile = directory / 'server-key.pem'
    certfile.write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
    keyfile.write_bytes(leaf_key.private_bytes(serialization.Encoding.PEM,
        serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption()))
    return (ca.public_bytes(serialization.Encoding.PEM).decode(),
            hashlib.sha256(leaf.public_bytes(serialization.Encoding.DER)).hexdigest(),
            certfile, keyfile)


def bootstrap_files(directory, credential, bad_key_id=False):
    key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    private_der = key.private_bytes(serialization.Encoding.DER,
                                    serialization.PrivateFormat.PKCS8,
                                    serialization.NoEncryption())
    public_der = key.public_key().public_bytes(serialization.Encoding.DER,
                                                serialization.PublicFormat.SubjectPublicKeyInfo)
    plaintext = json.dumps(credential, separators=(',', ':')).encode()
    if len(plaintext) > 318: raise AssertionError('fixture credential exceeds RSA OAEP limit')
    ciphertext = key.public_key().encrypt(plaintext, padding.OAEP(
        mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    envelope = {'version': 1, 'keyId': '0' * 64 if bad_key_id else hashlib.sha256(public_der).hexdigest(),
                'ciphertext': base64.b64encode(ciphertext).decode()}
    paths = [directory / 'factory-bootstrap-key.der', directory / 'factory-bootstrap-public.der',
             directory / 'factory-bootstrap-envelope.json']
    paths[0].write_bytes(private_der)
    paths[1].write_bytes(public_der)
    paths[2].write_text(json.dumps(envelope), encoding='utf-8')
    return paths


def isolated_project(directory, trust, bootstrap):
    target = directory / 'courier'
    target.mkdir()
    for folder in ('AppScope', 'hvigor'):
        shutil.copytree(SOURCE / folder, target / folder)
    for filename in ('hvigorfile.ts', 'oh-package.json5'):
        shutil.copy2(SOURCE / filename, target / filename)
    shutil.copy2(SOURCE / 'build-profile.example.json5', target / 'build-profile.json5')
    scripts = target / 'scripts'
    scripts.mkdir()
    for filename in ('package-gate.cjs', 'package_gate.py'):
        shutil.copy2(SOURCE / 'scripts' / filename, scripts / filename)
    entry = target / 'entry'
    entry.mkdir()
    for filename in ('hvigorfile.ts', 'oh-package.json5', 'build-profile.json5', 'obfuscation-rules.txt'):
        shutil.copy2(SOURCE / 'entry' / filename, entry / filename)
    shutil.copytree(SOURCE / 'entry/src/main', entry / 'src/main',
                    ignore=lambda folder, names: {'relay-trust.json'} if Path(folder).name == 'rawfile' else set())
    (entry / 'src/main/resources/rawfile/relay-trust.json').write_text(
        json.dumps(trust), encoding='utf-8')
    for source in bootstrap:
        shutil.copy2(source, entry / 'src/main/resources/rawfile' / source.name)
    # Seed only the isolated fixture sandbox, while preserving the real Ability,
    # appearance initialization, notification targeting and lifecycle callbacks.
    ability = entry / 'src/main/ets/entryability/EntryAbility.ets'
    source = ability.read_text(encoding='utf-8')
    marker = '    void this.prepareAppearanceAndLoad(windowStage);'
    if source.count(marker) != 1:
        raise RuntimeError('E_FIXTURE_ABILITY_SHAPE')
    source = "import { fileIo } from '@kit.CoreFileKit';\n" + source
    source = source.replace(marker, '    void this.seedFixtureAndLoad(windowStage);')
    insert = source.rfind('\n}')
    if insert < 0: raise RuntimeError('E_FIXTURE_ABILITY_SHAPE')
    seed = """
  private async seedFixtureAndLoad(stage: window.WindowStage): Promise<void> {
    const marker = this.context.filesDir + '/fixture-seeded';
    if (!(await fileIo.access(marker))) {
      for (const name of ['factory-bootstrap-key.der', 'factory-bootstrap-public.der',
        'factory-bootstrap-envelope.json']) {
        const bytes = await this.context.resourceManager.getRawFileContent(name);
        const file = await fileIo.open(this.context.filesDir + '/' + name,
          fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
        try { await fileIo.write(file.fd, bytes.buffer.slice(bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength) as ArrayBuffer); }
        finally { await fileIo.close(file); }
      }
      const sentinel = await fileIo.open(marker, fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.CREATE);
      try { await fileIo.write(sentinel.fd, '1'); }
      finally { await fileIo.close(sentinel); }
    }
    await this.prepareAppearanceAndLoad(stage);
  }
"""
    ability.write_text(source[:insert] + '\n' + seed + source[insert:], encoding='utf-8')
    app_file = target / 'AppScope/app.json5'
    app = json.loads(app_file.read_text(encoding='utf-8'))
    app['app']['bundleName'] = FIXTURE_BUNDLE
    app_file.write_text(json.dumps(app), encoding='utf-8')
    return target


def build_fixture(project):
    env = os.environ.copy()
    env['DEVECO_SDK_HOME'] = str(DEVECO / 'sdk')
    env['PATH'] = str(DEVECO / 'jbr/bin') + os.pathsep + env.get('PATH', '')
    script = DEVECO / 'tools/hvigor/bin/hvigorw.js'
    result = subprocess.run(['node', str(script), 'assembleHap', '--mode', 'module',
                             '-p', 'product=default', '--no-daemon'], cwd=project,
                            env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            timeout=180, check=False)
    hap = project / 'entry/build/default/outputs/default/entry-default-unsigned.hap'
    if result.returncode or not hap.is_file():
        raise RuntimeError('E_FIXTURE_BUILD: isolated unsigned emulator build failed')
    return hap


class RelayFixture:
    def __init__(self, certfile, keyfile, credential):
        self.credential = credential
        self.errors = []
        self.requests = []
        self.events = []
        self.accepted = False
        self.handshake = False
        self.listener = socket.socket()
        self.listener.bind(('127.0.0.1', 0))
        self.listener.listen(1)
        self.port = self.listener.getsockname()[1]
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.context.load_cert_chain(certfile, keyfile)
        self.thread = threading.Thread(target=self.serve, daemon=True)

    def start(self): self.thread.start()

    def serve(self):
        try:
            raw, _ = self.listener.accept()
            self.accepted = True
            with raw, self.context.wrap_socket(raw, server_side=True) as secure:
                self.handshake = True
                file = secure.makefile('rwb')
                authenticated = False
                while True:
                    line = file.readline(24577)
                    if not line: break
                    command, _, payload = line.decode().strip().partition(' ')
                    self.events.append(command)
                    if command == 'AUTH':
                        value = json.loads(payload)
                        if value != {'version': 2, 'credentialId': self.credential['credentialId'],
                                     'token': self.credential['token']}: raise AssertionError('wrong auth')
                        authenticated = True
                        self.send(file, 'AUTH_OK', {'version': 2, 'ownerId': self.credential['ownerId'],
                            'deviceId': self.credential['deviceId'], 'role': 'courier', 'foremanReady': True})
                    elif command == 'SYNC':
                        if not authenticated: raise AssertionError('sync before auth')
                        self.send(file, 'SYNC_DONE', {'cursor': 0, 'ownerId': 'fixture-owner',
                            'deviceId': 'fixture-phone'})
                    elif command == 'CHAT':
                        if not authenticated: raise AssertionError('chat before auth')
                        value = json.loads(payload)
                        if value.get('kind') != 'create': raise AssertionError('unexpected task kind')
                        self.requests.append(value)
                        base = {'version': 1, 'ownerId': 'fixture-owner', 'deviceId': 'fixture-phone',
                            'taskId': 'fixture-task', 'requestId': value['requestId'], 'text': value['text']}
                        self.send(file, 'TASK', {**base, 'seq': 1, 'state': 'queued', 'stage': 'queued'})
                        self.send(file, 'TASK', {**base, 'seq': 2, 'state': 'running', 'stage': 'building'})
                        self.send(file, 'TASK', {**base, 'seq': 3, 'state': 'succeeded', 'stage': 'succeeded',
                            'summary': '测试任务状态已确认。', 'bundleName': FIXTURE_BUNDLE,
                            'versionCode': 999, 'versionName': '9.9.9'})
                    elif command == 'PING': file.write(b'PONG\n'); file.flush()
                    elif command in ('PONG', 'ACK'): pass
                    else: raise AssertionError('unexpected command')
        except Exception as error:
            self.errors.append(type(error).__name__)

    @staticmethod
    def send(file, command, data):
        file.write((command + ' ' + json.dumps(data) + '\n').encode())
        file.flush()

    def close(self):
        self.listener.close()


def main(args):
    device = Emulator(args.hdc, args.target_index)
    with temporary_fixture() as directory:
        ca, pin, certfile, keyfile = certificate_files(directory)
        credential = {'version': 2, 'credentialId': 'fixture-courier',
                      'token': os.urandom(24).hex(), 'ownerId': 'fixture-owner',
                      'deviceId': 'fixture-phone', 'role': 'courier'}
        bootstrap = bootstrap_files(directory, credential, args.bad_key_id)
        server = RelayFixture(certfile, keyfile, credential)
        trust = {'version': 2, 'host': '127.0.0.1', 'port': 19138, 'serverName': 'localhost',
                 'ca': ca, 'serverCertSha256': '0' * 64 if args.bad_pin else pin}
        project = isolated_project(directory, trust, bootstrap)
        hap = build_fixture(project)
        mapping = None
        installed = False
        try:
            result = device.run('install', '-r', str(hap))
            if 'success' not in result.lower(): raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            server.start()
            if 'tcp:19138 ' in device.run('fport', 'ls'):
                raise RuntimeError('E_FIXTURE_PORT_BUSY')
            device.run('rport', 'tcp:19138', f'tcp:{server.port}')
            mapping = f'tcp:19138 tcp:{server.port}'
            device.shell(f'aa start -b {FIXTURE_BUNDLE} -a EntryAbility')
            device.wait(lambda rows: any(row.get('id') == 'nav-connection' for row in rows), timeout=20)
            device.click('nav-connection')
            if args.bad_key_id:
                device.wait(device.contains('E_ENROLLMENT_KEY_ID'), timeout=10)
                if server.events: raise AssertionError('fixture sent a secret with mismatched key id')
                print('PASS: emulator rejects mismatched SPKI key id before AUTH', flush=True)
                return
            if args.bad_pin:
                device.wait(device.contains('E_TLS_PIN'), timeout=10)
                if server.events: raise AssertionError('fixture sent a secret before pin verification')
                print('PASS: emulator rejects wrong leaf pin before AUTH', flush=True)
                return
            device.wait(device.contains('设备通道已连接'), timeout=10)
            device.wait(device.contains('执行端'), timeout=10)
            device.click('nav-create')
            device.fill('prompt-input', '做一个本地计时器')
            device.click('send-button')
            device.wait(device.contains('测试任务状态已确认'), timeout=25)
            if len(server.requests) != 1: raise AssertionError('fixture expected exactly one task request')
            if server.errors: raise AssertionError('fixture TLS protocol failed')
            device.shell('aa force-stop ' + FIXTURE_BUNDLE)
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: any(row.get('id') == 'nav-connection' for row in rows), timeout=15)
            device.click('nav-connection')
            device.wait(device.contains('已完成设备初始化'), timeout=10)
            print('PASS: emulator-only RSA OAEP bootstrap, TLS auth, task submission, durable-stage UI', flush=True)
        except Exception:
            try:
                phase_rows = [row.get('text', '') for row in device.layout()
                              if row.get('id') == 'connection-phase']
                try:
                    device.shell('uitest uiInput swipe 400 700 400 230 500')
                    device.click('diagnostics-toggle')
                except Exception: pass
                codes = sorted({code for row in device.layout()
                                for code in __import__('re').findall(r'E_[A-Z0-9_]+', row.get('text', ''))})
                print('Fixture diagnostic codes:', ','.join(codes), 'server errors:',
                      ','.join(server.errors), 'accepted:', server.accepted, 'handshake:', server.handshake,
                      'requests:', len(server.requests), 'events:', server.events, flush=True)
                print('Fixture phase:', phase_rows, flush=True)
                print('Fixture status:', json.dumps([row.get('text', '') for row in device.layout()
                      if row.get('text', '')], ensure_ascii=True), flush=True)
                log = device.shell('hilog -x -T HDC_TUNNEL -z 100')
                milestones = ('TLS 握手已完成', '服务器证书已读取', 'E_TLS_', 'E_CONFIG_')
                print('Fixture milestones:', [item for item in milestones if item in log], flush=True)
            except Exception: pass
            raise
        finally:
            if mapping:
                try: device.run('fport', 'rm', *mapping.split())
                except Exception: pass
            if installed:
                try: device.run('uninstall', FIXTURE_BUNDLE)
                except Exception: pass
            server.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hdc', default=str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'))
    parser.add_argument('--target-index', type=int, default=0)
    parser.add_argument('--bad-pin', action='store_true')
    parser.add_argument('--bad-key-id', action='store_true')
    main(parser.parse_args())
