#!/usr/bin/env python3
"""Private node backup: fixed sources, verified archives and isolated drills."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import shutil
import stat
import sys
import tarfile
import tempfile
from datetime import datetime, timezone

NODE = Path('/opt/harmony-factory/node')
STATE = Path('/var/lib/harmony-node')
ETC = Path('/etc/harmony-node')
RELAY = Path('/opt/harmony-factory/relay/private')
DEST = Path('/var/backups/harmony-node')
SOURCES = {'config': NODE/'local/config', 'signing': NODE/'local/signing',
           'jobs-v2': NODE/'local/jobs-v2', 'workspaces': NODE/'local/workspaces',
           'control': STATE/'control', 'ai-home': STATE/'ai-home',
           'foreman-home': STATE/'foreman-home', 'etc': ETC, 'relay': RELAY}
EXCLUDED = {'build', '.hvigor', 'oh_modules', 'node_modules', 'venv', '.venv',
            'tmp', 'temp', 'cache', '.cache', '__pycache__'}
NAME = re.compile(r'^personal-\d{8}T\d{12}Z-[0-9a-f]{16}\.tar\.gz$')
MAX_JSON = 32 * 1024 * 1024


class BackupError(Exception):
    pass


def fail(code):
    raise BackupError(code)


def safe_path(path, allow_missing=False):
    path = Path(path)
    if not path.is_absolute() or '..' in path.parts:
        fail('E_UNSAFE_PATH')
    for parent in reversed((path, *path.parents)):
        try:
            st = parent.lstat()
        except FileNotFoundError:
            if allow_missing:
                return False
            fail('E_SOURCE_MISSING')
        if stat.S_ISLNK(st.st_mode):
            fail('E_UNSAFE_LINK')
    return True


def regular(path, max_size=None):
    safe_path(path)
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
        fail('E_UNSAFE_FILE')
    if max_size is not None and st.st_size > max_size:
        fail('E_STATE_SIZE')
    return st


def read_json(path):
    regular(path, MAX_JSON)
    try:
        with os.fdopen(open_regular(path), 'r', encoding='utf-8') as f:
            if os.fstat(f.fileno()).st_size > MAX_JSON:
                fail('E_STATE_SIZE')
            return json.load(f)
    except (ValueError, UnicodeError, OSError):
        fail('E_STATE_INVALID')


def check_idle(sources):
    control = read_json(sources['control']/'state.json')
    task_path = sources['jobs-v2']/'tasks.json'
    env = sources['etc']/'foreman.env'
    regular(env, 16384)
    with os.fdopen(open_regular(env), 'r', encoding='utf-8') as stream:
        lines = stream.read().splitlines()
    configured = False
    for line in lines:
        if line.startswith(('FACTORY_TASK_DIR=', 'FACTORY_TASKS_DIR=')):
            if configured:
                fail('E_TASK_PATH')
            configured = True
            value = line.split('=', 1)[1].strip().strip('"\'')
            if not value or any(c in value for c in '$%\\'):
                fail('E_TASK_PATH')
            path = Path(value)
            if not path.is_absolute():
                path = sources['config'].parent.parent/path
            if path != sources['jobs-v2']:
                fail('E_TASK_PATH')
    if not configured:
        fail('E_TASK_PATH')
    # A missing task snapshot is the Foreman store's empty initial state.
    if safe_path(task_path, allow_missing=True):
        tasks = read_json(task_path)
    else:
        tasks = {'tasks': []}
    for obj, field in ((control, 'jobs'), (tasks, 'tasks')):
        if not isinstance(obj, dict) or not isinstance(obj.get(field), list):
            fail('E_STATE_INVALID')
        for item in obj[field]:
            if not isinstance(item, dict) or not isinstance(item.get('state'), str):
                fail('E_STATE_INVALID')
            if item['state'] in ('queued', 'running'):
                return False
    return True


def open_regular(path):
    path = Path(path)
    if not path.is_absolute() or '..' in path.parts:
        fail('E_UNSAFE_PATH')
    directory = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in path.parts[1:-1]:
            next_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = next_fd
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            os.close(fd)
            fail('E_UNSAFE_FILE')
        return fd
    finally:
        os.close(directory)


def digest_file(path):
    before = regular(path)
    fd = open_regular(path)
    try:
        st = os.fstat(fd)
        if (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_mode) != (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_mode):
            fail('E_SOURCE_CHANGED')
        digest = hashlib.sha256()
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        after = os.fstat(fd)
        if (st.st_size, st.st_mtime_ns, st.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            fail('E_SOURCE_CHANGED')
        return digest.hexdigest(), st
    finally:
        os.close(fd)


def inventory(sources):
    entries = []
    def walk_error(_error):
        fail('E_SOURCE_UNREADABLE')
    for alias, root in sources.items():
        if not safe_path(root, allow_missing=True):
            continue
        if not root.is_dir():
            fail('E_UNSAFE_FILE')
        for base, dirs, files in os.walk(root, followlinks=False, onerror=walk_error):
            safe_path(Path(base))
            st = Path(base).lstat()
            if not stat.S_ISDIR(st.st_mode):
                fail('E_SOURCE_CHANGED')
            relative = Path(base).relative_to(root).as_posix()
            dirname = alias if relative == '.' else alias+'/'+relative
            entries.append({'type':'directory','path':dirname,'sha256':'', 'size':0,
                            'mode':stat.S_IMODE(st.st_mode),'uid':st.st_uid,'gid':st.st_gid})
            dirs.sort(); files.sort()
            for name in list(dirs):
                child = Path(base)/name
                if child.is_symlink():
                    fail('E_UNSAFE_LINK')
                if name in EXCLUDED:
                    dirs.remove(name)
            for name in files:
                path = Path(base)/name
                if path.is_symlink():
                    fail('E_UNSAFE_LINK')
                if name.endswith('.lock') or name in ('.task-store.lock',):
                    continue
                sha, st = digest_file(path)
                rel = path.relative_to(root).as_posix()
                entries.append({'type':'file','path': alias+'/'+rel, 'sha256': sha, 'size': st.st_size,
                                'mode': stat.S_IMODE(st.st_mode), 'uid': st.st_uid, 'gid': st.st_gid})
    return entries


def setup_dest(dest):
    safe_path(dest.parent)
    if not dest.exists():
        dest.mkdir(mode=0o700)
    safe_path(dest)
    st = dest.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or stat.S_IMODE(st.st_mode) != 0o700:
        fail('E_BACKUP_DIR')


class Lock:
    def __init__(self, dest):
        self.path = dest/'.personal-backup.lock'
        self.fd = None
    def __enter__(self):
        try:
            self.fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            fail('E_BACKUP_LOCKED')
        os.write(self.fd, str(os.getpid()).encode('ascii'))
        return self
    def __exit__(self, *_):
        if self.fd is not None:
            st = os.fstat(self.fd)
            if self.path.exists() and not self.path.is_symlink() and self.path.lstat().st_ino == st.st_ino:
                self.path.unlink()
            os.close(self.fd)


def validate_entry(entry, sources):
    if not isinstance(entry, dict) or set(entry) != {'type','path','sha256','size','mode','uid','gid'} or entry['type'] not in ('file','directory'):
        fail('E_ARCHIVE_INVALID')
    p = entry['path']
    if not isinstance(p, str) or '\\' in p or not p or p.startswith('/'):
        fail('E_ARCHIVE_INVALID')
    parts = p.split('/')
    if parts[0] not in sources or any(x in ('', '.', '..') for x in parts) or (entry['type'] == 'file' and len(parts) < 2):
        fail('E_ARCHIVE_INVALID')
    if not isinstance(entry['sha256'], str) or (entry['type'] == 'file' and not re.fullmatch('[0-9a-f]{64}', entry['sha256'])) or (entry['type'] == 'directory' and (entry['sha256'] != '' or entry['size'] != 0)):
        fail('E_ARCHIVE_INVALID')
    if any(type(entry[k]) is not int or entry[k] < 0 for k in ('size','mode','uid','gid')) or entry['mode'] > 0o7777:
        fail('E_ARCHIVE_INVALID')


def sha_stream(stream):
    h = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
        h.update(chunk)
    return h.hexdigest()


def verify_archive(archive, sources, output=None):
    receipt = archive.with_name(archive.name+'.json')
    for path in (archive, receipt):
        st = regular(path)
        if stat.S_IMODE(st.st_mode) != 0o600 or st.st_uid != os.geteuid():
            fail('E_ARCHIVE_MODE')
    data = read_json(receipt)
    if not isinstance(data, dict) or set(data) != {'schema','archive','sha256','files'} or data['schema'] != 1 or data['archive'] != archive.name or type(data['files']) is not int or data['files'] < 0:
        fail('E_RECEIPT_INVALID')
    with os.fdopen(open_regular(archive), 'rb') as f:
        if sha_stream(f) != data['sha256']:
            fail('E_ARCHIVE_HASH')
    try:
        with tarfile.open(archive, 'r:gz') as tar:
            members = tar.getmembers()
            if not members or members[0].name != 'MANIFEST.json' or not members[0].isfile() or members[0].size > MAX_JSON:
                fail('E_ARCHIVE_INVALID')
            manifest = json.load(tar.extractfile(members[0]))
            if not isinstance(manifest, dict) or set(manifest) != {'schema','entries'} or manifest['schema'] != 1 or not isinstance(manifest['entries'], list) or len(manifest['entries']) != data['files']:
                fail('E_ARCHIVE_INVALID')
            entries = manifest['entries']
            if len(members) != len(entries)+1:
                fail('E_ARCHIVE_INVALID')
            seen = set()
            for member, entry in zip(members[1:], entries):
                validate_entry(entry, sources)
                name = entry['path']
                if name in seen or member.name.rstrip('/') != 'files/'+name or member.size != entry['size'] or (entry['type'] == 'file' and not member.isfile()) or (entry['type'] == 'directory' and not member.isdir()):
                    fail('E_ARCHIVE_INVALID')
                seen.add(name)
                if entry['type'] == 'directory':
                    if output is not None:
                        output.joinpath(*PurePosixPath(name).parts).mkdir(parents=True, exist_ok=True, mode=0o700)
                    continue
                stream = tar.extractfile(member)
                if output is None:
                    got = sha_stream(stream)
                else:
                    target = output.joinpath(*PurePosixPath(name).parts)
                    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    h = hashlib.sha256()
                    with target.open('xb') as dst:
                        os.chmod(target, 0o600)
                        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                            dst.write(chunk); h.update(chunk)
                    got = h.hexdigest()
                    if digest_file(target)[0] != got:
                        fail('E_DRILL_HASH')
                if got != entry['sha256']:
                    fail('E_ARCHIVE_HASH')
    except (tarfile.TarError, OSError, ValueError, KeyError, TypeError, UnicodeError):
        fail('E_ARCHIVE_INVALID')
    return data


def candidates(dest):
    return sorted((p for p in dest.iterdir() if NAME.fullmatch(p.name) and (dest/(p.name+'.json')).exists()), reverse=True)


def backup(sources, dest):
    if not check_idle(sources):
        return {'status':'skipped', 'code':'E_BUSY'}
    before = inventory(sources)
    name = 'personal-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')+'-'+secrets.token_hex(8)+'.tar.gz'
    archive = dest/name
    receipt = dest/(name+'.json')
    temp_archive = None; temp_receipt = None; published = []
    try:
        fd, tmp = tempfile.mkstemp(prefix='.personal-', dir=dest); temp_archive = Path(tmp)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'wb') as raw:
            with tarfile.open(fileobj=raw, mode='w:gz') as tar:
                manifest = json.dumps({'schema':1,'entries':before}, separators=(',', ':')).encode()
                if len(manifest) > MAX_JSON:
                    fail('E_MANIFEST_SIZE')
                info = tarfile.TarInfo('MANIFEST.json'); info.size = len(manifest); info.mode = 0o600
                tar.addfile(info, io.BytesIO(manifest))
                for entry in before:
                    if entry['type'] == 'directory':
                        info = tarfile.TarInfo('files/'+entry['path']); info.type = tarfile.DIRTYPE; info.mode = 0o700
                        tar.addfile(info)
                        continue
                    alias, rel = entry['path'].split('/', 1)
                    source = sources[alias].joinpath(*PurePosixPath(rel).parts)
                    regular(source)
                    fd2 = open_regular(source)
                    with os.fdopen(fd2, 'rb') as stream:
                        st = os.fstat(stream.fileno())
                        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size != entry['size']:
                            fail('E_SOURCE_CHANGED')
                        info = tarfile.TarInfo('files/'+entry['path']); info.size = entry['size']; info.mode = 0o600
                        tar.addfile(info, stream)
            raw.flush(); os.fsync(raw.fileno())
        if before != inventory(sources) or not check_idle(sources):
            fail('E_SOURCE_CHANGED')
        with temp_archive.open('rb') as stream:
            sha = sha_stream(stream)
        fd, tmp = tempfile.mkstemp(prefix='.personal-', dir=dest); temp_receipt = Path(tmp)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump({'schema':1,'archive':name,'sha256':sha,'files':len(before)}, stream, separators=(',', ':'))
            stream.flush(); os.fsync(stream.fileno())
        os.link(temp_archive, archive); published.append(archive)
        os.link(temp_receipt, receipt); published.append(receipt)
        temp_archive.unlink(); temp_archive = None
        temp_receipt.unlink(); temp_receipt = None
        verify_archive(archive, sources)
        if before != inventory(sources) or not check_idle(sources):
            fail('E_SOURCE_CHANGED')
        valid = []
        for path in candidates(dest):
            try:
                verify_archive(path, sources)
                valid.append(path)
            except (BackupError, OSError):
                continue
        for path in valid[14:]:
            path.unlink(); path.with_name(path.name+'.json').unlink()
        return {'status':'created','code':'OK','files':len(before),'sha256':sha}
    except BaseException:
        for path in published:
            path.unlink(missing_ok=True)
        raise
    finally:
        for path in (temp_archive,temp_receipt):
            if path is not None:
                path.unlink(missing_ok=True)


def latest(dest):
    found = candidates(dest)
    if not found:
        fail('E_NO_BACKUP')
    return found[0]


def drill(dest, archive, sources):
    folder = Path(tempfile.mkdtemp(prefix='.restore-drill-', dir=dest))
    st = folder.lstat()
    try:
        result = verify_archive(archive, sources, folder)
        return {'status':'verified','code':'OK','files':result['files'],'sha256':result['sha256']}
    finally:
        if folder.parent == dest and folder.name.startswith('.restore-drill-') and not folder.is_symlink() and folder.lstat().st_ino == st.st_ino:
            shutil.rmtree(folder)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--run', action='store_true')
    mode.add_argument('--verify', action='store_true')
    mode.add_argument('--restore-drill', action='store_true')
    args = parser.parse_args()
    if not (args.run or args.verify or args.restore_drill):
        print(json.dumps({'status':'plan','code':'OK','sources':list(SOURCES),'retention':14,'scheduleUTC':'19:30'}))
        return 0
    if sys.platform != 'linux' or os.geteuid() != 0:
        fail('E_ROOT_LINUX_REQUIRED')
    setup_dest(DEST)
    with Lock(DEST):
        if args.run:
            result = backup(SOURCES, DEST)
        elif args.restore_drill:
            result = drill(DEST, latest(DEST), SOURCES)
        else:
            data = verify_archive(latest(DEST), SOURCES)
            result = {'status':'verified','code':'OK','files':data['files'],'sha256':data['sha256']}
    print(json.dumps(result, separators=(',', ':')))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (BackupError, OSError) as exc:
        code = str(exc) if isinstance(exc, BackupError) else 'E_IO'
        print(json.dumps({'status':'error','code':code}), file=sys.stderr)
        sys.exit(1)
