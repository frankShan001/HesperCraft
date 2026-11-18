"""Initialize one Courier using an explicitly selected, authorized local HDC target.

The local HDC channel transfers only the public key and encrypted envelope. SSH
is opened only after the device probe and RSA key validation, and is used solely
to update the Relay's hash-only credential registry. Importing performs no I/O.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import secrets
import shlex
import stat
import subprocess
import sys
import tempfile

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from . import ssh

HDC = '/opt/command-line-tools/sdk/default/openharmony/toolchains/hdc'
HDC_TARGET = '127.0.0.1:7101'
BUNDLE = 'com.harmonyfactory.courier.firstconnect'
PHONE_PUBLIC = 'data/storage/el2/base/haps/entry/files/factory-bootstrap-public.der'
PHONE_ENVELOPE = 'data/storage/el2/base/haps/entry/files/factory-bootstrap-envelope.json'
STATE = '/opt/harmony-factory/relay/private/relay-state.json'
LOCK = STATE + '.lock'
MAX_STATE = 1024 * 1024
MAX_PUBLIC = 2048
REGISTRY_HELPER = '/opt/harmony-factory/relay/scripts/registry_mutate.py'
ID = re.compile(r'^[A-Za-z0-9_-]{1,128}$')
TARGET = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')
BAD_HDC = re.compile(r'(?i)\[fail\]|\bfailed\b|\bfailure\b|permission\s+denied|device not found')
MARKER = '__ENROLL_HDC_EXIT__'
LOCAL_PROBE = 'FACTORY_ENROLL_DEVICE_PROBE_58c13a'
ENROLLMENT_ACTIONS = {
    'E_ENROLL_BUNDLE': '请使用 Courier 应用包并确认已安装目标版本。',
    'E_ENROLL_CREDENTIAL_SIZE': '请核对 Relay 的单设备身份配置后重试。',
    'E_ENROLL_DELIVERY': '请先在 Courier 核对凭据导入状态；确认未导入后再重试，避免重复初始化。',
    'E_ENROLL_FILE': '请检查 Relay 私有 Registry 文件完整性和权限。',
    'E_ENROLL_HDC': '请确认独立 HDC target 已授权且在线，并检查 USB 或局域网直连后重试。',
    'E_ENROLL_HDC_CONFIG': '请提供本机 HDC 可执行文件后重试。',
    'E_ENROLL_LOCKED': '请检查是否有其他 Registry 更新正在运行，结束后再重试。',
    'E_ENROLL_OPERATION': '请检查本机 HDC 与 Relay Registry 状态后重试。',
    'E_ENROLL_PUBLIC_KEY': '请打开已更新的 Courier 完成本地密钥初始化，再检查独立 HDC target；不要重复初始化已有凭据。',
    'E_ENROLL_SSH': '请检查已固定的 SSH 主机密钥及 Relay Registry 连接配置。',
    'E_ENROLL_STATE': '请检查 Relay 单设备 Registry 的版本、身份和文件完整性。',
    'E_ENROLL_STATE_CHANGED': 'Relay 单设备身份在操作期间发生变化；请核对当前身份后重新开始。',
    'E_ENROLL_STATE_WRITE': '请检查 Relay 私有目录的写入权限和磁盘空间。',
    'E_ENROLL_TARGET': '请指定一个已授权 USB 序列号或直连局域网 HDC target。',
    'E_ENVELOPE': '请确认 Courier 仍可通过独立 HDC target 接收初始化密文。',
    'E_PROBE_58': '请确认本机 HDC shell marker 已完整往返。',
    'E_PUBLIC': '请打开新版 Courier 完成本地公钥初始化，并检查独立 HDC target。',
}


class EnrollmentError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code

    def __str__(self):
        action = ENROLLMENT_ACTIONS.get(self.code, '请检查初始化输入和设备连接后重试。')
        return f'{self.code}: {action}'


def _failure(code):
    raise EnrollmentError(code)


def _read_regular(sftp, path, limit):
    try:
        info = sftp.lstat(path)
        if not stat.S_ISREG(info.st_mode) or info.st_size < 1 or info.st_size > limit:
            _failure('E_ENROLL_FILE')
        with sftp.open(path, 'rb') as file:
            data = file.read(limit + 1)
        if len(data) != info.st_size or len(data) > limit:
            _failure('E_ENROLL_FILE')
        return data
    except EnrollmentError:
        raise
    except Exception:
        _failure('E_ENROLL_FILE')


def _read_state(sftp):
    try:
        value = json.loads(_read_regular(sftp, STATE, MAX_STATE))
        proxy = value.get('proxy')
        if (value.get('version') != 2 or not isinstance(proxy, dict)
                or not ID.fullmatch(proxy.get('ownerId', ''))
                or not ID.fullmatch(proxy.get('deviceId', ''))
                or not isinstance(value.get('credentials'), list)
                or not isinstance(value.get('invitations'), list)
                or any(not isinstance(item, dict) for item in value['credentials'])
                or any(not isinstance(item, dict) for item in value['invitations'])):
            _failure('E_ENROLL_STATE')
        return value
    except EnrollmentError:
        raise
    except Exception:
        _failure('E_ENROLL_STATE')


def _public_key(data):
    try:
        key = serialization.load_der_public_key(data)
        if not isinstance(key, rsa.RSAPublicKey) or key.key_size != 3072:
            _failure('E_ENROLL_PUBLIC_KEY')
        canonical = key.public_bytes(serialization.Encoding.DER,
                                     serialization.PublicFormat.SubjectPublicKeyInfo)
        if canonical != data:
            _failure('E_ENROLL_PUBLIC_KEY')
        return key
    except EnrollmentError:
        raise
    except Exception:
        _failure('E_ENROLL_PUBLIC_KEY')


def _validate_local_inputs(hdc_executable, target, bundle):
    if not isinstance(hdc_executable, str) or not hdc_executable or '\x00' in hdc_executable:
        _failure('E_ENROLL_HDC_CONFIG')
    if not isinstance(target, str) or not TARGET.fullmatch(target):
        _failure('E_ENROLL_TARGET')
    if not isinstance(bundle, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.]{2,255}', bundle):
        _failure('E_ENROLL_BUNDLE')


def _local_hdc(hdc_executable, target, arguments, runner=None):
    argv = [hdc_executable, '-t', target, *arguments]
    try:
        if runner is None:
            result = subprocess.run(argv, capture_output=True, text=True,
                                    encoding='utf-8', errors='replace',
                                    timeout=45, shell=False, check=False)
        else:
            result = runner(argv)
        stdout = result.stdout or ''
        stderr = getattr(result, 'stderr', '') or ''
        if result.returncode != 0 or BAD_HDC.search(stdout + '\n' + stderr):
            _failure('E_ENROLL_HDC')
        return stdout
    except EnrollmentError:
        raise
    except Exception:
        _failure('E_ENROLL_HDC')


def _local_public_key(hdc_executable, target, bundle, destination, runner=None):
    _validate_local_inputs(hdc_executable, target, bundle)
    output = _local_hdc(hdc_executable, target, ['shell', 'echo', LOCAL_PROBE], runner)
    if output.strip() != LOCAL_PROBE:
        _failure('E_ENROLL_HDC')
    _local_hdc(hdc_executable, target,
               ['file', 'recv', '-b', bundle, PHONE_PUBLIC, str(destination)], runner)
    try:
        details = destination.lstat()
        if not stat.S_ISREG(details.st_mode) or details.st_size < 1 or details.st_size > MAX_PUBLIC:
            _failure('E_ENROLL_PUBLIC_KEY')
        data = destination.read_bytes()
        if len(data) != details.st_size:
            _failure('E_ENROLL_PUBLIC_KEY')
    except EnrollmentError:
        raise
    except Exception:
        _failure('E_ENROLL_PUBLIC_KEY')
    return data, _public_key(data)


def _hdc(client, arguments):
    command = 'timeout 45 ' + shlex.join([HDC, '-t', HDC_TARGET, *arguments])
    command += "; rc=$?; printf '\\n" + MARKER + ":%s\\n' \"$rc\""
    try:
        out, err = ssh.run(client, command, timeout=55)
        matches = list(re.finditer(r'(?m)^' + re.escape(MARKER) + r':(\d+)$', out))
        if not matches or out[matches[-1].end():].strip():
            _failure('E_ENROLL_HDC')
        match = matches[-1]
        if int(match.group(1)) != 0 or BAD_HDC.search(out[:match.start()] + err):
            _failure('E_ENROLL_HDC')
    except EnrollmentError:
        raise
    except Exception:
        _failure('E_ENROLL_HDC')


def _write_exclusive(sftp, path, data):
    with sftp.open(path, 'wx') as file:
        sftp.chmod(path, 0o600)
        file.write(data)
        file.flush()


def _registry_mutation(client, request):
    """Run only the fixed helper as the Relay identity; send hashes through SSH stdin."""
    try:
        stdin, stdout, stderr = client.exec_command(
            '/usr/sbin/runuser -u harmony-relay -- /usr/bin/python3 ' + REGISTRY_HELPER, timeout=30)
        stdin.write(json.dumps(request, separators=(',', ':'), ensure_ascii=True))
        stdin.flush()
        stdin.channel.shutdown_write()
        output = stdout.read(256).decode('ascii', 'replace').strip()
        error = stderr.read(256).decode('ascii', 'replace').strip()
        status = stdout.channel.recv_exit_status()
        if status != 0 or output != 'REGISTRY_UPDATED':
            codes = {'E_REGISTRY_LOCKED': 'E_ENROLL_LOCKED', 'E_REGISTRY_STATE_CHANGED': 'E_ENROLL_STATE_CHANGED',
                     'E_REGISTRY_STATE': 'E_ENROLL_STATE'}
            _failure(codes.get(error, 'E_ENROLL_STATE_WRITE'))
    except EnrollmentError:
        raise
    except Exception:
        _failure('E_ENROLL_STATE_WRITE')


def _save_credential(client, expected_proxy, credential_id, token):
    _registry_mutation(client, {'op': 'enroll', 'ownerId': expected_proxy['ownerId'],
        'deviceId': expected_proxy['deviceId'], 'credentialId': credential_id,
        'hash': hashlib.sha256(token.encode('ascii')).hexdigest()})


def enroll(hdc_executable, target, *, bundle=BUNDLE, connector=ssh.connect, runner=None):
    """Issue and deliver one encrypted credential over explicit local HDC.

    The optional ``bundle`` and ``runner`` parameters are library test seams;
    the public CLI fixes the bundle to the production Courier.
    """
    _validate_local_inputs(hdc_executable, target, bundle)
    client = None
    sftp = None
    try:
        with tempfile.TemporaryDirectory(prefix='harmony-enrollment-') as temp_dir:
            os_temp_dir = Path(temp_dir)
            try:
                os_temp_dir.chmod(0o700)
            except OSError:
                pass
            public_file = os_temp_dir / 'factory-bootstrap-public.der'
            envelope_file = os_temp_dir / 'factory-bootstrap-envelope.json'
            public, key = _local_public_key(hdc_executable, target, bundle, public_file, runner)

            # Do not open the SSH management connection until the HDC target and
            # the device's one-time public key have been independently verified.
            try:
                client = connector()
                sftp = client.open_sftp()
            except Exception:
                _failure('E_ENROLL_SSH')
            state = _read_state(sftp)
            proxy = dict(state['proxy'])
            credential_id = secrets.token_hex(16)
            token = secrets.token_urlsafe(32)
            credential = {'version': 2, 'credentialId': credential_id, 'token': token,
                          'ownerId': proxy['ownerId'], 'deviceId': proxy['deviceId'], 'role': 'courier'}
            plaintext = json.dumps(credential, separators=(',', ':'), ensure_ascii=True).encode('ascii')
            if len(plaintext) > 318:
                _failure('E_ENROLL_CREDENTIAL_SIZE')
            encrypted = key.encrypt(plaintext, padding.OAEP(
                mgf=padding.MGF1(algorithm=hashes.SHA256()),
                algorithm=hashes.SHA256(), label=None))
            envelope = {'version': 1, 'keyId': hashlib.sha256(public).hexdigest(),
                        'ciphertext': base64.b64encode(encrypted).decode('ascii')}
            envelope_file.write_text(json.dumps(envelope, separators=(',', ':')), encoding='ascii')
            try:
                envelope_file.chmod(0o600)
            except OSError:
                pass

            # Re-read under the common Registry lock and commit only the hash.
            _save_credential(client, proxy, credential_id, token)
            try:
                _local_hdc(hdc_executable, target,
                           ['file', 'send', '-b', bundle, str(envelope_file), PHONE_ENVELOPE], runner)
            except EnrollmentError:
                _failure('E_ENROLL_DELIVERY')
            return {'status': 'envelope_delivered'}
    except EnrollmentError:
        raise
    except Exception:
        _failure('E_ENROLL_OPERATION')
    finally:
        if sftp is not None:
            try:
                sftp.close()
            except Exception:
                pass
        if client is not None:
            try:
                client.close()
            except Exception:
                pass


def main():
    parser = argparse.ArgumentParser(description='Initialize Courier through an explicitly selected local HDC target')
    parser.add_argument('--hdc', required=True, help='本机 HDC 可执行文件')
    parser.add_argument('--target', required=True, help='已授权 USB 序列号或直连局域网 HDC target')
    parser.add_argument('--bundle', default=BUNDLE, help='目标 Courier 包名')
    args = parser.parse_args()
    try:
        result = enroll(args.hdc, args.target, bundle=args.bundle)
        print(json.dumps(result, separators=(',', ':')))
        return 0
    except EnrollmentError as error:
        print(str(error), file=sys.stderr)
        return 1
    except Exception:
        print(str(EnrollmentError('E_ENROLL_OPERATION')), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
