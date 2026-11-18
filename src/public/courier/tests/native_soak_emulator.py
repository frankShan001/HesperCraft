"""Four-hour emulator-only Courier lifecycle and TLS recovery soak.

Metrics contain no device target, token, key, or request text. The app-generated
RSA key is used only to enroll a temporary fixture credential over pinned TLS.
"""

import argparse
import base64
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import time

from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding

from native_bootstrap_emulator import (BUNDLE, FILES_RELATIVE, ROOT,
                                       build_signed, receive_public_key,
                                       signed_project, wait_for_debug_mount)
from recovery_emulator_smoke import RecoveryRelay
from tls_emulator_smoke import DEVECO, certificate_files, temporary_fixture
from ui_driver import Emulator


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')


def save_metrics(path, metrics):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.next')
    temporary.write_text(json.dumps(metrics, ensure_ascii=True, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)


def process_alive(device):
    try:
        value = device.shell('pidof ' + BUNDLE).strip()
        return bool(re.fullmatch(r'[0-9 ]+', value))
    except (RuntimeError, ValueError):
        return False


def ui_metrics(device, known_reasons):
    rows = device.layout()
    initial_status = next((row.get('text', '') for row in rows
                           if row.get('id') == 'background-status'), '')
    if not any(row.get('id') == 'background-diagnostic-size' for row in rows):
        device.shell('uitest uiInput swipe 400 700 400 230 500')
        rows = device.layout()
    if not any(row.get('id') == 'background-diagnostic-size' for row in rows) and \
            any(row.get('id') == 'diagnostics-toggle' for row in rows):
        device.click('diagnostics-toggle')
        rows = device.layout()
    values = {row.get('id'): row.get('text', '') for row in rows if row.get('id')}
    status = values.get('background-status', '') or initial_status
    if '暂停' in status: state = 'suspended'
    elif '取消' in status: state = 'canceled'
    elif '未登记' in status: state = 'absent'
    elif '申请失败' in status: state = 'request_failed'
    elif '已登记' in status: state = 'registered'
    elif '无法读取' in status: state = 'query_failed'
    else: state = 'unknown'
    size_text = values.get('background-diagnostic-size', '')
    match = re.search(r'(\d+)', size_text)
    size = int(match.group(1)) if match else None
    for row in rows:
        text = row.get('text', '')
        found = re.search(r'(taskSuspended|taskCanceled) \((\d+)\)', text)
        if found:
            known_reasons.add(found.group(1) + ':' + found.group(2))
    return state, size


def diagnostic_file_size(device):
    for suffix in ('', '.xml', '.pref'):
        path = 'data/storage/el2/base/preferences/courierRuntimeDiagnostics' + suffix
        try:
            result = device.run('shell', '-b', BUNDLE, 'du', '-b', path)
            match = re.match(r'\s*(\d+)\s', result)
            if match: return int(match.group(1))
        except RuntimeError:
            pass
    return None


def main(args):
    if not 1024 <= args.device_port <= 65535: raise RuntimeError('E_SOAK_DEVICE_PORT')
    device = Emulator(args.hdc, args.target_index)
    output = Path(args.output).resolve()
    if not output.is_relative_to((ROOT / 'local/soak').resolve()):
        raise RuntimeError('E_SOAK_OUTPUT_SCOPE')
    started = time.monotonic()
    metrics = {'status': 'starting', 'startedUtc': utc_now(), 'durationTargetSeconds': args.soak_seconds,
               'elapsedSeconds': 0, 'cycles': 0, 'authCount': 0, 'serverPingCount': 0,
               'backgroundNoPingCycles': 0, 'backgroundProcessMissingCycles': 0,
               'naturalReconnectCycles': 0, 'foregroundRecoveryFailures': 0,
               'maxForegroundRecoverySeconds': 0, 'intentionalDrops': 0,
               'diagnosticRecordBytes': None, 'backgroundTaskState': 'unknown',
               'diagnosticFileBytes': None,
               'backgroundTaskReasons': [], 'unexpectedRelayErrors': 0,
               'fixtureCertCoverageSeconds': None, 'fixtureCertCoversSoak': False,
               'lastCycleUtc': None, 'lastErrorCode': None}
    inputs = sorted(file for file in (ROOT / 'src/public/courier/entry/src/main/ets').rglob('*')
                    if file.is_file() and file.suffix in ('.ets', '.ts'))
    source = hashlib.sha256()
    for file in inputs:
        source.update(file.relative_to(ROOT / 'src/public/courier').as_posix().encode())
        source.update(file.read_bytes())
    metrics['courierInputSourceSha256'] = source.hexdigest()
    save_metrics(output, metrics)
    known_reasons = set()
    with temporary_fixture() as directory:
        ca, pin, certfile, keyfile = certificate_files(directory)
        leaf = x509.load_pem_x509_certificate(certfile.read_bytes())
        coverage = int((leaf.not_valid_after_utc - datetime.datetime.now(
            datetime.timezone.utc)).total_seconds())
        metrics['fixtureCertCoverageSeconds'] = coverage
        metrics['fixtureCertNotAfterUtc'] = leaf.not_valid_after_utc.isoformat()
        metrics['fixtureCertCoversSoak'] = coverage >= args.soak_seconds + 1800
        save_metrics(output, metrics)
        if not metrics['fixtureCertCoversSoak']:
            raise RuntimeError('E_SOAK_CERT_EXPIRY')
        credential = {'version': 2, 'credentialId': 'soak-fixture',
                      'token': os.urandom(24).hex(), 'ownerId': 'fixture-owner',
                      'deviceId': 'fixture-phone', 'role': 'courier'}
        server = RecoveryRelay(certfile, keyfile, credential)
        trust = {'version': 2, 'host': '127.0.0.1', 'port': args.device_port,
                 'serverName': 'localhost', 'ca': ca, 'serverCertSha256': pin}
        hap = build_signed(signed_project(directory, trust))
        metrics['fixtureHapSha256'] = hashlib.sha256(hap.read_bytes()).hexdigest()
        installed = False
        mapping = None
        try:
            if 'success' not in device.run('install', '-r', str(hap)).lower():
                raise RuntimeError('E_SOAK_INSTALL')
            installed = True
            server.start()
            if f'tcp:{args.device_port} ' in device.run('fport', 'ls'):
                raise RuntimeError('E_SOAK_PORT_BUSY')
            device.run('rport', f'tcp:{args.device_port}', f'tcp:{server.port}')
            mapping = f'tcp:{args.device_port} tcp:{server.port}'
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
            device.wait(device.contains('设备通道已连接'), timeout=30)
            device.shell('uitest uiInput swipe 400 700 400 230 500')
            device.wait(lambda rows: any(row.get('id') == 'diagnostics-toggle' for row in rows), timeout=8)
            device.click('diagnostics-toggle')
            metrics['status'] = 'running'
            save_metrics(output, metrics)
            while time.monotonic() - started < args.soak_seconds:
                before_ping = server.events.count('PING')
                before_auth = server.auth_count
                try:
                    device.shell('uitest uiInput keyEvent Home')
                    remaining = args.soak_seconds - (time.monotonic() - started)
                    time.sleep(max(0, min(args.background_seconds, remaining)))
                    background_ping = server.events.count('PING') - before_ping
                    if background_ping == 0: metrics['backgroundNoPingCycles'] += 1
                    if not process_alive(device): metrics['backgroundProcessMissingCycles'] += 1
                    if metrics['intentionalDrops'] == 0:
                        server.drop()
                        metrics['intentionalDrops'] = 1
                    foreground_at = time.monotonic()
                    device.shell(f'aa start -b {BUNDLE} -a EntryAbility')
                    device.wait(device.contains('工厂已就绪'), timeout=35)
                    # Allow the foreground probe to fail a stale socket before counting recovery.
                    time.sleep(9)
                    device.wait(device.contains('工厂已就绪'), timeout=10)
                    recovery = time.monotonic() - foreground_at
                    metrics['maxForegroundRecoverySeconds'] = max(
                        metrics['maxForegroundRecoverySeconds'], round(recovery, 2))
                    if server.auth_count > before_auth and metrics['intentionalDrops'] > 0 and metrics['cycles'] > 0:
                        metrics['naturalReconnectCycles'] += 1
                    state, size = ui_metrics(device, known_reasons)
                    metrics['backgroundTaskState'] = state
                    metrics['diagnosticRecordBytes'] = size
                    metrics['diagnosticFileBytes'] = diagnostic_file_size(device)
                    metrics['lastErrorCode'] = None
                except (RuntimeError, AssertionError, OSError) as error:
                    metrics['foregroundRecoveryFailures'] += 1
                    metrics['lastErrorCode'] = type(error).__name__
                    time.sleep(10)
                metrics['cycles'] += 1
                metrics['authCount'] = server.auth_count
                metrics['serverPingCount'] = server.events.count('PING')
                metrics['unexpectedRelayErrors'] = len(server.errors)
                metrics['backgroundTaskReasons'] = sorted(known_reasons)
                metrics['elapsedSeconds'] = int(time.monotonic() - started)
                metrics['lastCycleUtc'] = utc_now()
                save_metrics(output, metrics)
                print('cycle=' + str(metrics['cycles']) + ' elapsed=' + str(metrics['elapsedSeconds']) +
                      ' auth=' + str(metrics['authCount']) + ' recoverFailures=' +
                      str(metrics['foregroundRecoveryFailures']), flush=True)
            metrics['status'] = 'completed'
        finally:
            metrics['elapsedSeconds'] = int(time.monotonic() - started)
            save_metrics(output, metrics)
            if mapping:
                try: device.run('fport', 'rm', *mapping.split())
                except Exception: pass
            if installed:
                try: device.run('uninstall', BUNDLE)
                except Exception: metrics['lastErrorCode'] = 'E_SOAK_CLEANUP'
            server.close()
            save_metrics(output, metrics)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hdc', default=str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'))
    parser.add_argument('--target-index', type=int, default=0)
    parser.add_argument('--device-port', type=int, default=19138)
    parser.add_argument('--output', default=str(ROOT / 'local/soak/native-4h/metrics.json'))
    parser.add_argument('--soak-seconds', type=int, default=14400)
    parser.add_argument('--background-seconds', type=int, default=120)
    main(parser.parse_args())
