"""Fixed JSON-only bridge through Delivery's existing host-key verification."""
import json
import hashlib
import os
import posixpath
import select
import selectors
import stat
import subprocess
import sys
import time

from .ssh import connect

COMMAND = '/usr/local/bin/node /var/lib/harmony-catalog-sandbox/worker/remote_worker.js'
STREAM_MODE = False
LOCAL_SCRIPT = '/opt/harmony-factory/node/src/public/delivery/scripts/catalog-sandbox-helper.cjs'
EXECUTOR_FILE = '/etc/harmony-node/sandbox-executor.json'
LOCAL_DEADLINE = 740
LOCAL_SOURCE_ROOT = '/opt/harmony-factory/node/local/workspaces/git-source-inputs'
REMOTE_SOURCE_ROOT = '/var/lib/harmony-catalog-sandbox/incoming'


def _trusted_regular(path):
    """Reject a mutable path component or any link before privileged execution."""
    if (not isinstance(path, str) or not path.startswith('/') or
            posixpath.normpath(path) != path or '//' in path):
        raise ValueError('E_SANDBOX_EXECUTOR')
    current = '/'
    parts = path.strip('/').split('/')
    for index, part in enumerate(('', *parts)):
        if index:
            current = posixpath.join(current, part)
        try:
            info = os.lstat(current)
        except OSError:
            raise ValueError('E_SANDBOX_EXECUTOR') from None
        if (info.st_uid != 0 or info.st_mode & 0o022 or stat.S_ISLNK(info.st_mode) or
                (index < len(parts) and not stat.S_ISDIR(info.st_mode)) or
                (index == len(parts) and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1))):
            raise ValueError('E_SANDBOX_EXECUTOR')


def _executor_command():
    _trusted_regular(EXECUTOR_FILE)
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_CLOEXEC', 0)
    try:
        descriptor = os.open(EXECUTOR_FILE, flags)
    except OSError:
        raise ValueError('E_SANDBOX_EXECUTOR') from None
    try:
        info = os.fstat(descriptor)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or
                info.st_mode & 0o022 or info.st_nlink != 1 or not 2 <= info.st_size <= 2048):
            raise ValueError('E_SANDBOX_EXECUTOR')
        raw = os.read(descriptor, 2049)
        if len(raw) > 2048:
            raise ValueError('E_SANDBOX_EXECUTOR')
    finally:
        os.close(descriptor)
    try:
        document = json.loads(raw)
    except (UnicodeDecodeError, ValueError):
        raise ValueError('E_SANDBOX_EXECUTOR') from None
    if not isinstance(document, dict) or set(document) != {'executorCommand'}:
        raise ValueError('E_SANDBOX_EXECUTOR')
    command = document['executorCommand']
    if (not isinstance(command, list) or len(command) != 4 or
            command[:2] != ['/usr/bin/sudo', '-n'] or command[3] != LOCAL_SCRIPT or
            not isinstance(command[2], str) or posixpath.basename(command[2]) != 'node'):
        raise ValueError('E_SANDBOX_EXECUTOR')
    _trusted_regular(command[0])
    _trusted_regular(command[2])
    _trusted_regular(command[3])
    return command


def _forward(block, deadline):
    descriptor = sys.stdout.buffer.fileno()
    os.set_blocking(descriptor, False)
    view = memoryview(block)
    while view:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([], [descriptor], [], remaining)[1]:
            raise ValueError('E_SANDBOX_TIMEOUT')
        try:
            count = os.write(descriptor, view)
        except BlockingIOError:
            continue
        view = view[count:]


def _local(request):
    deadline = time.monotonic() + LOCAL_DEADLINE
    raw = json.dumps(request, separators=(',', ':')).encode('utf-8')
    if len(raw) > 8192:
        raise ValueError('E_SANDBOX_REQUEST')
    command = _executor_command()
    child = subprocess.Popen(command,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}, shell=False)
    selector = selectors.DefaultSelector()
    try:
        os.set_blocking(child.stdin.fileno(), False)
        os.set_blocking(child.stdout.fileno(), False)
        selector.register(child.stdin, selectors.EVENT_WRITE)
        selector.register(child.stdout, selectors.EVENT_READ)
        data = bytearray()
        total = frame = sent = 0
        reading = True
        while reading:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError('E_SANDBOX_TIMEOUT')
            for key, _ in selector.select(remaining):
                if key.fileobj is child.stdin:
                    try:
                        sent += os.write(child.stdin.fileno(), raw[sent:])
                    except BlockingIOError:
                        continue
                    except BrokenPipeError:
                        sent = len(raw)
                    if sent == len(raw):
                        selector.unregister(child.stdin)
                        child.stdin.close()
                else:
                    try:
                        block = os.read(child.stdout.fileno(), 8192)
                    except BlockingIOError:
                        continue
                    if not block:
                        selector.unregister(child.stdout)
                        reading = False
                        break
                    total += len(block)
                    if not STREAM_MODE and total > 65536:
                        raise ValueError('E_SANDBOX_OUTPUT')
                    if STREAM_MODE:
                        for byte in block:
                            frame = 0 if byte == 10 else frame + 1
                            if frame > 65536:
                                raise ValueError('E_SANDBOX_OUTPUT')
                        _forward(block, deadline)
                    else:
                        data.extend(block)
        try:
            status = child.wait(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            raise ValueError('E_SANDBOX_TIMEOUT') from None
        if time.monotonic() > deadline:
            raise ValueError('E_SANDBOX_TIMEOUT')
        if status != 0 or (STREAM_MODE and frame):
            raise ValueError('E_SANDBOX_REMOTE')
        if STREAM_MODE:
            return
        value = json.loads(data)
        if not isinstance(value, dict) or not isinstance(value.get('ok'), bool):
            raise ValueError('E_SANDBOX_OUTPUT')
        print(json.dumps(value, separators=(',', ':')))
    finally:
        selector.close()
        if child.poll() is None:
            child.kill()
            child.wait(timeout=5)

def main():
    global STREAM_MODE
    raw = sys.stdin.buffer.read(8193)
    if len(raw) > 8192:
        raise ValueError('E_SANDBOX_REQUEST')
    request = json.loads(raw)
    if not isinstance(request, dict):
        raise ValueError('E_SANDBOX_REQUEST')
    STREAM_MODE = request.get('operation') == 'streamArtifact'
    if os.environ.get('HARMONY_SANDBOX_TRANSPORT') == 'local-helper':
        return _local(request)
    client = connect()
    remote_source = None
    sftp = None
    try:
        if request.get('operation') in ('inspectLocalSource', 'buildLocalSource', 'buildRetainedLocalSource'):
            archive = request.get('archive')
            if not isinstance(archive, dict) or set(archive) != {'path', 'sha256', 'bytes'}:
                raise ValueError('E_SANDBOX_REQUEST')
            source = archive['path']
            if (not isinstance(source, str) or posixpath.dirname(source) != LOCAL_SOURCE_ROOT or
                    len(posixpath.basename(source)) != 68 or not source.endswith('.tar') or
                    any(c not in '0123456789abcdef' for c in posixpath.basename(source)[:-4]) or
                    not isinstance(archive['bytes'], int) or not 1024 <= archive['bytes'] <= 64 * 1024 * 1024 or
                    not isinstance(archive['sha256'], str) or len(archive['sha256']) != 64 or
                    any(c not in '0123456789abcdef' for c in archive['sha256'])):
                raise ValueError('E_SANDBOX_REQUEST')
            current = '/'
            for component in LOCAL_SOURCE_ROOT.strip('/').split('/'):
                current = posixpath.join(current, component)
                info = os.lstat(current)
                if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
                    raise ValueError('E_SANDBOX_SOURCE')
            info = os.lstat(source)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size != archive['bytes']:
                raise ValueError('E_SANDBOX_SOURCE')
            fd = os.open(source, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
            try:
                opened = os.fstat(fd)
                if opened.st_dev != info.st_dev or opened.st_ino != info.st_ino or opened.st_size != info.st_size:
                    raise ValueError('E_SANDBOX_SOURCE')
                sftp = client.open_sftp()
                remote_dir = sftp.lstat(REMOTE_SOURCE_ROOT)
                if not stat.S_ISDIR(remote_dir.st_mode) or remote_dir.st_mode & 0o077:
                    raise ValueError('E_SANDBOX_SOURCE')
                remote_path = REMOTE_SOURCE_ROOT + '/' + posixpath.basename(source)
                digest = hashlib.sha256()
                with os.fdopen(fd, 'rb', closefd=False) as inp, sftp.open(remote_path, 'wx') as out:
                    remote_source = remote_path
                    sftp.chmod(remote_path, 0o600)
                    while True:
                        block = inp.read(1024 * 1024)
                        if not block:
                            break
                        digest.update(block)
                        out.write(block)
                after = os.fstat(fd)
                if after.st_size != info.st_size or after.st_mtime_ns != info.st_mtime_ns or digest.hexdigest() != archive['sha256']:
                    raise ValueError('E_SANDBOX_SOURCE')
            finally:
                os.close(fd)
            request = dict(request, archive=dict(archive, path=remote_source))
        stdin, stdout, stderr = client.exec_command(COMMAND, timeout=740)
        stdin.write(json.dumps(request, separators=(',', ':')))
        stdin.channel.shutdown_write()
        channel = stdout.channel
        deadline = time.monotonic() + 740
        data = bytearray()
        total = 0
        frame_bytes = 0
        while True:
            if channel.recv_ready():
                block = channel.recv(8192)
                if STREAM_MODE:
                    total += len(block)
                    pieces = block.split(b'\n')
                    for index, piece in enumerate(pieces):
                        frame_bytes += len(piece)
                        if frame_bytes > 65536:
                            raise ValueError('E_SANDBOX_OUTPUT')
                        if index < len(pieces) - 1:
                            frame_bytes = 0
                    sys.stdout.buffer.write(block)
                    sys.stdout.buffer.flush()
                else:
                    data.extend(block)
                    if len(data) > 65536:
                        raise ValueError('E_SANDBOX_OUTPUT')
            if channel.recv_stderr_ready():
                channel.recv_stderr(8192)  # Never surface remote logs.
            if channel.exit_status_ready() and not channel.recv_ready():
                break
            if time.monotonic() > deadline:
                raise ValueError('E_SANDBOX_TIMEOUT')
            time.sleep(.05)
        if channel.recv_exit_status() != 0:
            raise ValueError('E_SANDBOX_REMOTE')
        if STREAM_MODE:
            if frame_bytes:
                raise ValueError('E_SANDBOX_OUTPUT')
            return
        value = json.loads(data)
        if not isinstance(value, dict) or not isinstance(value.get('ok'), bool):
            raise ValueError('E_SANDBOX_OUTPUT')
        print(json.dumps(value, separators=(',', ':')))
    finally:
        if remote_source and sftp:
            try:
                sftp.remove(remote_source)
            except OSError:
                pass
        if sftp:
            sftp.close()
        client.close()

if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        if STREAM_MODE:
            sys.exit(1)
        code = str(exc).split(':', 1)[0]
        if not code.startswith('E_') or not code.replace('_', '').isalnum() or len(code) > 62:
            code = 'E_SANDBOX_REMOTE'
        print(json.dumps({'ok': False, 'code': code}))
