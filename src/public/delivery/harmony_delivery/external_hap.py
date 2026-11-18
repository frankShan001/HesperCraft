"""Read-only SDK verification for an external app with a trusted signed baseline.

This module never executes project code, creates signing identities, or installs a HAP.
The caller must obtain and protect both expected digests and the baseline independently.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import tempfile
import time
from contextlib import contextmanager

from .signing.upgrade import _profile, _read_json, ArtifactError
from .sdk_layout import sdk_layout

MAX_SIGN_DIRS = 8
MIN_UNPACK_BYTES = 256 * 1024 * 1024
SPACE_MARGIN = 32 * 1024 * 1024
BUNDLE = re.compile(r'(?:[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+|com\.atomicservice\.[0-9]+)')
VERSION = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}')
DIGEST = re.compile(r'[a-f0-9]{64}')

class ExternalHapError(Exception):
    def __init__(self, code, *, retryable=False):
        self.code = code
        self.retryable = retryable
        super().__init__(code)

def _fail(code, *, retryable=False):
    raise ExternalHapError(code, retryable=retryable)

def _owner(value):
    return (isinstance(value, dict) and set(value) == {'version', 'taskId', 'appId', 'unsignedSha256', 'nonce'}
            and type(value['version']) is int and value['version'] == 1
            and isinstance(value['taskId'], str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}', value['taskId'])
            and isinstance(value['appId'], str) and re.fullmatch(r'app-[a-f0-9]{16}', value['appId'])
            and isinstance(value['unsignedSha256'], str) and DIGEST.fullmatch(value['unsignedSha256'])
            and isinstance(value['nonce'], str) and re.fullmatch(r'[a-f0-9]{64}', value['nonce']))

def _regular_size(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or _reparse(info):
        raise ValueError()
    return info.st_size

def _reparse(info):
    return bool(getattr(info, 'st_file_attributes', 0) & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0))

def _sign_dir_bytes(folder):
    info = folder.lstat()
    if _reparse(info) or not stat.S_ISDIR(info.st_mode):
        raise ValueError()
    entries = {p.name: p for p in folder.iterdir()}
    if 'owner.json' not in entries or not set(entries) <= {'owner.json', 'input-unsigned.hap', 'output-signed.hap', 'unpacked'}:
        raise ValueError()
    marker = entries['owner.json']
    if not 0 < _regular_size(marker) <= 1024:
        raise ValueError()
    with marker.open('rb') as stream:
        if not _owner(json.load(stream)):
            raise ValueError()
    size = marker.stat().st_size
    input_size = _regular_size(entries['input-unsigned.hap']) if 'input-unsigned.hap' in entries else 0
    unpacked_size = 0
    for name in ('input-unsigned.hap', 'output-signed.hap'):
        if name in entries:
            amount = _regular_size(entries[name])
            size += amount
    if 'unpacked' in entries:
        root = entries['unpacked']
        info = root.lstat()
        if _reparse(info) or not stat.S_ISDIR(info.st_mode):
            raise ValueError()
        pending, count = [root], 0
        while pending:
            directory = pending.pop()
            for item in directory.iterdir():
                count += 1
                if count > 10000:
                    raise ValueError()
                info = item.lstat()
                if _reparse(info):
                    raise ValueError()
                if stat.S_ISDIR(info.st_mode):
                    pending.append(item)
                elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                    size += info.st_size
                    unpacked_size += info.st_size
                else:
                    raise ValueError()
                if unpacked_size > max(MIN_UNPACK_BYTES, input_size * 2):
                    raise ValueError()
    complete = set(entries) == {'owner.json', 'output-signed.hap'}
    return size, complete

@contextmanager
def _allocation_lock(workspace):
    lock = workspace / '.external-sign-quota.lock'
    try:
        existing = lock.lstat()
    except FileNotFoundError:
        existing = None
    if existing and (_reparse(existing) or not stat.S_ISREG(existing.st_mode) or existing.st_nlink != 1):
        _fail('E_EXTERNAL_STORAGE')
    try:
        flags = os.O_CREAT | os.O_RDWR | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0)
        fd = os.open(lock, flags, 0o600)
        with os.fdopen(fd, 'r+b') as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or _reparse(info):
                _fail('E_EXTERNAL_STORAGE')
            if os.name == 'nt':
                import msvcrt
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                if os.name == 'nt':
                    stream.seek(0)
                    msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
    except OSError:
        _fail('E_EXTERNAL_STORAGE')

def _allocate_sign_dir(workspace, ownership, input_size=0):
    try:
        with _allocation_lock(workspace):
            folders = [p for p in workspace.iterdir() if p.name.startswith('external-sign-')]
            existing = [_sign_dir_bytes(p) for p in folders]
            # One active SDK signing operation at a time; completed outputs can remain.
            if len(folders) >= MAX_SIGN_DIRS or any(not complete for _, complete in existing):
                raise ValueError()
            reserve = input_size * 2 + max(MIN_UNPACK_BYTES, input_size * 2) + SPACE_MARGIN
            if shutil.disk_usage(workspace).free < reserve:
                raise ValueError()
            folder = Path(tempfile.mkdtemp(prefix='external-sign-', dir=workspace))
            os.chmod(folder, 0o700)
            try:
                marker = folder / 'owner.json'
                with marker.open('x', encoding='utf-8') as stream:
                    json.dump(ownership, stream, separators=(',', ':'))
                os.chmod(marker, 0o600)
            except Exception:
                (folder / 'owner.json').unlink(missing_ok=True)
                folder.rmdir()
                raise
            return folder
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        _fail('E_EXTERNAL_STORAGE')

def _cleanup_prehelper(workspace, folder, ownership, expected_unpack):
    """Remove only this invocation's fully inspected scratch before Node was attempted."""
    try:
        if (folder.parent != workspace or not re.fullmatch(r'external-sign-[A-Za-z0-9_-]+', folder.name)
                or _reparse(workspace.lstat()) or not stat.S_ISDIR(workspace.lstat().st_mode)):
            return False
        with _allocation_lock(workspace):
            if _reparse(folder.lstat()) or not stat.S_ISDIR(folder.lstat().st_mode):
                return False
            entries = {p.name: p for p in folder.iterdir()}
            if not set(entries) <= {'owner.json', 'input-unsigned.hap', 'unpacked'} or 'owner.json' not in entries:
                return False
            marker = entries['owner.json']
            if not 0 < _regular_size(marker) <= 1024:
                return False
            marker_info = marker.lstat()
            with marker.open('rb') as stream:
                opened = os.fstat(stream.fileno())
                if (opened.st_dev, opened.st_ino, opened.st_size) != (marker_info.st_dev, marker_info.st_ino, marker_info.st_size):
                    return False
                if json.load(stream) != ownership or os.fstat(stream.fileno()).st_size != marker_info.st_size:
                    return False
            if not _owner(ownership):
                return False
            files, dirs, total, unpacked_bytes = [], [], 0, 0
            if 'input-unsigned.hap' in entries:
                source = entries['input-unsigned.hap']
                info = source.lstat()
                files.append((source, info))
                total += info.st_size
            if 'unpacked' in entries:
                if expected_unpack is None:
                    return False
                pending = [entries['unpacked']]
                while pending:
                    directory = pending.pop()
                    info = directory.lstat()
                    if _reparse(info) or not stat.S_ISDIR(info.st_mode):
                        return False
                    dirs.append((directory, info))
                    for item in directory.iterdir():
                        if len(files) + len(dirs) > 10000:
                            return False
                        info = item.lstat()
                        if _reparse(info):
                            return False
                        relative = item.relative_to(entries['unpacked']).as_posix()
                        if stat.S_ISDIR(info.st_mode):
                            if relative not in expected_unpack[1]:
                                return False
                            pending.append(item)
                        elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                            if relative not in expected_unpack[0]:
                                return False
                            files.append((item, info))
                            total += info.st_size
                            unpacked_bytes += info.st_size
                        else:
                            return False
                        if unpacked_bytes > max(MIN_UNPACK_BYTES, (files[0][1].st_size if files else 0) * 2):
                            return False
            files.append((marker, marker_info))
            for item, before in files:
                now = item.lstat()
                if (not stat.S_ISREG(now.st_mode) or now.st_nlink != 1 or _reparse(now)
                        or (now.st_dev, now.st_ino, now.st_size) != (before.st_dev, before.st_ino, before.st_size)):
                    return False
            for item, before in dirs:
                now = item.lstat()
                if _reparse(now) or not stat.S_ISDIR(now.st_mode) or (now.st_dev, now.st_ino) != (before.st_dev, before.st_ino):
                    return False
            for item, _ in files:
                item.unlink()
            for item, _ in sorted(dirs, key=lambda pair: len(pair[0].parts), reverse=True):
                item.rmdir()
            folder.rmdir()
            return True
    except (ExternalHapError, OSError, ValueError, TypeError, json.JSONDecodeError):
        return False

def _snapshot(source, expected, target, private_root):
    try:
        path = Path(source)
        root = Path(private_root)
        if not path.is_absolute() or not root.is_absolute() or '..' in path.parts or '..' in root.parts:
            raise ValueError()
        path.relative_to(root)
        # Reject junctions and symlinks at every component, including above root.
        cursor = Path(path.anchor)
        for part in path.parts[1:]:
            cursor = cursor / part
            if cursor.is_symlink() or (hasattr(cursor, 'is_junction') and cursor.is_junction()):
                raise ValueError()
        before = path.lstat()
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size <= 0:
            raise ValueError()
        flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0)
        fd = os.open(path, flags)
        with os.fdopen(fd, 'rb') as src, target.open('xb') as dst:
            actual = os.fstat(src.fileno())
            if (actual.st_dev, actual.st_ino, actual.st_size) != (before.st_dev, before.st_ino, before.st_size):
                raise ValueError()
            digest = hashlib.sha256()
            size = 0
            while True:
                block = src.read(65536)
                if not block:
                    break
                size += len(block)
                if size > before.st_size:
                    raise ValueError()
                digest.update(block)
                dst.write(block)
            after = os.fstat(src.fileno())
            if size != before.st_size or (after.st_size, after.st_mtime_ns) != (actual.st_size, actual.st_mtime_ns) or digest.hexdigest() != expected:
                raise ValueError()
    except (OSError, TypeError, ValueError):
        _fail('E_EXTERNAL_ARTIFACT')

def verify_external_hap(*, baseline, baseline_sha256, candidate, candidate_sha256,
                        bundle_name, version_name, version_code, deveco_home, private_root,
                        runner=subprocess.run):
    """Verify two snapshots and bind candidate identity to an independently trusted baseline.

    Return only public metadata and candidate digest. Does not verify provenance of the
    baseline or that candidate derives from a particular unsigned build.
    """
    if (not isinstance(bundle_name, str) or len(bundle_name) > 255 or not BUNDLE.fullmatch(bundle_name)
            or bundle_name.lower() in ('com.example.courier', 'com.harmonyfactory.courier.firstconnect')
            or not isinstance(version_name, str) or not VERSION.fullmatch(version_name)
            or type(version_code) is not int or not 0 < version_code <= 2147483647
            or not isinstance(baseline_sha256, str) or not DIGEST.fullmatch(baseline_sha256)
            or not isinstance(candidate_sha256, str) or not DIGEST.fullmatch(candidate_sha256)):
        _fail('E_EXTERNAL_INPUT')
    try:
        home = Path(deveco_home)
        if not home.is_absolute():
            raise ValueError()
        home = home.resolve(strict=True)
        layout = sdk_layout(home, required=('java', 'sign', 'unpack'))
        java, sign, unpack = layout['java'], layout['sign'], layout['unpack']
    except (OSError, TypeError, ValueError):
        _fail('E_EXTERNAL_SDK')
    def run(args, cwd):
        try:
            result = runner([str(java), '-jar', str(args[0]), *map(str, args[1:])], cwd=str(cwd),
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            shell=False, timeout=120, check=False)
            if result.returncode != 0:
                raise ValueError()
        except (OSError, subprocess.SubprocessError, ValueError):
            _fail('E_EXTERNAL_VERIFY_TOOL')
    try:
        with tempfile.TemporaryDirectory(prefix='external-hap-') as temp:
            root = Path(temp)
            os.chmod(root, 0o700)
            records = []
            for i, (source, digest) in enumerate(((baseline, baseline_sha256), (candidate, candidate_sha256))):
                folder = root / str(i)
                folder.mkdir(mode=0o700)
                snap = folder / 'artifact.hap'
                _snapshot(source, digest, snap, private_root)
                cert, profile = folder / 'chain.cer', folder / 'profile.p7b'
                run([sign, 'verify-app', '-inFile', snap, '-outCertChain', cert, '-outProfile', profile], folder)
                if any(not p.is_file() or p.is_symlink() or not 0 < p.stat().st_size <= 2 * 1024 * 1024 for p in (cert, profile)):
                    _fail('E_EXTERNAL_VERIFY_OUTPUT')
                verified_profile = folder / 'profile.json'
                run([sign, 'verify-profile', '-inFile', profile, '-outFile', verified_profile], folder)
                doc = _profile(_read_json(verified_profile))
                info, validity = doc.get('bundle-info'), doc.get('validity')
                if (not isinstance(info, dict) or info.get('bundle-name') != bundle_name
                        or not isinstance(info.get('app-identifier'), str) or not info['app-identifier'].strip()
                        or doc.get('type') != 'debug' or not isinstance(validity, dict)):
                    _fail('E_EXTERNAL_IDENTITY')
                before, after = validity.get('not-before'), validity.get('not-after')
                if type(before) is not int or type(after) is not int or before < 0 or after <= before or (i == 1 and not before <= time.time() <= after):
                    _fail('E_EXTERNAL_VALIDITY')
                dest = folder / 'unpacked'
                run([unpack, '--mode', 'hap', '--hap-path', snap, '--out-path', dest], folder)
                app = _read_json(dest / 'pack.info')['summary']['app']
                manifest = _read_json(dest / 'module.json')
                manifest_app, manifest_module = manifest['app'], manifest['module']
                bundle_type = manifest_app.get('bundleType', 'app')
                if (bundle_type not in ('app', 'atomicService') or
                        manifest_app.get('bundleName') != bundle_name or
                        (bundle_type == 'atomicService' and manifest_module.get('installationFree') is not True) or
                        (bundle_type == 'app' and manifest_module.get('installationFree', False) is not False)):
                    _fail('E_EXTERNAL_METADATA')
                version = app['version']
                if (app['bundleName'] != bundle_name or not isinstance(version['name'], str)
                        or not VERSION.fullmatch(version['name']) or type(version['code']) is not int
                        or not 0 < version['code'] <= 2147483647):
                    _fail('E_EXTERNAL_METADATA')
                records.append((hashlib.sha256(cert.read_bytes()).digest(), info['app-identifier'], bundle_type, version['name'], version['code']))
            if records[0][:3] != records[1][:3]:
                _fail('E_EXTERNAL_IDENTITY')
            if records[1][3:] != (version_name, version_code):
                _fail('E_EXTERNAL_METADATA')
            return {'verified': True, 'sha256': candidate_sha256, 'bundleName': bundle_name,
                    'versionName': version_name, 'versionCode': version_code}
    except ExternalHapError:
        raise
    except (ArtifactError, OSError, KeyError, TypeError, ValueError):
        _fail('E_EXTERNAL_VERIFY_OUTPUT')


def _unsigned_zip(path):
    """Reject signing blocks, ambiguous ZIP layout, links and unsafe archive paths."""
    import struct
    import zipfile
    try:
        with path.open('rb') as raw, zipfile.ZipFile(path) as archive:
            infos = sorted(archive.infolist(), key=lambda item: item.header_offset)
            if not infos or len(infos) > 10000 or archive.comment:
                raise ValueError()
            seen, end, expanded = set(), 0, 0
            expanded_limit = max(MIN_UNPACK_BYTES, path.stat().st_size * 2)
            for item in infos:
                name = item.filename
                if (not name or name in seen or '\\' in name or name.startswith('/') or ':' in name
                        or any(part in ('.', '..') for part in name.rstrip('/').split('/'))
                        or item.flag_bits & 1 or item.compress_type not in (0, 8)
                        or item.header_offset != end or item.file_size > expanded_limit
                        or (item.external_attr >> 16) & 0o170000 == 0o120000):
                    raise ValueError()
                seen.add(name)
                expanded += item.file_size
                if expanded > expanded_limit or item.file_size > max(1024 * 1024, item.compress_size * 1000):
                    raise ValueError()
                raw.seek(end)
                header = raw.read(30)
                fields = struct.unpack('<IHHHHHIIIHH', header)
                if fields[0] != 0x04034b50 or fields[2] != item.flag_bits or fields[3] != item.compress_type:
                    raise ValueError()
                name_len, extra_len = fields[9:11]
                local_name = raw.read(name_len).decode('utf-8' if item.flag_bits & 0x800 else 'cp437')
                if local_name != name:
                    raise ValueError()
                end += 30 + name_len + extra_len + item.compress_size
                if item.flag_bits & 8:
                    raw.seek(end)
                    if raw.read(4) == b'PK\x07\x08':
                        end += 4
                    raw.seek(end)
                    crc, compressed, uncompressed = struct.unpack('<III', raw.read(12))
                    if (crc, compressed, uncompressed) != (item.CRC, item.compress_size, item.file_size):
                        raise ValueError()
                    end += 12
                elif (fields[6], fields[7], fields[8]) != (item.CRC, item.compress_size, item.file_size):
                    raise ValueError()
            if end != archive.start_dir or 'pack.info' not in seen or 'module.json' not in seen:
                raise ValueError()
    except (OSError, ValueError, TypeError, UnicodeError, struct.error, zipfile.BadZipFile):
        _fail('E_EXTERNAL_UNSIGNED')


def _same_payload(unsigned, signed):
    """The SDK may add one signing entry; every input entry must remain identical."""
    import zipfile
    try:
        with zipfile.ZipFile(unsigned) as source, zipfile.ZipFile(signed) as target:
            original, result = source.namelist(), target.namelist()
            if len(set(result)) != len(result) or not set(original).issubset(result) or len(set(result) - set(original)) > 1:
                raise ValueError()
            for name in original:
                a, b = source.getinfo(name), target.getinfo(name)
                if a.file_size != b.file_size:
                    raise ValueError()
                left, right = hashlib.sha256(), hashlib.sha256()
                with source.open(a) as first, target.open(b) as second:
                    while True:
                        block = first.read(65536)
                        if not block:
                            break
                        left.update(block)
                    while True:
                        block = second.read(65536)
                        if not block:
                            break
                        right.update(block)
                if left.digest() != right.digest():
                    raise ValueError()
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile):
        _fail('E_EXTERNAL_PAYLOAD')


def sign_external_hap(*, project, unsigned, unsigned_sha256, baseline, baseline_sha256,
                      bundle_name, version_name, version_code, deveco_home, private_root,
                      workspace_root=None, node='node', task_id=None):
    """Sign an isolated HAP with an already prepared factory identity, then verify it.

    No external project build hooks, identity generation or installation are invoked.
    The caller must bind input digest and baseline to the authorized task and app.
    """
    import json
    import shutil
    import zipfile
    from .signing.factory import FactorySigningService
    from .signing.project import WORKSPACES
    if (not isinstance(bundle_name, str) or not re.fullmatch(r'(?:com\.harmonyfactory\.app\.a[a-f0-9]{16}|com\.hespercraft\.generated\.a[a-f0-9]{16}|com\.atomicservice\.[0-9]+)', bundle_name)
            or not isinstance(version_name, str) or not VERSION.fullmatch(version_name)
            or type(version_code) is not int or not 0 < version_code <= 2147483647
            or not isinstance(unsigned_sha256, str) or not DIGEST.fullmatch(unsigned_sha256)
            or not isinstance(baseline_sha256, str) or not DIGEST.fullmatch(baseline_sha256)
            or (task_id is not None and (not isinstance(task_id, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}', task_id)))):
        _fail('E_EXTERNAL_INPUT', retryable=True)
    try:
        workspace = Path(workspace_root or WORKSPACES)
        private = Path(private_root)
        if not workspace.is_absolute() or not private.is_absolute():
            raise ValueError()
        workspace = workspace.resolve(strict=True)
        private = private.resolve(strict=True)
        workspace.relative_to(private)
        service = FactorySigningService(project, deveco_home, workspace_root=workspace)
        checked_project, _ = service._lab(unsigned=False)
        if service.bundle != bundle_name:
            raise ValueError()
        home = Path(deveco_home).resolve(strict=True)
        layout = sdk_layout(home, required=('java', 'unpack'))
        java, unpack = layout['java'], layout['unpack']
        helper = Path(__file__).resolve().parents[1] / 'signing/external-hap-sign.cjs'
        if not all(p.is_file() for p in (java, unpack, helper)):
            raise ValueError()
    except Exception:
        _fail('E_EXTERNAL_SIGN_INPUT', retryable=True)
    ownership = {'version': 1, 'taskId': task_id or secrets.token_hex(16), 'appId': checked_project.name,
                 'unsignedSha256': unsigned_sha256, 'nonce': secrets.token_hex(32)}
    try:
        input_size = Path(unsigned).stat().st_size
        if input_size <= 0:
            raise ValueError()
    except (OSError, TypeError, ValueError):
        _fail('E_EXTERNAL_ARTIFACT')
    folder = _allocate_sign_dir(workspace, ownership, input_size)
    sdk_started = sdk_finished = helper_attempted = False
    expected_unpack = None
    try:
        snapshot, signed = folder / 'input-unsigned.hap', folder / 'output-signed.hap'
        _snapshot(unsigned, unsigned_sha256, snapshot, private)
        _unsigned_zip(snapshot)
        with zipfile.ZipFile(snapshot) as archive:
            names = archive.namelist()
        expected_files = {name for name in names if not name.endswith('/')}
        expected_dirs = set()
        for name in names:
            parts = name.rstrip('/').split('/')
            for depth in range(1, len(parts) + (1 if name.endswith('/') else 0)):
                expected_dirs.add('/'.join(parts[:depth]))
        expected_unpack = expected_files, expected_dirs
        dest = folder / 'unpacked'
        try:
            sdk_started = True
            result = subprocess.run([str(java), '-jar', str(unpack), '--mode', 'hap', '--hap-path', str(snapshot), '--out-path', str(dest)],
                                    cwd=str(folder), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    shell=False, timeout=120, check=False)
            if result.returncode:
                raise ValueError()
            sdk_finished = True
            pack = _read_json(dest / 'pack.info')
            app, modules = pack['summary']['app'], pack['summary']['modules']
            if (app['bundleName'] != bundle_name or app['version']['name'] != version_name
                    or type(app['version']['code']) is not int or app['version']['code'] != version_code
                    or not isinstance(modules, list) or len(modules) != 1
                    or modules[0].get('distro', {}).get('moduleType') != 'entry'
                    or modules[0].get('distro', {}).get('moduleName') != 'entry'):
                raise ValueError()
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, ArtifactError):
            _fail('E_EXTERNAL_METADATA')
        request = {'project': str(checked_project), 'workspaceRoot': str(workspace), 'devecoHome': str(home),
                   'scratch': str(folder), 'input': str(snapshot), 'output': str(signed)}
        env = os.environ.copy()
        for key in ('NODE_OPTIONS', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS'):
            env.pop(key, None)
        try:
            helper_attempted = True
            result = subprocess.run([node, str(helper)], input=json.dumps(request).encode('utf-8'), cwd=str(checked_project), env=env,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, shell=False, timeout=150, check=False)
            if len(result.stdout) > 4096:
                raise ValueError()
            output = json.loads(result.stdout)
            if result.returncode or output != {'ok': True}:
                code = output.get('code') if isinstance(output, dict) else None
                _fail(code if isinstance(code, str) and re.fullmatch(r'E_EXTERNAL_SIGN_[A-Z_]+', code) else 'E_EXTERNAL_SIGN_TOOL')
        except ExternalHapError:
            raise
        except (OSError, subprocess.SubprocessError, ValueError, TypeError):
            _fail('E_EXTERNAL_SIGN_TOOL')
        if signed.is_symlink() or not signed.is_file() or signed.stat().st_size <= 0:
            _fail('E_EXTERNAL_SIGN_TOOL')
        _same_payload(snapshot, signed)
        digest = hashlib.sha256()
        with signed.open('rb') as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(block)
        signed_sha256 = digest.hexdigest()
        verified = verify_external_hap(baseline=baseline, baseline_sha256=baseline_sha256, candidate=str(signed),
                                       candidate_sha256=signed_sha256, bundle_name=bundle_name, version_name=version_name,
                                       version_code=version_code, deveco_home=deveco_home, private_root=str(private))
        if not verified['verified']:
            _fail('E_EXTERNAL_VERIFY_TOOL')
        # Retain only the verified signed artifact; the private input snapshot and
        # SDK unpacking workspace are temporary and need no longer persist.
        try:
            _sign_dir_bytes(folder)
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            _fail('E_EXTERNAL_STORAGE')
        snapshot.unlink()
        shutil.rmtree(dest)
        return {'verified': True, 'unsignedSha256': unsigned_sha256, 'sha256': signed_sha256,
                'bundleName': bundle_name, 'versionName': version_name, 'versionCode': version_code,
                'path': str(signed), 'ownership': ownership}
    except ExternalHapError as error:
        if (not helper_attempted and (not sdk_started or sdk_finished)
                and error.code in {'E_EXTERNAL_ARTIFACT', 'E_EXTERNAL_UNSIGNED', 'E_EXTERNAL_METADATA'}
                and _cleanup_prehelper(workspace, folder, ownership, expected_unpack)):
            error.retryable = True
        raise
