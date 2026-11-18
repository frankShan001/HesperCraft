"""Emulator-only app-private keygen, HDC enrollment, and TLS authentication.

An isolated Courier clone uses the authorized personal-lab debug identity.
The HAP contains no bootstrap key or credential. This test never receives a
private key and refuses any target whose reported model is not ``emulator``.
"""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import time

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from tls_emulator_smoke import (DEVECO, ROOT, SOURCE, RelayFixture,
                                certificate_files, isolated_project, temporary_fixture)
from ui_driver import Emulator


BUNDLE = 'com.harmonyfactory.personallab'
VERSION_CODE = 1000002
VERSION_NAME = '1.0.2'
FILES_RELATIVE = 'data/storage/el2/base/haps/entry/files/'


def authorized_profile():
    config = json.loads((ROOT / 'local/config/pipeline.json').read_text(encoding='utf-8'))
    identities = [value for value in config.get('identities', {}).values()
                  if value.get('bundleName') == BUNDLE]
    if len(identities) != 1:
        raise RuntimeError('E_FIXTURE_IDENTITY')
    profile = Path(identities[0]['buildProfilePath'])
    if not profile.is_absolute():
        profile = ROOT / profile
    if not profile.is_file():
        raise RuntimeError('E_FIXTURE_PROFILE')
    return profile


def signed_project(directory, trust):
    project = isolated_project(directory, trust, [])
    shutil.copy2(SOURCE / 'entry/src/main/ets/entryability/EntryAbility.ets',
                 project / 'entry/src/main/ets/entryability/EntryAbility.ets')
    shutil.copy2(authorized_profile(), project / 'build-profile.json5')
    app_file = project / 'AppScope/app.json5'
    app = json.loads(app_file.read_text(encoding='utf-8'))
    app['app']['bundleName'] = BUNDLE
    app['app']['versionCode'] = VERSION_CODE
    app['app']['versionName'] = VERSION_NAME
    app_file.write_text(json.dumps(app), encoding='utf-8')
    return project


def build_signed(project):
    env = os.environ.copy()
    env['DEVECO_SDK_HOME'] = str(DEVECO / 'sdk')
    env['PATH'] = str(DEVECO / 'jbr/bin') + os.pathsep + env.get('PATH', '')
    script = DEVECO / 'tools/hvigor/bin/hvigorw.js'
    result = subprocess.run(['node', str(script), 'assembleHap', '--mode', 'module',
                             '-p', 'product=default', '--no-daemon'], cwd=project,
                            env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            timeout=180, check=False)
    hap = project / 'entry/build/default/outputs/default/entry-default-signed.hap'
    if result.returncode or not hap.is_file():
        raise RuntimeError('E_FIXTURE_SIGNED_BUILD')
    return hap


def wait_for_debug_mount(device):
    for attempt in range(30):
        try:
            device.run('shell', '-b', BUNDLE, 'pwd')
            return
        except RuntimeError:
            if attempt == 29:
                raise RuntimeError('E_FIXTURE_APP_MOUNT')
            time.sleep(.5)


def receive_public_key(device, directory):
    public_file = directory / 'app-generated-public.der'
    for attempt in range(30):
        try:
            device.run('file', 'recv', '-b', BUNDLE,
                       FILES_RELATIVE + 'factory-bootstrap-public.der', str(public_file))
            break
        except RuntimeError:
            if attempt == 29:
                raise RuntimeError('E_FIXTURE_APP_KEYGEN')
            time.sleep(.5)
    public_der = public_file.read_bytes()
    public_key = serialization.load_der_public_key(public_der)
    if not isinstance(public_key, rsa.RSAPublicKey) or public_key.key_size != 3072:
        raise RuntimeError('E_FIXTURE_PUBLIC_DER')
    return public_der, public_key


def assert_bootstrap_removed(device):
    for name in ('factory-bootstrap-key.der', 'factory-bootstrap-public.der',
                 'factory-bootstrap-envelope.json'):
        listing = device.run('shell', '-b', BUNDLE, 'ls', FILES_RELATIVE + name)
        if 'No such file or directory' not in listing:
            raise RuntimeError('E_FIXTURE_BOOTSTRAP_CLEANUP')


def main(args):
    device = Emulator(args.hdc, args.target_index)
    with temporary_fixture() as directory:
        ca, pin, certfile, keyfile = certificate_files(directory)
        credential = {'version': 2, 'credentialId': 'fixture-courier',
                      'token': os.urandom(24).hex(), 'ownerId': 'fixture-owner',
                      'deviceId': 'fixture-phone', 'role': 'courier'}
        server = RelayFixture(certfile, keyfile, credential)
        delayed_port = server.port if args.delayed_listener else None
        if args.delayed_listener: server.listener.close()
        trust = {'version': 2, 'host': '127.0.0.1', 'port': 19138,
                 'serverName': 'localhost', 'ca': ca, 'serverCertSha256': pin}
        hap = build_signed(signed_project(directory, trust))
        installed = False
        mapping = None
        try:
            if 'success' not in device.run('install', '-r', str(hap)).lower():
                raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            if not args.delayed_listener: server.start()
            if 'tcp:19138 ' in device.run('fport', 'ls'):
                raise RuntimeError('E_FIXTURE_PORT_BUSY')
            device.run('rport', 'tcp:19138', f'tcp:{server.port}')
            mapping = f'tcp:19138 tcp:{server.port}'
            if 'success' not in device.shell(f'aa start -b {BUNDLE} -a EntryAbility').lower():
                raise RuntimeError('E_FIXTURE_START')
            wait_for_debug_mount(device)
            device.wait(lambda rows: any(row.get('id') == 'nav-connection' for row in rows), timeout=20)
            public_der, public_key = receive_public_key(device, directory)
            print('PASS: Courier generated RSA3072 SPKI/PKCS8 in app-private filesDir; '
                  'only public DER reached host', flush=True)
            if args.incomplete_key:
                device.run('shell', '-b', BUNDLE,
                           'rm ' + FILES_RELATIVE + 'factory-bootstrap-public.der')
                device.click('nav-connection')
                device.wait(device.contains('E_ENROLLMENT_KEY_STATE'), timeout=10)
                missing = subprocess.run([device.hdc, '-t', device.target, 'file', 'recv', '-b',
                                          BUNDLE, FILES_RELATIVE + 'factory-bootstrap-public.der',
                                          str(directory / 'unexpected-regenerated.der')],
                                         capture_output=True, timeout=30)
                if missing.returncode == 0 and b'[Fail]' not in missing.stdout:
                    raise RuntimeError('E_FIXTURE_SILENT_KEY_ROTATION')
                print('PASS: incomplete key pair rejected without silent rotation', flush=True)
                return
            plaintext = json.dumps(credential, separators=(',', ':')).encode()
            if len(plaintext) > 318:
                raise RuntimeError('E_FIXTURE_OAEP_SIZE')
            ciphertext = public_key.encrypt(plaintext, padding.OAEP(
                mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
            envelope = {'version': 1, 'keyId': hashlib.sha256(public_der).hexdigest(),
                        'ciphertext': base64.b64encode(ciphertext).decode()}
            envelope_file = directory / 'factory-bootstrap-envelope.json'
            envelope_file.write_text(json.dumps(envelope), encoding='utf-8')
            device.run('file', 'send', '-b', BUNDLE, str(envelope_file),
                       FILES_RELATIVE + 'factory-bootstrap-envelope.json')
            envelope_check = directory / 'envelope-check.json'
            device.run('file', 'recv', '-b', BUNDLE,
                       FILES_RELATIVE + 'factory-bootstrap-envelope.json', str(envelope_check))
            if envelope_check.read_bytes() != envelope_file.read_bytes():
                raise RuntimeError('E_FIXTURE_ENVELOPE_WRITE')
            device.click('nav-connection')
            device.wait(device.contains('已完成设备初始化'), timeout=20)
            if args.delayed_listener:
                device.wait(device.contains('E_TLS_CONNECT'), timeout=20)
                server.listener = socket.socket()
                server.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                server.listener.bind(('127.0.0.1', delayed_port))
                server.listener.listen(1)
                server.start()
            device.wait(device.contains('设备通道已连接'), timeout=20)
            if 'AUTH' not in server.events or server.errors:
                raise RuntimeError('E_FIXTURE_AUTH')
            assert_bootstrap_removed(device)
            print('PASS: envelope auto-imported without restart, TLS AUTH succeeded, '
                  'bootstrap files removed', flush=True)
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
    parser.add_argument('--incomplete-key', action='store_true')
    parser.add_argument('--delayed-listener', action='store_true')
    main(parser.parse_args())
