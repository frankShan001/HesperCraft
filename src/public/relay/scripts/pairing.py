#!/usr/bin/env python3
"""Create and maintain private Relay pairing material."""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import os
import re
import secrets
import sys
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from collections.abc import Iterator

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


VERSION = 2
SERVER_NAME = "harmony-factory.local"
DEFAULT_PORT = 9100
CA_VALID_DAYS = 365 * 5
SERVER_VALID_DAYS = 90
VALIDITY_BACKDATE = timedelta(minutes=5)


class PairingError(Exception):
    """An expected, safe-to-report CLI error."""


@contextmanager
def _state_lock(directory: Path) -> Iterator[None]:
    """Coordinate state updates with the Relay process using an exclusive lock file."""
    lock_path = directory / "relay-state.json.lock"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_BINARY"):
        flags |= os.O_BINARY
    try:
        fd = os.open(lock_path, flags, 0o600)
    except FileExistsError as exc:
        raise PairingError(
            "E_PAIRING_BUSY：pairing 状态正在使用或存在未清理锁；停止 Relay 后检查 relay-state.json.lock，再恢复操作。"
        ) from exc
    try:
        try:
            os.chmod(lock_path, 0o600)
        except OSError:
            pass
        with os.fdopen(fd, "wb") as lock_file:
            lock_file.write(f"pid={os.getpid()}\n".encode("ascii"))
            lock_file.flush()
            os.fsync(lock_file.fileno())
        yield
    finally:
        try:
            lock_path.unlink()
        except OSError:
            pass


def _new_id() -> str:
    return secrets.token_hex(16)


def _new_token() -> str:
    return secrets.token_urlsafe(32)


def _new_code() -> str:
    return secrets.token_urlsafe(18)


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _normalize_host(value: str) -> tuple[str, ipaddress.IPv4Address | ipaddress.IPv6Address | None]:
    host = value.strip()
    if not host or any(ch.isspace() for ch in host):
        raise PairingError("host 必须是有效的 IP 地址或 DNS 名称。")
    try:
        parsed_ip = ipaddress.ip_address(host)
        return parsed_ip.compressed, parsed_ip
    except ValueError:
        pass

    try:
        ascii_host = host.rstrip(".").encode("idna").decode("ascii").lower()
    except UnicodeError as exc:
        raise PairingError("host 必须是有效的 IP 地址或 DNS 名称。") from exc
    if len(ascii_host) > 253 or not ascii_host:
        raise PairingError("host 必须是有效的 IP 地址或 DNS 名称。")
    label_pattern = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
    if any(not label_pattern.fullmatch(label) for label in ascii_host.split(".")):
        raise PairingError("host 必须是有效的 IP 地址或 DNS 名称。")
    return ascii_host, None


def _private_key_pem(private_key: rsa.RSAPrivateKey) -> bytes:
    return private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )


def _build_certificates(host: str, parsed_ip: ipaddress.IPv4Address | ipaddress.IPv6Address | None) -> tuple[bytes, bytes, bytes, bytes, str]:
    now = datetime.now(timezone.utc)
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    server_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)

    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Harmony Factory Pairing CA")])
    ca_cert = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - VALIDITY_BACKDATE)
        .not_valid_after(now + timedelta(days=CA_VALID_DAYS))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )

    subject_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)])
    san_names: list[x509.GeneralName] = [x509.DNSName(SERVER_NAME)]
    if parsed_ip is not None:
        san_names.append(x509.IPAddress(parsed_ip))
    else:
        san_names.append(x509.DNSName(host))

    server_cert = (
        x509.CertificateBuilder()
        .subject_name(subject_name)
        .issuer_name(ca_name)
        .public_key(server_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - VALIDITY_BACKDATE)
        .not_valid_after(now + timedelta(days=SERVER_VALID_DAYS))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.SubjectAlternativeName(san_names), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(server_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )

    server_der = server_cert.public_bytes(serialization.Encoding.DER)
    return (
        _private_key_pem(server_key),
        server_cert.public_bytes(serialization.Encoding.PEM),
        ca_cert.public_bytes(serialization.Encoding.PEM),
        _private_key_pem(ca_key),
        hashlib.sha256(server_der).hexdigest(),
    )


def _write_exclusive(path: Path, content: bytes, mode: int = 0o600) -> None:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_BINARY"):
        flags |= os.O_BINARY
    fd = os.open(path, flags, mode)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
    except Exception:
        try:
            path.unlink()
        except OSError:
            pass
        raise
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def _atomic_replace(path: Path, content: bytes, mode: int = 0o600) -> None:
    fd, temp_name = tempfile.mkstemp(prefix=".pairing-", dir=path.parent)
    temp_path = Path(temp_name)
    try:
        try:
            os.chmod(temp_path, mode)
        except OSError:
            pass
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_path, path)
        try:
            os.chmod(path, mode)
        except OSError:
            pass
    except Exception:
        try:
            temp_path.unlink()
        except OSError:
            pass
        raise


def _json_bytes(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def _read_state(directory: Path) -> dict[str, Any]:
    state_path = directory / "relay-state.json"
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise PairingError("无法读取 pairing 状态；请检查目录内容。") from exc
    if (
        not isinstance(state, dict)
        or state.get("version") != VERSION
        or not isinstance(state.get("credentials"), list)
        or not isinstance(state.get("invitations"), list)
        or not isinstance(state.get("proxy"), dict)
    ):
        raise PairingError("pairing 状态格式不受支持。")
    return state


def _init(directory: Path, host_arg: str, port: int) -> None:
    host, parsed_ip = _normalize_host(host_arg)
    if port < 1 or port > 65535:
        raise PairingError("port 必须在 1 到 65535 之间。")

    if directory.exists():
        raise PairingError("目标目录已存在；init 仅允许在新目录中创建，未覆盖任何文件。")
    try:
        directory.mkdir(parents=True, mode=0o700, exist_ok=False)
    except FileExistsError as exc:
        raise PairingError("目标目录已存在；init 仅允许在新目录中创建，未覆盖任何文件。") from exc
    try:
        os.chmod(directory, 0o700)
    except OSError:
        pass

    try:
        server_key_pem, server_cert_pem, ca_pem, ca_key_pem, cert_fingerprint = _build_certificates(host, parsed_ip)
    except Exception as exc:
        try:
            directory.rmdir()
        except OSError:
            pass
        raise PairingError("无法生成 pairing 证书材料。") from exc
    credential_id = _new_id()
    token = _new_token()
    owner_id = _new_id()
    device_id = _new_id()
    initial_code = _new_code()
    state = {
        "version": VERSION,
        "credentials": [
            {
                "credentialId": credential_id,
                "tokenHash": _sha256(token),
                "ownerId": owner_id,
                "deviceId": device_id,
                "role": "foreman",
                "revoked": False,
            }
        ],
        "invitations": [
            {
                "codeHash": _sha256(initial_code),
                "ownerId": owner_id,
                "deviceId": device_id,
                "role": "courier",
                "expiresAt": int(time.time() * 1000) + 10 * 60_000,
                "used": False,
            }
        ],
        "proxy": {"ownerId": owner_id, "deviceId": device_id},
    }
    foreman_pairing = {
        "version": VERSION,
        "host": host,
        "port": port,
        "serverName": SERVER_NAME,
        "ca": ca_pem.decode("ascii"),
        "serverCertSha256": cert_fingerprint,
        "credentialId": credential_id,
        "token": token,
        "ownerId": owner_id,
        "deviceId": device_id,
        "role": "foreman",
    }
    trust = {
        "version": VERSION,
        "host": host,
        "port": port,
        "serverName": SERVER_NAME,
        "ca": ca_pem.decode("ascii"),
        "serverCertSha256": cert_fingerprint,
    }
    files = {
        "server-key.pem": server_key_pem,
        "server-cert.pem": server_cert_pem,
        "ca.pem": ca_pem,
        "ca-key.pem": ca_key_pem,
        "relay-state.json": _json_bytes(state),
        "foreman-pairing.json": _json_bytes(foreman_pairing),
        "trust.json": _json_bytes(trust),
        "pairing-code.txt": (initial_code + "\n").encode("utf-8"),
    }
    created: list[Path] = []
    try:
        for name, content in files.items():
            path = directory / name
            _write_exclusive(path, content)
            created.append(path)
    except OSError as exc:
        for path in created:
            try:
                path.unlink()
            except OSError:
                pass
        try:
            directory.rmdir()
        except OSError:
            pass
        raise PairingError("无法安全写入 pairing 文件；请检查目标目录权限和内容。") from exc
    print("Pairing 已初始化。私钥仅供 Relay 使用；trust.json 可随签名 Courier 经可信渠道分发。")
    print(f"Foreman 配置：{directory / 'foreman-pairing.json'}")
    print(f"Courier 一次性配对码文件：{directory / 'pairing-code.txt'}（请本机查看并手动输入）")


def _require_service_uid_for_live_registry(directory: Path) -> None:
    """Protect the deployed Registry from root-owned atomic replacement."""
    if os.name != 'nt' and directory.resolve() == Path('/opt/harmony-factory/relay/private'):
        try:
            import pwd
            uid = pwd.getpwnam('harmony-relay').pw_uid
            if uid == 0 or os.geteuid() != uid:
                raise PairingError('E_PAIRING_UID：线上 Registry 更新必须使用 harmony-relay 身份。')
        except KeyError:
            raise PairingError('E_PAIRING_UID：线上 Relay 专用账号不存在。') from None


def _invite(directory: Path, minutes: int) -> None:
    _require_service_uid_for_live_registry(directory)
    if minutes < 1 or minutes > 10080:
        raise PairingError("minutes 必须在 1 到 10080 之间。")
    with _state_lock(directory):
        state = _read_state(directory)
        foremen = [entry for entry in state["credentials"] if entry.get("role") == "foreman" and not entry.get("revoked")]
        if not foremen:
            raise PairingError("没有可用的 Foreman 凭证，无法创建邀请。")

        proxy = state["proxy"]
        owner_id = proxy.get("ownerId")
        device_id = proxy.get("deviceId")
        if not isinstance(owner_id, str) or not owner_id or not isinstance(device_id, str) or not device_id:
            raise PairingError("pairing 状态缺少有效的单设备 ownerId/deviceId。")
        if foremen[0].get("ownerId") != owner_id or foremen[0].get("deviceId") != device_id:
            raise PairingError("Foreman 与 proxy 的设备身份不一致，拒绝创建邀请。")
        for invitation in state["invitations"]:
            if isinstance(invitation, dict) and not invitation.get("used", False):
                invitation["used"] = True

        code = _new_code()
        state["invitations"].append(
            {
                "codeHash": _sha256(code),
                "ownerId": owner_id,
                "deviceId": device_id,
                "role": "courier",
                "expiresAt": int(time.time() * 1000) + minutes * 60_000,
                "used": False,
            }
        )
        _atomic_replace(directory / "relay-state.json", _json_bytes(state))
        _atomic_replace(directory / "pairing-code.txt", (code + "\n").encode("utf-8"))
    print("一次性 Courier 配对码已写入 pairing-code.txt；请通过本机私有渠道手动输入。")


def _revoke(directory: Path, role: str) -> None:
    _require_service_uid_for_live_registry(directory)
    with _state_lock(directory):
        state = _read_state(directory)
        changed = False
        for credential in state["credentials"]:
            if isinstance(credential, dict) and credential.get("role") == role:
                if credential.get("revoked") is not True:
                    credential["revoked"] = True
                    changed = True
        if role == "courier":
            for invitation in state["invitations"]:
                if isinstance(invitation, dict) and invitation.get("role") == "courier" and not invitation.get("used", False):
                    invitation["used"] = True
                    changed = True
            code_path = directory / "pairing-code.txt"
            if code_path.exists():
                changed = True
        if not changed:
            raise PairingError(f"没有可撤销的 {role} 凭证或邀请。")
        _atomic_replace(directory / "relay-state.json", _json_bytes(state))
        if role == "courier":
            try:
                (directory / "pairing-code.txt").unlink()
            except FileNotFoundError:
                pass
    print(f"{role} 凭证已撤销，Relay 状态已原子更新。")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="在本机创建或维护 Relay 配对材料。")
    subparsers = parser.add_subparsers(dest="command", required=True)

    init_parser = subparsers.add_parser("init", help="创建私有 CA、Relay 服务器证书和 Foreman 配对资料。")
    init_parser.add_argument("--directory", type=Path, required=True)
    init_parser.add_argument("--host", required=True, help="Relay 的 IP 地址或 DNS 名称。")
    init_parser.add_argument("--port", type=int, default=DEFAULT_PORT)

    invite_parser = subparsers.add_parser("invite", help="创建一次性 Courier 邀请码。")
    invite_parser.add_argument("--directory", type=Path, required=True)
    invite_parser.add_argument("--minutes", type=int, default=10)

    revoke_parser = subparsers.add_parser("revoke", help="撤销某个角色的全部凭证。")
    revoke_parser.add_argument("--directory", type=Path, required=True)
    revoke_parser.add_argument("--role", choices=("courier", "foreman"), required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        directory = args.directory.expanduser()
        if args.command == "init":
            _init(directory, args.host, args.port)
        elif args.command == "invite":
            _invite(directory, args.minutes)
        elif args.command == "revoke":
            _revoke(directory, args.role)
        return 0
    except PairingError as exc:
        print(f"失败：{exc}", file=sys.stderr)
        return 1
    except OSError:
        print("失败：本地文件操作失败；请检查 pairing 目录权限和磁盘状态。", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
