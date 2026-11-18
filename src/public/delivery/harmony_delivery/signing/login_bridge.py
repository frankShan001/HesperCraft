"""One active, short-lived bridge for the official DevEco CLI browser login.

The CLI creates the authorization URL and owns its loopback callback. This
module only captures that URL and forwards a validated callback to that same
loopback listener. It never generates signing material.
"""
import http.client
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import stat
import subprocess
import sys
import time
import uuid
from urllib.parse import parse_qs, urlencode, urlsplit

from .deveco import ANSI, CLI_NOTICE, CLI_VERSION, DOCS_NOTICE, SigningService, cli_toolchain_env
from ..sdk_layout import sdk_layout


AUTH_HOST = 'cn.devecostudio.huawei.com'
AUTH_PATH = '/console/DevEcoIDE/apply'
APP_ID = '1009'
SESSION_SECONDS = 600
MAX_MESSAGE = 16384
SAFE_STATES = frozenset({'starting', 'pending', 'processing', 'logged_in', 'failed', 'cancelled', 'expired'})
ACTIVE_FILES = frozenset({'intent.json', 'intent.json.tmp', 'owner.json', 'owner.json.tmp',
                          'bridge.sock', 'xdg-open',
                          'official-url', 'official-url.tmp'})


class BridgeError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def _error(code):
    return BridgeError(code)


def _session_id(value):
    try:
        parsed = uuid.UUID(value)
        if parsed.version != 4 or str(parsed) != value:
            raise ValueError()
        return value
    except (TypeError, ValueError, AttributeError):
        raise _error('E_AUTH_SESSION_ID') from None


def _expires_at(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat().replace('+00:00', 'Z')


def _boot_id():
    try:
        value = Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip()
        return str(uuid.UUID(value))
    except (OSError, ValueError):
        raise _error('E_AUTH_SESSION_STATE') from None


def _proc_identity(pid):
    try:
        raw = (Path('/proc') / str(pid) / 'stat').read_text(encoding='utf-8', errors='replace')
        fields = raw[raw.rfind(')') + 2:].split()
        return {'state': fields[0], 'pgrp': int(fields[2]), 'start': int(fields[19])}
    except FileNotFoundError:
        return None
    except (OSError, ValueError, IndexError):
        raise _error('E_AUTH_SESSION_STATE') from None


def _same_process(pid, start, boot):
    if boot != _boot_id():
        return False
    info = _proc_identity(pid)
    return bool(info and info['start'] == start and info['state'] != 'Z')


def _group_busy(pgrp, boot):
    if boot != _boot_id():
        return False
    try:
        for entry in Path('/proc').iterdir():
            if entry.name.isdecimal():
                info = _proc_identity(int(entry.name))
                if info and info['pgrp'] == pgrp and info['state'] != 'Z':
                    return True
    except OSError:
        raise _error('E_AUTH_SESSION_STATE') from None
    return False


def _read_marker(path):
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1 or info.st_size > 2048:
            raise _error('E_AUTH_SESSION_STATE')
        value = json.loads(path.read_text(encoding='utf-8'))
        if (not isinstance(value, dict) or value.get('id') != _session_id(value.get('id')) or
                not re.fullmatch(r'[a-f0-9]{64}', value.get('nonce', '')) or
                not isinstance(value.get('pid'), int) or value['pid'] < 1 or
                not isinstance(value.get('start'), int) or value['start'] < 1 or
                not isinstance(value.get('boot'), str) or not isinstance(value.get('expiresAt'), str)):
            raise _error('E_AUTH_SESSION_STATE')
        return value
    except FileNotFoundError:
        return None
    except (OSError, ValueError, TypeError, json.JSONDecodeError, BridgeError):
        raise _error('E_AUTH_SESSION_STATE') from None


def _write_marker(path, value, *, replace=False):
    if not replace and path.exists():
        raise _error('E_AUTH_SESSION_STATE')
    target = path.with_name(path.name + '.tmp')
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(target, flags, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, separators=(',', ':'))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(target, path)
    except Exception:
        try:
            target.unlink()
        except OSError:
            pass
        raise


@contextmanager
def _state_lock(state_dir):
    import fcntl
    path = state_dir / 'recovery.lock'
    fd = os.open(path, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1:
            raise _error('E_AUTH_SESSION_STATE')
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def _private_directory(path):
    path = Path(path)
    if not path.is_absolute() or path.is_symlink():
        raise _error('E_AUTH_BRIDGE_PATH')
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise _error('E_AUTH_BRIDGE_PATH')
    return path


def _parse_official_url(value):
    if not isinstance(value, str) or len(value) > 2048 or any(ord(c) < 33 for c in value):
        raise _error('E_AUTH_URL')
    url = urlsplit(value)
    if (url.scheme != 'https' or url.hostname != AUTH_HOST or url.port is not None or
            url.username or url.password or url.path != AUTH_PATH or url.fragment):
        raise _error('E_AUTH_URL')
    query = parse_qs(url.query, strict_parsing=True, keep_blank_values=True)
    if set(query) != {'port', 'appid', 'code'} or any(len(values) != 1 for values in query.values()):
        raise _error('E_AUTH_URL')
    port_text, appid, code = query['port'][0], query['appid'][0], query['code'][0]
    if (not port_text.isascii() or not port_text.isdecimal() or not 1 <= int(port_text) <= 65535 or
            appid != APP_ID or not re.fullmatch(r'[a-f0-9]{32}', code)):
        raise _error('E_AUTH_URL')
    return {'authUrl': value, 'port': int(port_text), 'code': code}


def _validate_callback(data, expected_code):
    if not isinstance(data, dict) or set(data) != {'code', 'tempToken', 'siteId'}:
        raise _error('E_AUTH_CALLBACK')
    code, token, site_id = data['code'], data['tempToken'], data['siteId']
    if (not isinstance(code, str) or not secrets.compare_digest(code, expected_code) or
            site_id != '1' or not isinstance(token, str) or not 1 <= len(token) <= 8192 or
            any(ord(c) < 33 or ord(c) > 126 for c in token)):
        raise _error('E_AUTH_CALLBACK')
    return urlencode({'code': code, 'tempToken': token, 'siteId': site_id}).encode('ascii')


def _validate_quit(data, expected_code):
    if not isinstance(data, dict) or set(data) != {'code', 'quit'}:
        raise _error('E_AUTH_CALLBACK')
    code, quit_value = data['code'], data['quit']
    if (not isinstance(code, str) or not secrets.compare_digest(code, expected_code) or
            quit_value not in ('true', 'access_denied', 'quit')):
        raise _error('E_AUTH_CALLBACK')


def _forward_callback(port, data, code):
    body = _validate_callback(data, code)
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        connection.request('POST', '/callback', body,
                           {'Host': f'127.0.0.1:{port}', 'Content-Type': 'application/x-www-form-urlencoded'})
        response = connection.getresponse()
        response.read(1024)
        if response.status != 302:
            raise _error('E_AUTH_CALLBACK_REJECTED')
    except (OSError, http.client.HTTPException):
        raise _error('E_AUTH_CALLBACK_REJECTED') from None
    finally:
        connection.close()


def _request(sock_path, payload):
    client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    client.settimeout(1)
    try:
        client.connect(str(sock_path))
        client.sendall(json.dumps(payload, separators=(',', ':')).encode('utf-8') + b'\n')
        data = bytearray()
        deadline = time.monotonic() + 11
        while b'\n' not in data:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise _error('E_AUTH_BRIDGE_IO')
            client.settimeout(remaining)
            chunk = client.recv(4096)
            if not chunk or len(data) + len(chunk) > MAX_MESSAGE:
                raise _error('E_AUTH_BRIDGE_IO')
            data.extend(chunk)
        answer = json.loads(bytes(data).split(b'\n', 1)[0])
        if not isinstance(answer, dict) or answer.get('status') not in SAFE_STATES and answer.get('status') != 'accepted':
            raise _error('E_AUTH_BRIDGE_IO')
        return answer
    except (OSError, ValueError, json.JSONDecodeError):
        raise _error('E_AUTH_BRIDGE_IO') from None
    finally:
        client.close()


class LoginBridge:
    def __init__(self, state_dir, deveco_home, package_root, foreman_home, node, *, java_home=None, python=None):
        self.state_dir = Path(state_dir)
        self.deveco_home = Path(deveco_home)
        self.package_root = Path(package_root)
        self.foreman_home = Path(foreman_home)
        self.node = Path(node)
        self.java_home = Path(java_home) if java_home else None
        self.python = str(python or sys.executable)

    @property
    def _active(self):
        return self.state_dir / 'active'

    @property
    def _socket(self):
        return self._active / 'bridge.sock'

    def _check_tools(self):
        if os.name != 'posix' or any(not p.is_absolute() for p in
            (self.deveco_home, self.package_root, self.foreman_home, self.node)):
            raise _error('E_AUTH_BRIDGE_CONFIG')
        if not self.foreman_home.is_dir() or not self.node.is_file():
            raise _error('E_AUTH_BRIDGE_CONFIG')
        if self.java_home and (not self.java_home.is_absolute() or not (self.java_home / 'bin/java').is_file()):
            raise _error('E_AUTH_BRIDGE_CONFIG')
        service = SigningService(self.foreman_home, self.deveco_home,
                                 package_root=self.package_root, node=str(self.node))
        try:
            cli = service._tool()
            common = self.package_root.parent / 'deveco-cli-common'
            manifest = json.loads((common / 'package.json').read_text(encoding='utf-8'))
            if (manifest.get('name') != '@deveco/deveco-cli-common' or
                    manifest.get('version') != CLI_VERSION or not (common / 'dist/cli.js').is_file()):
                raise ValueError('implementation')
        except Exception:
            raise _error('E_AUTH_BRIDGE_TOOL') from None
        return cli

    def _recover_stale_locked(self):
        try:
            info = self._active.lstat()
        except FileNotFoundError:
            return False
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise _error('E_AUTH_SESSION_STATE')
        intent = _read_marker(self._active / 'intent.json')
        owner = _read_marker(self._active / 'owner.json')
        if intent and owner and (intent['id'] != owner['id'] or intent['nonce'] != owner['nonce'] or
                                 intent['boot'] != owner['boot']):
            raise _error('E_AUTH_SESSION_STATE')
        if owner:
            if _same_process(owner['pid'], owner['start'], owner['boot']):
                return False
            cli_pid, cli_start = owner.get('cliPid'), owner.get('cliStart')
            if (cli_pid is None) != (cli_start is None):
                raise _error('E_AUTH_SESSION_STATE')
            if cli_pid is not None:
                if (not isinstance(cli_pid, int) or cli_pid < 1 or not isinstance(cli_start, int) or cli_start < 1):
                    raise _error('E_AUTH_SESSION_STATE')
                if (_same_process(cli_pid, cli_start, owner['boot']) or
                        _group_busy(cli_pid, owner['boot'])):
                    raise _error('E_AUTH_SESSION_RESIDUAL')
        elif intent:
            if _same_process(intent['pid'], intent['start'], intent['boot']):
                return False
            if time.time() - info.st_mtime < 5:
                return False
        elif time.time() - info.st_mtime < 5:
            return False
        try:
            entries = list(self._active.iterdir())
        except FileNotFoundError:
            return False
        for entry in entries:
            item = entry.lstat()
            if (entry.name not in ACTIVE_FILES or item.st_uid != os.getuid() or item.st_nlink != 1 or
                    item.st_mode & 0o077 or not (stat.S_ISREG(item.st_mode) or stat.S_ISSOCK(item.st_mode))):
                raise _error('E_AUTH_SESSION_STATE')
        if owner or intent:
            previous = owner or intent
            try:
                self._last(previous['id'])
            except BridgeError as error:
                if error.code != 'E_AUTH_SESSION_MISSING':
                    raise
                _write_marker(self.state_dir / 'last.json',
                              {'id': previous['id'], 'status': 'failed', 'expiresAt': previous['expiresAt']},
                              replace=True)
        for entry in entries:
            try:
                entry.unlink()
            except FileNotFoundError:
                pass
        try:
            self._active.rmdir()
        except FileNotFoundError:
            pass
        return True

    def _recover_stale(self):
        with _state_lock(self.state_dir):
            return self._recover_stale_locked()

    def start(self, session_id):
        session_id = _session_id(session_id)
        _private_directory(self.state_dir)
        cli = self._check_tools()
        with _state_lock(self.state_dir):
            self._recover_stale_locked()
            try:
                self._active.mkdir(mode=0o700)
            except FileExistsError:
                raise _error('E_AUTH_SESSION_ACTIVE') from None
            except OSError:
                raise _error('E_AUTH_BRIDGE_PATH') from None
            nonce = secrets.token_hex(32)
            boot = _boot_id()
            current = _proc_identity(os.getpid())
            expires = _expires_at(time.time() + SESSION_SECONDS)
            _write_marker(self._active / 'intent.json',
                          {'id': session_id, 'nonce': nonce, 'boot': boot, 'pid': os.getpid(),
                           'start': current['start'], 'expiresAt': expires})
            args = [self.python, '-m', 'harmony_delivery.signing.login_bridge', '--worker',
                    str(self._active), str(cli), str(self.node), str(self.deveco_home),
                    str(self.foreman_home), str(self.java_home or ''), session_id]
            try:
                self._worker_process = subprocess.Popen(args, cwd=str(Path(__file__).resolve().parents[2]),
                                                        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                                        stderr=subprocess.DEVNULL, close_fds=True,
                                                        start_new_session=True)
                identity = _proc_identity(self._worker_process.pid)
                if not identity or identity['state'] == 'Z':
                    raise _error('E_AUTH_BRIDGE_START')
                _write_marker(self._active / 'owner.json',
                              {'id': session_id, 'nonce': nonce, 'boot': boot,
                               'pid': self._worker_process.pid, 'start': identity['start'],
                               'expiresAt': expires})
                self._worker_process.stdin.write((nonce + '\n').encode('ascii'))
                self._worker_process.stdin.close()
            except (OSError, BridgeError):
                if hasattr(self, '_worker_process'):
                    try:
                        self._worker_process.stdin.close()
                    except OSError:
                        pass
                raise _error('E_AUTH_BRIDGE_START') from None
        try:
            deadline = time.monotonic() + 10
            latest = None
            while time.monotonic() < deadline:
                if self._socket.exists():
                    try:
                        answer = _request(self._socket, {'op': 'start', 'id': session_id})
                        latest = answer
                        if answer['status'] != 'starting':
                            return answer
                    except BridgeError:
                        pass
                if not self._active.exists():
                    try:
                        return self._last(session_id)
                    except BridgeError:
                        pass
                time.sleep(0.1)
            if latest:
                return latest
            raise _error('E_AUTH_BRIDGE_START')
        except OSError:
            raise _error('E_AUTH_BRIDGE_START') from None

    def status(self, session_id):
        session_id = _session_id(session_id)
        _private_directory(self.state_dir)
        if not self._active.exists():
            return self._last(session_id)
        try:
            return _request(self._socket, {'op': 'status', 'id': session_id})
        except BridgeError as error:
            if error.code == 'E_AUTH_BRIDGE_IO':
                try:
                    if self._recover_stale():
                        return self._last(session_id)
                except BridgeError as recovery_error:
                    try:
                        return self._last(session_id)
                    except BridgeError:
                        raise recovery_error
                try:
                    return self._last(session_id)
                except BridgeError:
                    pass
            raise

    def cancel(self, session_id):
        session_id = _session_id(session_id)
        _private_directory(self.state_dir)
        if not self._active.exists():
            return self._last(session_id)
        try:
            return _request(self._socket, {'op': 'cancel', 'id': session_id})
        except BridgeError as error:
            if error.code == 'E_AUTH_BRIDGE_IO':
                try:
                    if self._recover_stale():
                        return self._last(session_id)
                except BridgeError as recovery_error:
                    try:
                        return self._last(session_id)
                    except BridgeError:
                        raise recovery_error
                try:
                    return self._last(session_id)
                except BridgeError:
                    pass
            raise

    def callback(self, session_id, data):
        session_id = _session_id(session_id)
        _private_directory(self.state_dir)
        if not self._active.exists():
            raise _error('E_AUTH_SESSION_MISSING')
        return _request(self._socket, {'op': 'callback', 'id': session_id, 'data': data})

    def _last(self, session_id):
        receipt = self.state_dir / 'last.json'
        try:
            info = receipt.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise _error('E_AUTH_BRIDGE_PATH')
            data = json.loads(receipt.read_text(encoding='utf-8'))
            if data.get('id') == session_id and data.get('status') in SAFE_STATES:
                return data
        except FileNotFoundError:
            pass
        raise _error('E_AUTH_SESSION_MISSING')

    def account(self):
        cli = self._check_tools()
        return {'cliInstalled': True,
                'account': _official_account(self.node, cli,
                                             _cli_environment(self.foreman_home, self.node,
                                                              self.deveco_home, self.java_home),
                                             self.foreman_home)}


def _write_shim(active, python):
    shim = active / 'xdg-open'
    capture = active / 'official-url'
    temporary = active / 'official-url.tmp'
    script = (f'#!{python}\n'
              'import os,sys\n'
              'if len(sys.argv)!=2: sys.exit(2)\n'
              f'fd=os.open({str(temporary)!r},os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)\n'
              'try:\n'
              ' data=sys.argv[1].encode("utf-8")\n'
              ' if len(data)>2048: sys.exit(2)\n'
              ' os.write(fd,data);os.fsync(fd)\n'
              'finally: os.close(fd)\n')
    script += f'os.replace({str(temporary)!r},{str(capture)!r})\n'
    shim.write_text(script, encoding='utf-8')
    shim.chmod(0o700)
    return capture, shim


def _read_message(connection):
    connection.settimeout(2)
    data = bytearray()
    while b'\n' not in data:
        chunk = connection.recv(4096)
        if not chunk or len(data) + len(chunk) > MAX_MESSAGE:
            raise _error('E_AUTH_BRIDGE_IO')
        data.extend(chunk)
    return json.loads(bytes(data).split(b'\n', 1)[0])


def _stop_owned(child):
    if child and child.poll() is None:
        try:
            os.killpg(child.pid, signal.SIGTERM)
            child.wait(timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except OSError:
                pass


def _cli_environment(home, node, deveco_home, java_home=None, shim=None):
    parts = [str(node.parent), str(java_home / 'bin') if java_home else '/usr/bin', '/usr/bin', '/bin']
    if shim:
        parts.insert(0, str(shim))
    env = {'HOME': str(home), 'PATH': os.pathsep.join(parts),
           'PYTHONPATH': str(Path(__file__).resolve().parents[2]), 'PYTHONDONTWRITEBYTECODE': '1'}
    layout = sdk_layout(deveco_home, required=('hvigor', 'sign'))
    return cli_toolchain_env(deveco_home, layout, inherited=env, java_home=java_home)


def _official_account(node, cli, env, home):
    child = None
    try:
        child = subprocess.Popen([str(node), str(cli), 'auth', 'status'], cwd=str(home), env=env,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 close_fds=True, start_new_session=True)
        stdout, _ = child.communicate(timeout=8)
        if len(stdout) > 65536 or child.returncode != 0:
            return 'unknown'
        output = ANSI.sub('', stdout.decode('utf-8', 'replace').strip()).replace('\r\n', '\n')
        status, separator, notices = output.partition('\n\n')
        if separator:
            lines = notices.split('\n')
            valid = ((len(lines) == 1 and (CLI_NOTICE.fullmatch(lines[0]) or DOCS_NOTICE.fullmatch(lines[0]))) or
                     (len(lines) == 2 and CLI_NOTICE.fullmatch(lines[0]) and DOCS_NOTICE.fullmatch(lines[1])))
            if not valid:
                return 'unknown'
        if status == 'Not logged in':
            return 'logged_out'
        if re.fullmatch(r'Current user: [^\r\n\x00-\x1f]{1,256}', status):
            return 'logged_in'
        return 'unknown'
    except subprocess.TimeoutExpired:
        if child:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                child.communicate(timeout=1)
            except subprocess.TimeoutExpired:
                pass
        return 'unknown'
    except OSError:
        return 'unknown'


def _official_status(node, cli, env, home):
    return _official_account(node, cli, env, home) == 'logged_in'


def _await_owner(active, session_id):
    grant = sys.stdin.buffer.readline(66)
    owner = _read_marker(active / 'owner.json')
    intent = _read_marker(active / 'intent.json')
    info = _proc_identity(os.getpid())
    if (not owner or not intent or not info or owner['id'] != session_id or
            owner['id'] != intent['id'] or owner['nonce'] != intent['nonce'] or
            owner['boot'] != intent['boot'] or owner['boot'] != _boot_id() or
            owner['pid'] != os.getpid() or owner['start'] != info['start'] or
            grant != (owner['nonce'] + '\n').encode('ascii')):
        raise _error('E_AUTH_SESSION_STATE')
    return owner


def _cli_child(node, cli):
    if sys.stdin.buffer.readline(4) != b'go\n':
        return
    os.execv(str(node), [str(node), str(cli), 'auth', 'login', '--no-prompt'])


def _worker(active, cli, node, deveco_home, home, java_home, session_id):
    active = Path(active)
    session_id = _session_id(session_id)
    owner = _await_owner(active, session_id)
    _private_directory(active)
    capture, shim = _write_shim(active, sys.executable)
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.bind(str(active / 'bridge.sock'))
    os.chmod(active / 'bridge.sock', 0o600)
    sock.listen(4)
    sock.settimeout(0.2)
    env = _cli_environment(home, node, deveco_home, Path(java_home) if java_home else None, shim=active)
    child = None
    state = 'starting'
    code = None
    port = None
    url = None
    deadline = time.monotonic() + SESSION_SECONDS
    expires = _expires_at(time.time() + SESSION_SECONDS)
    try:
        child = subprocess.Popen([sys.executable, '-m', 'harmony_delivery.signing.login_bridge',
                                  '--cli-child', str(node), str(cli)],
                                 cwd=str(home), env=env, stdin=subprocess.PIPE,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 close_fds=True, start_new_session=True)
        cli_identity = _proc_identity(child.pid)
        if not cli_identity or cli_identity['state'] == 'Z':
            raise _error('E_AUTH_BRIDGE_START')
        _write_marker(active / 'owner.json',
                      {**owner, 'cliPid': child.pid, 'cliStart': cli_identity['start']},
                      replace=True)
        child.stdin.write(b'go\n')
        child.stdin.close()
        while time.monotonic() < deadline:
            if capture.exists() and state == 'starting':
                raw = capture.read_text(encoding='utf-8')
                capture.unlink()
                parsed = _parse_official_url(raw)
                url, port, code = parsed['authUrl'], parsed['port'], parsed['code']
                time.sleep(0.3)
                state = 'pending'
            if child.poll() is not None:
                state = 'logged_in' if child.returncode == 0 and _official_status(node, cli, env, home) else 'failed'
                break
            try:
                connection, _ = sock.accept()
            except socket.timeout:
                continue
            with connection:
                try:
                    request = _read_message(connection)
                    op = request.get('op') if isinstance(request, dict) else None
                    if not isinstance(request, dict) or request.get('id') != session_id:
                        raise _error('E_AUTH_SESSION_ID')
                    if op == 'start':
                        answer = {'id': session_id, 'status': state, 'expiresAt': expires}
                        if state == 'pending':
                            answer.update({'authUrl': url, 'port': port})
                    elif op == 'status':
                        answer = {'id': session_id, 'status': state, 'expiresAt': expires}
                        if state == 'pending':
                            answer.update({'authUrl': url, 'port': port})
                    elif op == 'cancel':
                        state = 'cancelled'
                        answer = {'id': session_id, 'status': state, 'expiresAt': expires}
                    elif op == 'callback' and state == 'pending':
                        try:
                            data = request.get('data')
                            if isinstance(data, dict) and 'quit' in data:
                                _validate_quit(data, code)
                                state = 'cancelled'
                                answer = {'id': session_id, 'status': state, 'expiresAt': expires}
                            else:
                                state = 'processing'
                                _forward_callback(port, data, code)
                                answer = {'id': session_id, 'status': 'accepted', 'expiresAt': expires}
                        except BridgeError:
                            state = 'failed'
                            raise
                    else:
                        answer = {'status': 'failed', 'code': 'E_AUTH_BRIDGE_REQUEST'}
                except (BridgeError, ValueError, json.JSONDecodeError) as error:
                    answer = {'status': 'failed', 'code': error.code if isinstance(error, BridgeError) else 'E_AUTH_BRIDGE_REQUEST'}
                connection.sendall(json.dumps(answer, separators=(',', ':')).encode('utf-8') + b'\n')
            if state in {'cancelled', 'failed'}:
                break
        else:
            state = 'expired'
        if state != 'logged_in':
            _stop_owned(child)
    finally:
        url = code = None
        _stop_owned(child)
        if state not in SAFE_STATES or state in {'starting', 'pending', 'processing'}:
            state = 'failed'
        receipt = active.parent / 'last.json'
        temporary = active.parent / ('last-' + secrets.token_hex(8) + '.tmp')
        try:
            with temporary.open('x', encoding='utf-8') as stream:
                os.chmod(temporary, 0o600)
                json.dump({'id': session_id, 'status': state, 'expiresAt': expires}, stream,
                          separators=(',', ':'))
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, receipt)
        except OSError:
            try:
                temporary.unlink()
            except OSError:
                pass
        sock.close()
        for name in ACTIVE_FILES:
            try:
                (active / name).unlink()
            except FileNotFoundError:
                pass
        active.rmdir()


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, _message):
        raise _error('E_AUTH_BRIDGE_CONFIG')


def main(argv=None):
    parser = _JsonArgumentParser(prog='harmony-signing-login-bridge')
    parser.add_argument('--state-dir', required=True)
    parser.add_argument('--deveco-home', required=True)
    parser.add_argument('--package-root', required=True)
    parser.add_argument('--home', required=True)
    parser.add_argument('--node', required=True)
    parser.add_argument('--java-home')
    try:
        args = parser.parse_args(argv)
        raw = sys.stdin.buffer.read(MAX_MESSAGE + 1)
        if len(raw) > MAX_MESSAGE:
            raise _error('E_AUTH_BRIDGE_REQUEST')
        request = json.loads(raw)
        if not isinstance(request, dict) or request.get('op') not in {'start', 'status', 'cancel', 'callback', 'account'}:
            raise _error('E_AUTH_BRIDGE_REQUEST')
        op = request['op']
        expected = {'op'} if op == 'account' else ({'op', 'id', 'callback'} if op == 'callback' else {'op', 'id'})
        if set(request) != expected:
            raise _error('E_AUTH_BRIDGE_REQUEST')
        bridge = LoginBridge(args.state_dir, args.deveco_home, args.package_root, args.home,
                             args.node, java_home=args.java_home)
        if op == 'account':
            answer = {'ok': True, 'data': bridge.account()}
        else:
            session_id = _session_id(request['id'])
            if op == 'start':
                result = bridge.start(session_id)
            elif op == 'status':
                result = bridge.status(session_id)
            elif op == 'cancel':
                result = bridge.cancel(session_id)
            else:
                result = bridge.callback(session_id, request['callback'])
            if result.get('code'):
                raise _error(result['code'])
            public_state = {'pending': 'waiting', 'processing': 'starting', 'accepted': 'starting',
                            'logged_in': 'authorized'}.get(result['status'], result['status'])
            data = {'id': session_id, 'state': public_state}
            for source, target in (('authUrl', 'authorizationUrl'), ('port', 'port'), ('expiresAt', 'expiresAt')):
                if source in result:
                    data[target] = result[source]
            answer = {'ok': True, 'data': data}
    except (BridgeError, KeyError, ValueError, TypeError, json.JSONDecodeError) as error:
        answer = {'ok': False, 'error': {'code': error.code if isinstance(error, BridgeError) else 'E_AUTH_BRIDGE_REQUEST'}}
    print(json.dumps(answer, separators=(',', ':')))
    return 0 if answer['ok'] else 1


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--cli-child':
        _cli_child(Path(sys.argv[2]), Path(sys.argv[3]))
    elif len(sys.argv) == 9 and sys.argv[1] == '--worker':
        _worker(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]), Path(sys.argv[5]),
                Path(sys.argv[6]), sys.argv[7] or None, sys.argv[8])
    else:
        raise SystemExit(main())
