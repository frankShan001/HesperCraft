"""SSH connection adapter; called only by explicit delivery commands."""
import base64
import hashlib
import os
from pathlib import Path
import re
import secrets
import stat

from .config import load_config


def host_key_fingerprint(key):
    digest = hashlib.sha256(key.asbytes()).digest()
    return 'SHA256:' + base64.b64encode(digest).decode('ascii').rstrip('=')


def host_key_name(host, port):
    return host if port == 22 else '[%s]:%s' % (host, port)


def verify_known_host_pin(host_keys, host, expected_fingerprint):
    if not expected_fingerprint:
        return
    known = host_keys.lookup(host)
    if known and any(host_key_fingerprint(key) != expected_fingerprint for key in known.values()):
        raise ValueError('E_SSH_HOSTKEY_PIN: known_hosts 中存在与配置指纹不一致的密钥')


def _ensure_private_path(path):
    path = Path(path).expanduser().absolute()
    if any(item.is_symlink() for item in (path, *path.parents)):
        raise ValueError('E_SSH_KNOWN_HOSTS: known_hosts 路径不能经过符号链接')
    parent = path.parent
    parent_existed = parent.exists()
    parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if os.name != 'nt' and not parent_existed:
        try:
            os.chmod(parent, 0o700)
        except OSError:
            raise ValueError('E_SSH_KNOWN_HOSTS: 无法保护 known_hosts 目录') from None
    if path.exists():
        if not stat.S_ISREG(path.lstat().st_mode):
            raise ValueError('E_SSH_KNOWN_HOSTS: known_hosts 必须是普通文件')
        try:
            os.chmod(path, 0o600)
        except OSError:
            raise ValueError('E_SSH_KNOWN_HOSTS: 无法保护 known_hosts 文件') from None
    return path


def _store_tofu_key(path, host, key, paramiko):
    path = _ensure_private_path(path)
    lock = Path(str(path) + '.lock')
    try:
        descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise ValueError('E_SSH_KNOWN_HOSTS_BUSY: known_hosts 正在更新，请检查锁文件') from None
    except OSError:
        raise ValueError('E_SSH_KNOWN_HOSTS: 无法安全锁定 known_hosts') from None
    temporary = None
    try:
        os.close(descriptor)
        hosts = paramiko.HostKeys()
        if path.exists():
            if path.is_symlink() or not stat.S_ISREG(path.lstat().st_mode):
                raise ValueError('E_SSH_KNOWN_HOSTS: known_hosts 类型已变化')
            hosts.load(str(path))
        known = hosts.lookup(host)
        if known:
            existing = known.get(key.get_name())
            if existing is None or existing.asbytes() != key.asbytes():
                raise ValueError('E_SSH_HOSTKEY_CHANGED: SSH 主机密钥与已记录密钥不一致')
        else:
            hosts.add(host, key.get_name(), key)
        temporary = path.with_name('.' + path.name + '.' + secrets.token_hex(8) + '.tmp')
        hosts.save(str(temporary))
        os.chmod(temporary, 0o600)
        with temporary.open('rb+') as stream:
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        temporary = None
    except ValueError:
        raise
    except Exception:
        raise ValueError('E_SSH_KNOWN_HOSTS: 无法保存首次 SSH 主机密钥') from None
    finally:
        if temporary is not None:
            try:
                temporary.unlink()
            except OSError:
                pass
        try:
            lock.unlink()
        except OSError:
            pass


class TOFUHostKeyPolicy:
    """Persist one first-seen host key; later key changes fail through Paramiko's RejectPolicy."""
    def __init__(self, path, expected_fingerprint, host, paramiko):
        self.path = path
        self.expected_fingerprint = expected_fingerprint
        self.host = host
        self.paramiko = paramiko

    def missing_host_key(self, client, hostname, key):
        if self.expected_fingerprint and host_key_fingerprint(key) != self.expected_fingerprint:
            raise ValueError('E_SSH_HOSTKEY_PIN: SSH 主机密钥与配置指纹不一致')
        _store_tofu_key(self.path, self.host, key, self.paramiko)
        client.get_host_keys().add(self.host, key.get_name(), key)


def connect():
    config = load_config()
    if not config.get('SERVER_HOST') or not config.get('SERVER_PW'):
        raise ValueError('E_CONFIG_SSH: 请在 local/config/factory.env 配置 SERVER_HOST / SERVER_USER / SERVER_PW 后重试')
    import paramiko
    client = paramiko.SSHClient()
    try:
        port = int(config.get('SERVER_PORT', '22'))
        if not 1 <= port <= 65535:
            raise ValueError('E_CONFIG_SSH: SERVER_PORT 无效')
        host = host_key_name(config['SERVER_HOST'], port)
        known_hosts = _ensure_private_path(config.get('SERVER_KNOWN_HOSTS') or
            Path.home() / '.ssh/harmony_factory_known_hosts')
        pin = config.get('SERVER_HOST_KEY_SHA256', '').strip()
        if pin and not re.fullmatch(r'SHA256:[A-Za-z0-9+/]{43}', pin):
            raise ValueError('E_CONFIG_SSH_PIN: SERVER_HOST_KEY_SHA256 格式无效')
        if known_hosts.exists():
            client.load_host_keys(str(known_hosts))
        verify_known_host_pin(client.get_host_keys(), host, pin)
        client.set_missing_host_key_policy(TOFUHostKeyPolicy(known_hosts, pin, host, paramiko))
        client.connect(config['SERVER_HOST'], port, config.get('SERVER_USER', 'root'), config['SERVER_PW'], timeout=20)
        if pin:
            remote_key = client.get_transport().get_remote_server_key()
            if host_key_fingerprint(remote_key) != pin:
                client.close()
                raise ValueError('E_SSH_HOSTKEY_PIN: SSH 主机密钥与配置指纹不一致')
    except ValueError:
        client.close()
        raise
    except paramiko.BadHostKeyException:
        client.close()
        raise ValueError('E_SSH_HOSTKEY_CHANGED: SSH 主机密钥与已记录密钥不一致') from None
    except Exception:
        client.close()
        raise ValueError('E_SSH_CONNECT: SSH 连接失败或主机密钥校验未通过') from None
    return client


def run(client, command, timeout=60):
    _, stdout, stderr = client.exec_command(command, timeout=timeout)
    return stdout.read().decode(errors='replace'), stderr.read().decode(errors='replace')
