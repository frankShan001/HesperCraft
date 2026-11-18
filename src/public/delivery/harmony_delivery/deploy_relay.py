"""Deploy the TLS Relay only after validating its local and remote pairing state."""

from __future__ import annotations

import errno
import hashlib
import io
import ipaddress
import json
import os
from pathlib import Path
import secrets
import shlex
import ssl
import stat
import re
from datetime import datetime, timezone

from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import ExtendedKeyUsageOID

from . import ssh
from .cloud_build import mkdirs
from .config import WORKSPACE_ROOT


REMOTE_ROOT = "/opt/harmony-factory/relay"
REMOTE_SRC = REMOTE_ROOT + "/src"
REMOTE_SCRIPTS = REMOTE_ROOT + "/scripts"
REMOTE_PRIVATE = REMOTE_ROOT + "/private"
REMOTE_STATE = REMOTE_PRIVATE + "/relay-state.json"
REMOTE_CERT = REMOTE_PRIVATE + "/server-cert.pem"
REMOTE_KEY = REMOTE_PRIVATE + "/server-key.pem"
REMOTE_ENV = REMOTE_PRIVATE + "/relay.env"
REMOTE_UNIT = "/etc/systemd/system/hm-tunnel.service"
NODE = "/usr/local/bin/node"


def _config_error(message: str) -> ValueError:
    return ValueError(f"E_CONFIG_AUTH: {message}")


def _regular_file(path: Path) -> bool:
    try:
        details = path.lstat()
    except OSError:
        return False
    return stat.S_ISREG(details.st_mode)


def _certificate_fingerprint(pem: bytes | str) -> str:
    try:
        text = pem.decode("ascii") if isinstance(pem, bytes) else pem
        der = ssl.PEM_cert_to_DER_cert(text)
    except (UnicodeError, ValueError, ssl.SSLError) as exc:
        raise _config_error("Relay 服务器证书或 CA PEM 无效。") from exc
    return hashlib.sha256(der).hexdigest()


def _validate_certificate_source(cert_pem: bytes, ca_pem: str, host: str) -> str:
    try:
        cert = x509.load_pem_x509_certificate(cert_pem)
        ca = x509.load_pem_x509_certificate(ca_pem.encode("ascii"))
        now = datetime.now(timezone.utc)
        if (
            cert.issuer != ca.subject
            or now < cert.not_valid_before_utc
            or now > cert.not_valid_after_utc
            or now < ca.not_valid_before_utc
            or now > ca.not_valid_after_utc
        ):
            raise ValueError("certificate issuer or validity")
        if not ca.extensions.get_extension_for_class(x509.BasicConstraints).value.ca:
            raise ValueError("not a CA")
        ca_key = ca.public_key()
        if not isinstance(ca_key, rsa.RSAPublicKey):
            raise ValueError("unsupported CA key")
        ca_key.verify(ca.signature, ca.tbs_certificate_bytes, padding.PKCS1v15(), ca.signature_hash_algorithm)
        if not isinstance(cert.public_key(), rsa.RSAPublicKey):
            raise ValueError("unsupported server key")
        ca_key.verify(cert.signature, cert.tbs_certificate_bytes, padding.PKCS1v15(), cert.signature_hash_algorithm)
        if ExtendedKeyUsageOID.SERVER_AUTH not in cert.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value:
            raise ValueError("missing serverAuth usage")
        names = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        try:
            target_ip = ipaddress.ip_address(host)
        except ValueError:
            if host.lower() not in {name.lower() for name in names.get_values_for_type(x509.DNSName)}:
                raise ValueError("host SAN mismatch")
        else:
            if target_ip not in names.get_values_for_type(x509.IPAddress):
                raise ValueError("IP SAN mismatch")
        if "harmony-factory.local" not in {name.lower() for name in names.get_values_for_type(x509.DNSName)}:
            raise ValueError("fixed serverName SAN missing")
    except Exception as exc:
        raise _config_error("服务器证书未由配对 CA 签发、已失效或 SAN 与配对主机不匹配。") from exc
    return _certificate_fingerprint(cert_pem)


def _load_bundle() -> dict:
    """Validate local pairing provenance without printing or uploading trust metadata."""
    raw_directory = os.environ.get("RELAY_PAIRING_DIR")
    directory = Path(raw_directory).expanduser() if raw_directory else WORKSPACE_ROOT / "local/config/pairing-v2"
    if not directory.is_absolute():
        directory = WORKSPACE_ROOT / directory
    if directory.is_symlink() or not directory.is_dir():
        raise _config_error("本机 pairing 目录缺失或为符号链接。")

    names = (
        "server-key.pem",
        "server-cert.pem",
        "ca.pem",
        "relay-state.json",
        "trust.json",
        "foreman-pairing.json",
    )
    files = {name: directory / name for name in names}
    if any(not _regular_file(path) for path in files.values()):
        raise _config_error("本机 pairing 配置不完整；需要服务器证书、私钥、CA、Relay 状态及配对来源元数据。")

    state_path = files["relay-state.json"]
    cert_path = files["server-cert.pem"]
    key_path = files["server-key.pem"]
    ca_path = files["ca.pem"]
    try:
        state_bytes = state_path.read_bytes()
        state = json.loads(state_bytes.decode("utf-8"))
        trust = json.loads(files["trust.json"].read_text(encoding="utf-8"))
        foreman = json.loads(files["foreman-pairing.json"].read_text(encoding="utf-8"))
        ca_pem = ca_path.read_text(encoding="ascii")
        cert_pem = cert_path.read_bytes()
        ssl.PEM_cert_to_DER_cert(ca_pem)
        ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
    except (OSError, UnicodeError, json.JSONDecodeError, ssl.SSLError, ValueError) as exc:
        raise _config_error("本机 pairing 状态、证书或私钥无法安全读取。") from exc

    if (
        not isinstance(state, dict)
        or state.get("version") != 2
        or not isinstance(state.get("credentials"), list)
        or not isinstance(state.get("invitations"), list)
        or not isinstance(state.get("proxy"), dict)
        or not isinstance(trust, dict)
        or not isinstance(foreman, dict)
        or trust.get("version") != 2
        or foreman.get("version") != 2
    ):
        raise _config_error("pairing 状态版本或结构不受支持。")

    proxy = state["proxy"]
    fingerprint = _validate_certificate_source(cert_pem, ca_pem, trust.get("host", ""))
    if (
        not isinstance(proxy.get("ownerId"), str)
        or not proxy["ownerId"]
        or not isinstance(proxy.get("deviceId"), str)
        or not proxy["deviceId"]
        or foreman.get("role") != "foreman"
        or foreman.get("ownerId") != proxy["ownerId"]
        or foreman.get("deviceId") != proxy["deviceId"]
        or trust.get("host") != foreman.get("host")
        or trust.get("serverName") != foreman.get("serverName")
        or trust.get("serverName") != "harmony-factory.local"
        or trust.get("serverCertSha256") != fingerprint
        or foreman.get("serverCertSha256") != fingerprint
        or trust.get("ca") != ca_pem
        or foreman.get("ca") != ca_pem
    ):
        raise _config_error("pairing 状态与证书来源不一致，拒绝部署或覆盖。")

    return {
        "directory": directory,
        "files": files,
        "state": state,
        "state_bytes": state_bytes,
        "proxy": {"ownerId": proxy["ownerId"], "deviceId": proxy["deviceId"]},
        "cert_sha256": fingerprint,
    }


def _remote_read(sftp, path: str) -> bytes | None:
    try:
        attributes = sftp.lstat(path)
    except FileNotFoundError:
        return None
    except (OSError, IOError) as exc:
        if getattr(exc, "errno", None) == errno.ENOENT:
            return None
        raise _config_error("无法检查远端 pairing 文件，拒绝覆盖。") from exc
    mode = getattr(attributes, "st_mode", None)
    if mode is not None and (stat.S_ISLNK(mode) or not stat.S_ISREG(mode)):
        raise _config_error("远端 pairing 文件类型不安全，拒绝覆盖。")
    try:
        with sftp.open(path, "rb") as source:
            return source.read()
    except (OSError, IOError) as exc:
        raise _config_error("远端 pairing 文件无法读取，拒绝覆盖。") from exc


def _validate_remote_directories(sftp) -> None:
    for path in ("/opt", "/opt/harmony-factory", REMOTE_ROOT, REMOTE_PRIVATE, REMOTE_SRC, REMOTE_SCRIPTS):
        try:
            attributes = sftp.lstat(path)
        except FileNotFoundError:
            continue
        except (OSError, IOError) as exc:
            if getattr(exc, "errno", None) == errno.ENOENT:
                continue
            raise _config_error("无法检查远端 Relay 目录，拒绝继续部署。") from exc
        mode = getattr(attributes, "st_mode", None)
        if mode is not None and (stat.S_ISLNK(mode) or not stat.S_ISDIR(mode)):
            raise _config_error("远端 Relay 目录类型不安全，拒绝跟随符号链接。")


def _remote_state(sftp, bundle: dict) -> bool:
    state_bytes = _remote_read(sftp, REMOTE_STATE)
    cert_bytes = _remote_read(sftp, REMOTE_CERT)
    key_bytes = _remote_read(sftp, REMOTE_KEY)
    if state_bytes is None:
        if cert_bytes is not None or key_bytes is not None:
            raise _config_error("远端 Relay 存在不完整 pairing 状态，拒绝覆盖。")
        return False

    try:
        existing = json.loads(state_bytes.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise _config_error("远端 Relay 状态无效，拒绝覆盖。") from exc
    if (
        not isinstance(existing, dict)
        or existing.get("version") != 2
        or not isinstance(existing.get("credentials"), list)
        or not isinstance(existing.get("invitations"), list)
        or not isinstance(existing.get("proxy"), dict)
        or existing["proxy"].get("ownerId") != bundle["proxy"]["ownerId"]
        or existing["proxy"].get("deviceId") != bundle["proxy"]["deviceId"]
    ):
        raise _config_error("远端 Relay 状态与本机 pairing 身份不匹配，拒绝覆盖。")
    if cert_bytes is None or _certificate_fingerprint(cert_bytes) != bundle["cert_sha256"]:
        raise _config_error("远端状态已有凭证但服务器证书来源不同；请先完成显式证书轮换。")
    if key_bytes is None or key_bytes != bundle["files"]["server-key.pem"].read_bytes():
        raise _config_error("远端现有服务器私钥与本机材料不一致；拒绝覆盖或重建。")
    return True


def _validate_existing_env(raw: bytes) -> None:
    """Preserve the live environment but refuse paths/ports this unit cannot use."""
    try:
        values = {}
        for line in raw.decode('utf-8').splitlines():
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            name, value = line.split('=', 1)
            if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', name) or name in values:
                raise ValueError()
            parts = shlex.split(value, comments=True)
            values[name] = parts[0] if len(parts) == 1 else ''
        if any(values.get(name) != target for name, target in
               [('TLS_CERT_FILE', REMOTE_CERT), ('TLS_KEY_FILE', REMOTE_KEY), ('RELAY_STATE_FILE', REMOTE_STATE)]):
            raise ValueError()
        for name, fallback in [('REG_PORT', '9100'), ('PROXY_PORT', '7101')]:
            port = values.get(name, fallback)
            if not re.fullmatch(r'[0-9]{1,5}', port) or not 1024 <= int(port) <= 65535:
                raise ValueError()
    except (UnicodeError, ValueError):
        raise _config_error('现有 Relay 环境文件路径或端口不适用于非 root 服务；未覆盖。') from None


def _preflight_command(stage: str, remote_state_path: str, existing_tls: bool = False) -> str:
    stage_private = stage + "/private"
    stage_src = stage + "/src"
    code = (
        "const fs=require('node:fs');const tls=require('node:tls');"
        "const {Registry}=require(process.env.RELAY_AUTH_FILE);"
        "tls.createSecureContext({cert:fs.readFileSync(process.env.TLS_CERT_FILE),"
        "key:fs.readFileSync(process.env.TLS_KEY_FILE),minVersion:'TLSv1.2'});"
        "new Registry(process.env.RELAY_STATE_FILE).read();"
        "process.stdout.write('RELAY_PREFLIGHT_OK\\n');"
    )
    helper_check = "import ast,pathlib;ast.parse(pathlib.Path(" + repr(stage + '/scripts/registry_mutate.py') + ").read_text(encoding='utf-8'))"
    return (
        f"python3 -c {shlex.quote(helper_check)} && "
        f"{NODE} --check {shlex.quote(stage_src + '/server.js')} && "
        f"{NODE} --check {shlex.quote(stage_src + '/auth.js')} && "
        f"RELAY_AUTH_FILE={shlex.quote(stage_src + '/auth.js')} "
        f"RELAY_STATE_FILE={shlex.quote(remote_state_path)} "
        f"TLS_CERT_FILE={shlex.quote(REMOTE_CERT if existing_tls else stage_private + '/server-cert.pem')} "
        f"TLS_KEY_FILE={shlex.quote(REMOTE_KEY if existing_tls else stage_private + '/server-key.pem')} "
        f"{NODE} -e {shlex.quote(code)}"
    )


def _activation_command(stage: str) -> str:
    """Narrow privilege transition under the same exclusive Registry lock."""
    check_js = (
        "const fs=require('node:fs');const tls=require('node:tls');"
        "const {Registry}=require('/opt/harmony-factory/relay/src/auth.js');"
        "tls.createSecureContext({cert:fs.readFileSync(process.env.TLS_CERT_FILE),"
        "key:fs.readFileSync(process.env.TLS_KEY_FILE),minVersion:'TLSv1.2'});"
        "new Registry(process.env.RELAY_STATE_FILE).read();"
    )
    backup_dir = stage + '/rollback'
    files = [(REMOTE_SRC + '/server.js', 'server.js', stage + '/src/server.js'),
             (REMOTE_SRC + '/auth.js', 'auth.js', stage + '/src/auth.js'),
             (REMOTE_SCRIPTS + '/registry_mutate.py', 'registry_mutate.py', stage + '/scripts/registry_mutate.py'),
             (REMOTE_UNIT, 'hm-tunnel.service', stage + '/hm-tunnel.service')]
    restore = ' '.join(
        f"if [ -f {shlex.quote(backup_dir + '/' + name)} ]; then cp -p {shlex.quote(backup_dir + '/' + name)} {shlex.quote(destination)} || rollback_ok=0; else rm -f {shlex.quote(destination)} || rollback_ok=0; fi;"
        for destination, name, _ in files)
    metadata_paths = [REMOTE_PRIVATE, REMOTE_STATE, REMOTE_CERT, REMOTE_KEY, REMOTE_ENV,
                      REMOTE_ROOT, REMOTE_SRC, REMOTE_SCRIPTS]
    restore_metadata = ' '.join(
        f'chown "$owner_{i}" {shlex.quote(path)} || rollback_ok=0; '
        f'chmod "$mode_{i}" {shlex.quote(path)} || rollback_ok=0;'
        for i, path in enumerate(metadata_paths))
    return "\n".join([
        'set -eu',
        'if ! getent group harmony-relay >/dev/null; then groupadd --system harmony-relay; fi',
        'if ! id -u harmony-relay >/dev/null 2>&1; then useradd --system --gid harmony-relay --home-dir /nonexistent --shell /usr/sbin/nologin harmony-relay; fi',
        '[ "$(id -u harmony-relay)" -ne 0 ]',
        '[ "$(id -gn harmony-relay)" = harmony-relay ]',
        '[ "$(id -G harmony-relay | wc -w)" -eq 1 ]',
        'gid=$(getent group harmony-relay | cut -d: -f3)',
        'getent passwd | awk -F: -v gid="$gid" \'$4 == gid && $1 != "harmony-relay" { bad=1 } END { exit bad }\'',
        '[ -z "$(getent group harmony-relay | cut -d: -f4)" ]',
        f"if ! (set -C; umask 077; : > {shlex.quote(REMOTE_STATE + '.lock')}) 2>/dev/null; then echo E_RELAY_LOCKED; exit 1; fi",
        'changed=0; restart_attempted=0; had_unit=0; was_enabled=0',
        'if systemctl is-enabled --quiet hm-tunnel; then was_enabled=1; fi',
        'rollback() { rc=$?; trap - EXIT; set +e; rollback_ok=1; '
        f'if [ "$rc" -ne 0 ] && [ "$changed" -eq 1 ]; then {restore} {restore_metadata} '
        'systemctl daemon-reload || rollback_ok=0; '
        'if [ "$was_enabled" -eq 0 ]; then systemctl disable hm-tunnel || rollback_ok=0; fi; '
        'if [ "$restart_attempted" -eq 1 ] && [ "$had_unit" -eq 1 ]; then '
        'timeout 30 systemctl restart hm-tunnel && systemctl is-active --quiet hm-tunnel || rollback_ok=0; fi; '
        'if [ "$rollback_ok" -eq 1 ]; then echo RELAY_ROLLBACK_OK; fi; fi; '
        f'rm -f {shlex.quote(REMOTE_STATE + ".lock")}; exit "$rc"; }}',
        'trap rollback EXIT',
        *[f'test -f {shlex.quote(p)} && test ! -L {shlex.quote(p)}' for p in (REMOTE_STATE, REMOTE_CERT, REMOTE_KEY, REMOTE_ENV)],
        f'mkdir {shlex.quote(backup_dir)}',
        *[f'if [ -L {shlex.quote(dst)} ] || {{ [ -e {shlex.quote(dst)} ] && [ ! -f {shlex.quote(dst)} ]; }}; then exit 1; fi; '
          f'if [ -f {shlex.quote(dst)} ]; then cp -p {shlex.quote(dst)} {shlex.quote(backup_dir + "/" + name)}; fi'
          for dst, name, _ in files],
        f'if [ -f {shlex.quote(backup_dir + "/hm-tunnel.service")} ]; then had_unit=1; fi',
        *[f'owner_{i}=$(stat -c %u:%g {shlex.quote(path)}) && '
          f'mode_{i}=$(stat -c %a {shlex.quote(path)})' for i, path in enumerate(metadata_paths)],
        'changed=1',
        f'chown root:harmony-relay {shlex.quote(REMOTE_PRIVATE)}',
        f'chmod 1770 {shlex.quote(REMOTE_PRIVATE)}',
        f'chown harmony-relay:harmony-relay {shlex.quote(REMOTE_STATE)}',
        f'chmod 0600 {shlex.quote(REMOTE_STATE)}',
        f'chown root:harmony-relay {shlex.quote(REMOTE_CERT)} {shlex.quote(REMOTE_KEY)}',
        f'chmod 0640 {shlex.quote(REMOTE_CERT)} {shlex.quote(REMOTE_KEY)}',
        f'chown root:root {shlex.quote(REMOTE_ENV)}',
        f'chmod 0600 {shlex.quote(REMOTE_ENV)}',
        f'chown root:root {shlex.quote(REMOTE_ROOT)} {shlex.quote(REMOTE_SRC)} {shlex.quote(REMOTE_SCRIPTS)}',
        f'chmod 0755 {shlex.quote(REMOTE_ROOT)} {shlex.quote(REMOTE_SRC)} {shlex.quote(REMOTE_SCRIPTS)}',
        *[f'install -o root -g root -m 0644 {shlex.quote(src)} {shlex.quote(dst)}' for dst, _, src in files],
        '/usr/sbin/runuser -u harmony-relay -- /usr/bin/env '
        f'TLS_CERT_FILE={shlex.quote(REMOTE_CERT)} TLS_KEY_FILE={shlex.quote(REMOTE_KEY)} '
        f'RELAY_STATE_FILE={shlex.quote(REMOTE_STATE)} {shlex.quote(NODE)} -e {shlex.quote(check_js)}',
        'systemctl daemon-reload',
        'systemctl enable hm-tunnel',
        'restart_attempted=1',
        'timeout 30 systemctl restart hm-tunnel',
        'systemctl is-active --quiet hm-tunnel',
        'echo RELAY_ACTIVATION_OK',
    ])


def _remove_stage(sftp, stage: str) -> None:
    for path in (
        stage + "/src/server.js",
        stage + "/src/auth.js",
        stage + "/scripts/registry_mutate.py",
        stage + "/hm-tunnel.service",
        stage + "/rollback/server.js",
        stage + "/rollback/auth.js",
        stage + "/rollback/registry_mutate.py",
        stage + "/rollback/hm-tunnel.service",
        stage + "/private/server-key.pem",
        stage + "/private/server-cert.pem",
        stage + "/private/relay-state.json",
    ):
        try:
            sftp.remove(path)
        except (AttributeError, OSError, IOError):
            pass
    for path in (stage + "/src", stage + "/scripts", stage + "/private", stage + "/rollback", stage):
        try:
            sftp.rmdir(path)
        except (AttributeError, OSError, IOError):
            pass


def deploy():
    bundle = _load_bundle()
    module = WORKSPACE_ROOT / "src/public/relay"
    sources = {
        "server.js": module / "src/server.js",
        "auth.js": module / "src/auth.js",
    }
    descriptor = module / "deploy/hm-tunnel.service"
    registry_helper = module / "scripts/registry_mutate.py"
    if any(not _regular_file(path) for path in (*sources.values(), descriptor, registry_helper)):
        raise _config_error("Relay 源码或 systemd 单元文件缺失或为符号链接。")

    client = ssh.connect()
    sftp = None
    stage = REMOTE_ROOT + "/.staging-" + secrets.token_hex(8)
    activation_started = False
    safe_to_cleanup = True
    try:
        sftp = client.open_sftp()
        _validate_remote_directories(sftp)
        has_remote_state = _remote_state(sftp, bundle)
        existing_env = _remote_read(sftp, REMOTE_ENV)
        if existing_env is not None:
            _validate_existing_env(existing_env)
        elif has_remote_state:
            raise _config_error('现有 Relay 缺少环境文件；拒绝重建默认配置。')

        mkdirs(sftp, stage + "/src")
        mkdirs(sftp, stage + "/scripts")
        mkdirs(sftp, stage + "/private")
        sftp.chmod(stage, 0o700)
        sftp.chmod(stage + "/private", 0o700)
        for name, source in sources.items():
            sftp.put(str(source), stage + "/src/" + name)
        sftp.put(str(registry_helper), stage + "/scripts/registry_mutate.py")
        sftp.put(str(descriptor), stage + "/hm-tunnel.service")
        if not has_remote_state:
            for name in ("server-key.pem", "server-cert.pem"):
                sftp.put(str(bundle["files"][name]), stage + "/private/" + name)
                sftp.chmod(stage + "/private/" + name, 0o600)

        preflight_state = REMOTE_STATE
        if not has_remote_state:
            preflight_state = stage + "/private/relay-state.json"
            sftp.put(str(bundle["files"]["relay-state.json"]), preflight_state)
            sftp.chmod(preflight_state, 0o600)

        out, _ = ssh.run(client, _preflight_command(stage, preflight_state, existing_tls=has_remote_state), timeout=60)
        if "RELAY_PREFLIGHT_OK" not in out.splitlines():
            raise RuntimeError("E_RELAY_PREFLIGHT: 远端 Node 源码、TLS 证书或 Registry 状态验证失败；未切换服务。")

        mkdirs(sftp, REMOTE_SRC)
        mkdirs(sftp, REMOTE_SCRIPTS)
        mkdirs(sftp, REMOTE_PRIVATE)
        if not has_remote_state:
            sftp.chmod(REMOTE_PRIVATE, 0o700)
        if not has_remote_state:
            for name, destination in (("server-key.pem", REMOTE_KEY), ("server-cert.pem", REMOTE_CERT)):
                sftp.put(str(bundle["files"][name]), destination)
                sftp.chmod(destination, 0o600)
        if not has_remote_state:
            if _remote_read(sftp, REMOTE_STATE) is not None:
                raise _config_error("远端 Relay 状态在部署期间出现变化；拒绝覆盖并停止。")
            sftp.put(str(bundle["files"]["relay-state.json"]), REMOTE_STATE)
        if not has_remote_state:
            sftp.chmod(REMOTE_STATE, 0o600)

        env_file = (
            f"TLS_CERT_FILE={REMOTE_CERT}\n"
            f"TLS_KEY_FILE={REMOTE_KEY}\n"
            f"RELAY_STATE_FILE={REMOTE_STATE}\n"
            "REG_PORT=9100\n"
            "PROXY_PORT=7101\n"
        ).encode("utf-8")
        if existing_env is None:
            sftp.putfo(io.BytesIO(env_file), REMOTE_ENV)
            sftp.chmod(REMOTE_ENV, 0o600)
        activation_started = True
        safe_to_cleanup = False
        out, _ = ssh.run(client, _activation_command(stage), timeout=90)
        if 'RELAY_ACTIVATION_OK' not in out.splitlines():
            safe_to_cleanup = 'RELAY_ROLLBACK_OK' in out.splitlines()
            raise RuntimeError('E_RELAY_DEPLOY: 新服务未确认 active；请检查回滚状态。')
        safe_to_cleanup = True
        print("Relay TLS 部署完成；systemd 报告服务 active。")
    except Exception:
        if activation_started and not safe_to_cleanup:
            raise RuntimeError('E_RELAY_ACTIVATION_UNCERTAIN: 切换或回滚状态未确认；保留远端 staging '
                               + stage + '，请先只读检查。') from None
        raise
    finally:
        if sftp is not None:
            if safe_to_cleanup:
                _remove_stage(sftp, stage)
            try:
                sftp.close()
            except AttributeError:
                pass
        client.close()
