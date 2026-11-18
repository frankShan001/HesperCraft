"""Install one already verified signed HAP on one explicitly selected HDC target.

No device command runs on import. Call ``install_signed_hap`` or this module's CLI
explicitly; all HDC process arguments are fixed by this module, never by AI text.
"""

import argparse
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid


CHUNK_BYTES = 24 * 1024
TARGET_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")
LOOPBACK_TARGET_RE = re.compile(r"^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$")
BUNDLE_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.]{2,255}$")
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
PHONE_HAP_RE = re.compile(r"^\./data/storage/el2/base/haps/entry/files/install-packages/[0-9a-f]{64}\.hap$")
COURIER_BUNDLE = 'com.harmonyfactory.courier.firstconnect'


class InstallError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _fail(code, message):
    raise InstallError(code, message)


def _default_run(arguments):
    return subprocess.run(arguments, capture_output=True, text=True,
                          encoding='utf-8', errors='replace', timeout=45,
                          shell=False, check=False)


def _run(hdc, target, arguments, runner):
    try:
        result = runner([hdc, '-t', target, *arguments])
    except Exception:
        _fail('E_DEVICE_COMMAND', '设备命令未完成，请检查目标设备和 HDC 连接。')
    output = result.stdout or ''
    diagnostics = output + '\n' + (getattr(result, 'stderr', '') or '')
    if result.returncode != 0 or re.search(r'(?i)\[fail\]|permission\s+denied', diagnostics):
        _fail('E_DEVICE_COMMAND', '设备命令失败，请检查目标设备和 HDC 连接。')
    return output


def _run_global(hdc, arguments, runner, *, allow_missing_connection=False):
    try:
        result = runner([hdc, *arguments])
    except Exception:
        _fail('E_DEVICE_OFFLINE', '设备代理连接未完成，请恢复代理后重试。')
    output = result.stdout or ''
    diagnostics = output + '\n' + (getattr(result, 'stderr', '') or '')
    missing = re.search(r'(?i)(?:no\s+(?:existing\s+)?(?:connection|connect[\s_-]*key|device|target)|'
                        r'(?:connection|connect[\s_-]*key|device|target)\s+(?:was\s+)?not\s+(?:found|connected|exist(?:s|ent)?))',
                        diagnostics)
    if allow_missing_connection and missing and re.search(r'(?i)\[fail\]', diagnostics):
        return output
    if result.returncode != 0 or re.search(r'(?i)\[fail\]|permission\s+denied', diagnostics):
        _fail('E_DEVICE_OFFLINE', '设备代理连接未完成，请恢复代理后重试。')
    return output


def _validate_connect_target(connect_target):
    if not isinstance(connect_target, str):
        _fail('E_DEVICE_TARGET', '连接目标必须是显式的 loopback TCP 地址。')
    match = LOOPBACK_TARGET_RE.fullmatch(connect_target)
    if not match:
        _fail('E_DEVICE_TARGET', '连接目标必须是显式的 loopback TCP 地址。')
    try:
        address = ipaddress.ip_address(match.group(1))
        port = int(match.group(2))
    except ValueError:
        _fail('E_DEVICE_TARGET', '连接目标必须是显式的 loopback TCP 地址。')
    if address.version != 4 or not address.is_loopback or not 1 <= port <= 65535:
        _fail('E_DEVICE_TARGET', '连接目标必须是显式的 loopback TCP 地址。')


def _connect_target(hdc, connect_target, runner):
    """Reconnect only the explicitly selected loopback TCP target, at most once."""
    _validate_connect_target(connect_target)
    marker = 'FACTORY_HDC_PROBE_7c1e9a'
    for attempt in range(2):
        try:
            _run_global(hdc, ['tconn', connect_target], runner)
            output = _run(hdc, connect_target, ['shell', 'echo', marker], runner)
            if output.strip() == marker:
                return
        except InstallError:
            pass
        if attempt == 0:
            try:
                _run_global(hdc, ['tconn', connect_target, '-remove'], runner,
                            allow_missing_connection=True)
            except InstallError:
                # Retry tconn once, but never remove any target besides the explicit loopback one.
                pass
    _fail('E_DEVICE_OFFLINE', '设备代理未通过连接和 shell 往返校验；请恢复代理后重试。')


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _remote_digest(hdc, target, remote_file, runner):
    # Retry an absent/malformed diagnostic once, never a valid mismatching digest.
    for _ in range(2):
        output = _run(hdc, target, ['shell', 'sha256sum', remote_file], runner)
        match = re.search(r'(?m)^([0-9a-fA-F]{64})\s+', output)
        if match:
            return match.group(1).lower()
    _fail('E_DEVICE_HASH', '设备未返回有效的 SHA256，请检查设备工具链。')


def _remote_size(hdc, target, remote_file, runner):
    for _ in range(2):
        output = _run(hdc, target, ['shell', 'stat', '-c', '%s', remote_file], runner)
        if re.fullmatch(r'\s*[0-9]+\s*', output):
            return int(output.strip())
    _fail('E_DEVICE_HASH', '设备未返回有效的 HAP 字节数。')


def _installed_identity(output, expected_bundle):
    # bm dump prefixes its JSON object with a bundle heading. Nested module
    # records may contain placeholder versionCode=0 and versionName="";
    # only the matching application's applicationInfo describes the install.
    start = output.find('{')
    if start < 0:
        _fail('E_INSTALL_VERIFY', '无法从设备查询到完整的应用包和版本信息。')
    try:
        document = json.loads(output[start:])
    except (TypeError, ValueError):
        _fail('E_INSTALL_VERIFY', '设备返回的应用信息无效。')
    if not isinstance(document, dict):
        _fail('E_INSTALL_VERIFY', '设备返回的应用信息无效。')
    app = document.get('applicationInfo')
    if not isinstance(app, dict) or app.get('bundleName') != expected_bundle:
        _fail('E_INSTALL_VERIFY', '设备上的应用包与构建目标不一致。')
    code = app.get('versionCode')
    name = app.get('versionName')
    if type(code) is not int or code < 1 or not isinstance(name, str) or \
            not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', name):
        _fail('E_INSTALL_VERIFY', '无法从设备查询到完整的应用包和版本信息。')
    return expected_bundle, code, name


def install_signed_hap(hap_path, *, hdc_executable, target, bundle_name,
                       version_code, version_name, expected_sha256=None,
                       runner=None, on_stage=None, connect_target=None,
                       phone_hap_path=None, phone_size_bytes=None):
    """Transfer 24 KiB chunks, verify each and the reassembled HAP, then install.

    ``runner(argv)`` is injectable. Its result needs ``returncode`` and ``stdout``.
    The callback receives ``(stage, evidence)`` for installing and verifying.
    """
    if not isinstance(hdc_executable, str) or not hdc_executable:
        _fail('E_DEVICE_CONFIG', '未配置 HDC 可执行文件。')
    if not isinstance(target, str) or not TARGET_RE.fullmatch(target):
        _fail('E_DEVICE_TARGET', '必须明确指定一个有效的 HDC 目标。')
    if not isinstance(bundle_name, str) or not BUNDLE_RE.fullmatch(bundle_name) or \
            not isinstance(version_code, int) or version_code < 1 or \
            not isinstance(version_name, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', version_name):
        _fail('E_INSTALL_IDENTITY', '应用身份或版本无效。')
    if expected_sha256 is not None and (not isinstance(expected_sha256, str) or
                                        not SHA_RE.fullmatch(expected_sha256)):
        _fail('E_DEVICE_HASH', '期望的应用散列无效。')
    phone_local = phone_hap_path is not None
    if phone_local:
        if (not isinstance(phone_hap_path, str) or not PHONE_HAP_RE.fullmatch(phone_hap_path)
                or type(phone_size_bytes) is not int or phone_size_bytes < 1
                or expected_sha256 is None or hap_path is not None):
            _fail('E_INSTALL_ARTIFACT', '手机本地 HAP 路径或字节数无效。')
    elif phone_size_bytes is not None:
        _fail('E_INSTALL_ARTIFACT', '手机本地 HAP 参数不完整。')
    if phone_local:
        runner = runner or _default_run
        on_stage = on_stage or (lambda _stage, _evidence: None)
        if connect_target is not None:
            _connect_target(hdc_executable, connect_target, runner)
        remote_dir = '/data/local/tmp/personal-factory-' + uuid.uuid4().hex
        remote_hap = remote_dir + '/app-signed.hap'
        created = False
        try:
            _run(hdc_executable, target, ['shell', 'mkdir', remote_dir], runner)
            created = True
            _run(hdc_executable, target, ['shell', '-b', COURIER_BUNDLE, 'cp', phone_hap_path, remote_hap], runner)
            remote_sha = _remote_digest(hdc_executable, target, remote_hap, runner)
            remote_size = _remote_size(hdc_executable, target, remote_hap, runner)
            if remote_sha != expected_sha256 or remote_size != phone_size_bytes:
                _fail('E_DEVICE_HASH', '手机本地 HAP 的 SHA256 或字节数不一致，安装已停止。')
            on_stage('installing', {'receivedSha256': remote_sha})
            install_output = _run(hdc_executable, target, ['shell', 'bm', 'install', '-r', '-p', remote_dir], runner)
            if re.search(r'(?i)\b(?:error|fail(?:ed|ure)?|code\s*[:=]\s*[1-9]\d*)\b', install_output):
                _fail('E_INSTALL_FAILED', '设备未确认安装成功，请检查设备安装状态。')
            on_stage('verifying', {'bundleName': bundle_name})
            dump = _run(hdc_executable, target, ['shell', 'bm', 'dump', '-n', bundle_name], runner)
            installed_bundle, installed_code, installed_name = _installed_identity(dump, bundle_name)
            if (installed_bundle, installed_code, installed_name) != (bundle_name, version_code, version_name):
                _fail('E_INSTALL_VERIFY', '设备上的应用包或版本与构建目标不一致。')
            return {'receivedSha256': remote_sha, 'installedBundleName': installed_bundle,
                    'installedVersionCode': installed_code, 'installedVersionName': installed_name}
        finally:
            if created:
                try:
                    _run(hdc_executable, target, ['shell', 'rm', '-r', remote_dir], runner)
                except InstallError:
                    pass
    hap = Path(hap_path)
    try:
        stat = hap.lstat()
    except OSError:
        _fail('E_INSTALL_ARTIFACT', '找不到待安装 HAP。')
    if not hap.is_file() or hap.is_symlink() or not hap.name.endswith('-signed.hap') or \
            stat.st_size < 1:
        _fail('E_INSTALL_ARTIFACT', '待安装文件不是有效的签名 HAP 产物。')
    runner = runner or _default_run
    on_stage = on_stage or (lambda _stage, _evidence: None)
    if connect_target is not None:
        _validate_connect_target(connect_target)
    remote_dir = '/data/local/tmp/personal-factory-' + uuid.uuid4().hex
    remote_parts_dir = remote_dir + '/chunks'
    remote_hap = remote_dir + '/app-signed.hap'
    remote_created = False
    try:
        with hap.open('rb') as source, tempfile.TemporaryDirectory(prefix='factory-hap-') as local_dir:
            full_hash = hashlib.sha256()
            if connect_target is not None:
                _connect_target(hdc_executable, connect_target, runner)
            _run(hdc_executable, target, ['shell', 'mkdir', remote_dir], runner)
            remote_created = True
            _run(hdc_executable, target, ['shell', 'mkdir', remote_parts_dir], runner)
            count = 0
            while True:
                chunk = source.read(CHUNK_BYTES)
                if not chunk:
                    break
                full_hash.update(chunk)
                part = 'part-%06d' % count
                local_part = Path(local_dir) / part
                local_part.write_bytes(chunk)
                remote_part = remote_parts_dir + '/' + part
                _run(hdc_executable, target, ['file', 'send', str(local_part), remote_part], runner)
                if _remote_digest(hdc_executable, target, remote_part, runner) != _digest(chunk):
                    _fail('E_DEVICE_HASH', '设备接收分块的 SHA256 不一致，安装已停止。')
                local_part.unlink()
                count += 1
            local_sha = full_hash.hexdigest()
            if expected_sha256 is not None and local_sha != expected_sha256:
                _fail('E_DEVICE_HASH', '本机 HAP 的 SHA256 与构建产物不一致。')
            # Only the random, module-generated directory enters this shell expression.
            # Lexicographic part names preserve the original byte order.
            _run(hdc_executable, target,
                 ['shell', 'cat ' + remote_parts_dir + '/part-* > ' + remote_hap], runner)
            remote_sha = _remote_digest(hdc_executable, target, remote_hap, runner)
            if remote_sha != local_sha:
                _fail('E_DEVICE_HASH', '设备重组 HAP 的 SHA256 不一致，安装已停止。')
            _run(hdc_executable, target, ['shell', 'rm', '-r', remote_parts_dir], runner)
            on_stage('installing', {'receivedSha256': remote_sha})
            install_output = _run(hdc_executable, target,
                                  ['shell', 'bm', 'install', '-r', '-p', remote_dir], runner)
            negative = re.search(r'(?i)\b(?:error|fail(?:ed|ure)?|code\s*[:=]\s*[1-9]\d*)\b',
                                 install_output)
            if negative:
                _fail('E_INSTALL_FAILED', '设备未确认安装成功，请检查设备安装状态。')
            on_stage('verifying', {'bundleName': bundle_name})
            dump = _run(hdc_executable, target,
                        ['shell', 'bm', 'dump', '-n', bundle_name], runner)
            installed_bundle, installed_code, installed_name = _installed_identity(dump, bundle_name)
            if (installed_bundle, installed_code, installed_name) != \
                    (bundle_name, version_code, version_name):
                _fail('E_INSTALL_VERIFY', '设备上的应用包或版本与构建目标不一致。')
            return {'receivedSha256': remote_sha,
                    'installedBundleName': installed_bundle,
                    'installedVersionCode': installed_code,
                    'installedVersionName': installed_name}
    finally:
        if remote_created:
            try:
                _run(hdc_executable, target, ['shell', 'rm', '-r', remote_dir], runner)
            except InstallError:
                pass


def main(argv=None):
    parser = argparse.ArgumentParser(description='Install one signed HAP on an explicit HDC target')
    parser.add_argument('--hap')
    parser.add_argument('--phone-hap')
    parser.add_argument('--phone-bytes', type=int)
    parser.add_argument('--hdc', required=True)
    parser.add_argument('--target', required=True)
    parser.add_argument('--connect-target',
                        help='在安装前重连并探测此显式 loopback TCP HDC 目标；USB 目标不要设置。')
    parser.add_argument('--bundle', required=True)
    parser.add_argument('--version-code', type=int, required=True)
    parser.add_argument('--version-name', required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--require-ack', action='store_true',
                        help='wait for the parent to persist each stage before continuing')
    args = parser.parse_args(argv)
    if (args.hap is None) == (args.phone_hap is None):
        parser.error('exactly one of --hap or --phone-hap is required')
    def stage_report(stage, evidence):
        print(json.dumps({'stage': stage, 'evidence': evidence}), flush=True)
        if args.require_ack and sys.stdin.readline().strip() != 'OK':
            _fail('E_TASK_PERSIST', '无法保存设备交付进度，安装已停止。')
    try:
        result = install_signed_hap(args.hap, hdc_executable=args.hdc, target=args.target,
                                    bundle_name=args.bundle, version_code=args.version_code,
                                    version_name=args.version_name, expected_sha256=args.sha256,
                                    on_stage=stage_report, connect_target=args.connect_target,
                                    phone_hap_path=args.phone_hap, phone_size_bytes=args.phone_bytes)
    except InstallError as error:
        print(json.dumps({'errorCode': error.code, 'message': str(error)}), flush=True)
        return 1
    print(json.dumps({'result': result}), flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
