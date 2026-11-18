"""Dispatch one metadata-verified Courier HAP upgrade through the existing HDC proxy."""

from __future__ import annotations

import argparse
import base64
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import stat
import subprocess
import sys
import tempfile
import time
import zipfile

from . import ssh
from .signing.upgrade import ArtifactError, verify_upgrade


HDC = "/opt/command-line-tools/sdk/default/openharmony/toolchains/hdc"
HDC_TARGET = "127.0.0.1:7101"
SERVER_PRIVATE = "/opt/harmony-factory/relay/private"
PHONE_TMP_ROOT = "/data/local/tmp/personal-factory-courier-upgrade"
BUNDLE_NAME = "com.harmonyfactory.courier.firstconnect"
BUNDLE_PATTERN = re.compile(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+")
MAIN_ABILITY = "EntryAbility"
CHUNK_BYTES = 24 * 1024
CHUNK_HASH_BATCH = 16
MAX_PACK_INFO_BYTES = 2 * 1024 * 1024
PROBE_MARKER = "COURIER_UPGRADE_DEVICE_PROBE_54d9a2"
DISPATCH_MARKER = "COURIER_UPGRADE_DISPATCHED_8a6c11"
BAD_HDC_OUTPUT = re.compile(r"(?i)\[fail\]|device not found|\bfailed\b|\bfailure\b|permission\s+denied")
PERMISSION_DENIED = re.compile(r"(?i)permission\s+denied")
NO_SUCH_FILE = re.compile(r"(?i)no such file or directory")
NO_EXISTING_TCONN = re.compile(
    r"(?i)(?:no\s+(?:existing\s+)?(?:connection|connect[\s_-]*key|device|target)|"
    r"no\s+(?:connected\s+)?devices?|"
    r"(?:connection|connect[\s_-]*key|device|target)\s+(?:was\s+)?not\s+(?:found|connected|exist(?:s|ent)?)|"
    r"(?:connection|connect[\s_-]*key|device|target)\s+(?:does\s+not|doesn't|did\s+not|didn't)\s+exist|"
    r"not\s+connected\s+(?:to\s+)?(?:device|target))"
)


class UpgradeError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class LocalHdcClient:
    """Use the node's already configured local HDC proxy, without SSH credentials."""
    def __init__(self, target=None):
        if target is not None and not re.fullmatch(r'127\.0\.0\.1:(?:7101|12(?:0\d\d|1[01]\d|12[0-7]))',target):
            raise UpgradeError('E_DEVICE_TARGET','设备目标无效。')
        self.target=target or HDC_TARGET
    def close(self):
        pass

    def open_sftp(self):
        return LocalFiles()


class LocalFiles:
    def open(self, path, mode): return open(path, mode)
    def chmod(self, path, mode): os.chmod(path, mode)
    def mkdir(self, path): os.mkdir(path, 0o700)
    def listdir(self, path): return os.listdir(path)
    def remove(self, path): os.unlink(path)
    def rmdir(self, path): os.rmdir(path)
    def close(self): pass


def _fail(code: str, message: str) -> None:
    raise UpgradeError(code, message)


def _pack_info(hap: Path, expected_version: str, expected_code: int, bundle_name=BUNDLE_NAME) -> dict:
    if not isinstance(expected_version, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", expected_version):
        _fail("E_HAP_METADATA", "目标版本格式无效。")
    if isinstance(expected_code, bool) or not isinstance(expected_code, int) or expected_code < 1:
        _fail("E_HAP_METADATA", "目标版本号无效。")
    try:
        details = hap.lstat()
        if not stat.S_ISREG(details.st_mode) or hap.is_symlink() or not hap.name.endswith("-signed.hap") or \
                details.st_size < 1:
            _fail("E_HAP_ARTIFACT", "升级文件不是有效的 Courier HAP 产物。")
        with zipfile.ZipFile(hap) as archive:
            try:
                item = archive.getinfo("pack.info")
            except KeyError:
                _fail("E_HAP_METADATA", "HAP 缺少 pack.info，未开始设备操作。")
            if item.file_size > MAX_PACK_INFO_BYTES:
                _fail("E_HAP_METADATA", "HAP pack.info 超出允许大小。")
            metadata = json.loads(archive.read(item).decode("utf-8"))
    except UpgradeError:
        raise
    except (OSError, zipfile.BadZipFile, UnicodeError, json.JSONDecodeError):
        _fail("E_HAP_METADATA", "无法验证 Courier HAP 的 pack.info。")

    try:
        app = metadata["summary"]["app"]
        bundle = app["bundleName"]
        version = app["version"]["name"]
        code = app["version"]["code"]
    except (KeyError, TypeError):
        _fail("E_HAP_METADATA", "HAP pack.info 缺少应用包或版本信息。")
    if bundle != bundle_name or version != expected_version or code != expected_code:
        _fail("E_HAP_IDENTITY", "HAP 应用包或版本与指定的 Courier 升级目标不一致。")
    return {"bundleName": bundle, "version": version, "versionCode": code}


def _digest_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    try:
        with path.open("rb") as stream:
            while True:
                block = stream.read(1024 * 1024)
                if not block:
                    break
                digest.update(block)
                size += len(block)
    except OSError:
        _fail("E_HAP_ARTIFACT", "无法读取升级文件。")
    if size < 1:
        _fail("E_HAP_ARTIFACT", "升级文件大小超出允许范围。")
    return digest.hexdigest(), size


def _receipt_path(path_value: str | os.PathLike[str]) -> Path:
    path = Path(path_value).expanduser()
    if path.exists() and path.is_symlink():
        _fail("E_RECEIPT", "回执目标不能是符号链接。")
    if path.parent.is_symlink() or not path.parent.is_dir():
        _fail("E_RECEIPT", "回执目录不存在或不是普通目录。")
    try:
        if path.exists() and not stat.S_ISREG(path.lstat().st_mode):
            _fail("E_RECEIPT", "回执目标必须是普通文件。")
    except OSError:
        _fail("E_RECEIPT", "无法检查回执目标。")
    return path


def _write_receipt(path: Path, content: dict) -> None:
    temp_name = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", newline="\n", dir=path.parent,
                                         prefix=".courier-upgrade-receipt-", delete=False) as stream:
            temp_name = stream.name
            os.chmod(temp_name, 0o600)
            json.dump(content, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_name, path)
        os.chmod(path, 0o600)
    except OSError:
        if temp_name:
            try:
                Path(temp_name).unlink()
            except OSError:
                pass
        _fail("E_RECEIPT", "设备升级已派发，但本机无法安全写入回执。")


def _remote_hdc(client, args: list[str], *, timeout: int = 45, error_code: str = "E_DEVICE_COMMAND",
                allow_no_existing_tconn: bool = False, allow_missing_file: bool = False) -> str:
    if isinstance(client,LocalHdcClient):args=[client.target if arg==HDC_TARGET else arg for arg in args]
    if isinstance(client, LocalHdcClient):
        try:
            result = subprocess.run([HDC, *args], capture_output=True, text=True, encoding='utf-8',
                                    errors='replace', timeout=timeout, shell=False, check=False)
            output, error = result.stdout, result.stderr
            output += '\n__COURIER_HDC_EXIT:%s__\n' % result.returncode
        except Exception:
            _fail(error_code, 'HDC 操作未完成；请恢复设备代理后重试。')
    else:
        command = (
            f"timeout {timeout} {shlex.join([HDC, *args])}; rc=$?; "
            "printf '\\n__COURIER_HDC_EXIT:%s__\\n' \"$rc\""
        )
        try:
            output, error = ssh.run(client, command, timeout=timeout + 10)
        except Exception:
            _fail(error_code, "HDC 操作未完成；请恢复设备代理后重试。")
    matches = list(re.finditer(r"(?m)^__COURIER_HDC_EXIT:(-?\d+)__$", output))
    if not matches or output[matches[-1].end():].strip():
        _fail(error_code, "HDC 未返回可验证的执行状态；请检查设备代理后重试。")
    match = matches[-1]
    raw = output[:match.start()] + output[match.end():] + error
    if PERMISSION_DENIED.search(raw):
        _fail("E_DEVICE_PERMISSION", "HDC 访问设备路径被拒绝；未继续执行。")
    if allow_missing_file and NO_SUCH_FILE.search(raw) and not re.search(r"(?i)\[fail\]|\bfailed\b|\bfailure\b|device not found", raw):
        return raw
    failed = int(match.group(1)) != 0 or BAD_HDC_OUTPUT.search(raw)
    if failed and allow_no_existing_tconn and NO_EXISTING_TCONN.search(raw):
        return raw
    if failed:
        _fail(error_code, "HDC 报告设备不可用或命令失败；请检查设备代理后重试。")
    return raw


def _probe_device(client, *, fast: bool = False) -> None:
    remove_timeout, connect_timeout, echo_timeout = (5, 6, 5) if fast else (25, 35, 25)
    # Keep a working tunnel intact: forced teardown can race late Relay frames.
    try:
        output = _remote_hdc(client, ["-t", HDC_TARGET, "shell", "echo", PROBE_MARKER],
                             timeout=echo_timeout, error_code="E_DEVICE_UNAVAILABLE")
        if PROBE_MARKER in output and not BAD_HDC_OUTPUT.search(output):
            return
    except UpgradeError as error:
        if error.code != "E_DEVICE_UNAVAILABLE":
            raise
    _remote_hdc(client, ["tconn", HDC_TARGET, "-remove"], timeout=remove_timeout, error_code="E_DEVICE_UNAVAILABLE",
                allow_no_existing_tconn=True)
    _remote_hdc(client, ["tconn", HDC_TARGET], timeout=connect_timeout, error_code="E_DEVICE_UNAVAILABLE")
    output = _remote_hdc(client, ["-t", HDC_TARGET, "shell", "echo", PROBE_MARKER],
                         timeout=echo_timeout, error_code="E_DEVICE_UNAVAILABLE")
    if PROBE_MARKER not in output or BAD_HDC_OUTPUT.search(output):
        _fail("E_DEVICE_UNAVAILABLE", "未能通过设备 shell 往返校验；未上传或安装升级文件。")


def _phone_sha256(client, phone_path: str) -> str:
    output = _remote_hdc(client, ["-t", HDC_TARGET, "shell", "sha256sum", phone_path], timeout=35)
    match = re.search(r"(?m)^\s*([0-9a-fA-F]{64})\s+", output)
    if not match:
        _fail("E_DEVICE_HASH", "设备未返回有效 SHA256；升级已停止。")
    return match.group(1).lower()


def _verify_phone_chunks(client, expected: list[tuple[str, str]]) -> None:
    if not 1 <= len(expected) <= CHUNK_HASH_BATCH or len({path for path, _ in expected}) != len(expected):
        _fail("E_DEVICE_HASH", "设备分块散列清单无效；安装已停止。")
    paths = [path for path, _ in expected]
    output = _remote_hdc(client, ["-t", HDC_TARGET, "shell", "sha256sum", *paths], timeout=35)
    lines = [line for line in output.splitlines() if line.strip()]
    if len(lines) != len(expected):
        _fail("E_DEVICE_HASH", "设备分块 SHA256 回执缺失或多余；安装已停止。")
    wanted = dict(expected)
    seen = set()
    for line in lines:
        match = re.fullmatch(r"([0-9a-fA-F]{64})  (/.+)", line)
        if not match or match.group(2) not in wanted or match.group(2) in seen:
            _fail("E_DEVICE_HASH", "设备分块 SHA256 回执路径无效；安装已停止。")
        seen.add(match.group(2))
        if match.group(1).lower() != wanted[match.group(2)]:
            _fail("E_DEVICE_HASH", "设备分块 SHA256 不匹配；安装已停止。")
    if seen != set(wanted):
        _fail("E_DEVICE_HASH", "设备分块 SHA256 回执不完整；安装已停止。")


def _write_script(remote_dir: str, remote_hap: str, bundle_name=BUNDLE_NAME) -> bytes:
    result_path = remote_dir + "/upgrade-result.txt"
    install_log = remote_dir + "/install.log"
    dump_log = remote_dir + "/bm-dump.log"
    launch_log = remote_dir + "/launch.log"
    if (not isinstance(bundle_name, str) or len(bundle_name) > 255 or not BUNDLE_PATTERN.fullmatch(bundle_name)):
        _fail('E_HAP_IDENTITY', '无效的 Courier 包名。')
    bundle = shlex.quote(bundle_name)
    ability = shlex.quote(MAIN_ABILITY)
    hap = shlex.quote(remote_hap)
    result = shlex.quote(result_path)
    install = shlex.quote(install_log)
    dump = shlex.quote(dump_log)
    launch = shlex.quote(launch_log)
    script = "\n".join((
        "#!/system/bin/sh",
        "set +e",
        f"HAP={hap}",
        f"BUNDLE={bundle}",
        f"RESULT={result}",
        f"INSTALL_LOG={install}",
        f"DUMP_LOG={dump}",
        f"LAUNCH_LOG={launch}",
        "# Give the controller five seconds to switch the Relay TLS endpoint and save its receipt.",
        "sleep 5",
        "bm install -r -p \"$HAP\" > \"$INSTALL_LOG\" 2>&1",
        "INSTALL_RC=$?",
        "if [ \"$INSTALL_RC\" -ne 0 ] || grep -Eiq '\\[Fail\\]|device not found|failed|failure|error|permission[[:space:]]+denied' \"$INSTALL_LOG\"; then",
        "  if [ \"$INSTALL_RC\" -eq 0 ]; then INSTALL_RC=1; fi",
        "  printf 'INSTALL_EXIT=%s\\nLAUNCH_EXIT=NOT_RUN\\n' \"$INSTALL_RC\" > \"$RESULT\"",
        "  exit 1",
        "fi",
        "# HDC exit status and explicit failure output gate install; host bm dump verifies identity/version.",
        "printf 'INSTALL_EXIT=0\\nVERIFY_EXIT=PENDING_HOST\\n' > \"$RESULT\"",
        "bm dump -n \"$BUNDLE\" > \"$DUMP_LOG\" 2>&1",
        ":",
        f"aa start -b \"$BUNDLE\" -a {ability} > \"$LAUNCH_LOG\" 2>&1",
        "LAUNCH_RC=$?",
        "if [ \"$LAUNCH_RC\" -ne 0 ] || grep -Eiq '\\[Fail\\]|device not found|failed|failure|error|permission[[:space:]]+denied' \"$LAUNCH_LOG\"; then",
        "  if [ \"$LAUNCH_RC\" -eq 0 ]; then LAUNCH_RC=1; fi",
        "  printf 'LAUNCH_EXIT=%s\\n' \"$LAUNCH_RC\" >> \"$RESULT\"",
        "  exit 1",
        "fi",
        "printf 'LAUNCH_EXIT=0\\n' >> \"$RESULT\"",
        "exit 0",
        "",
    ))
    return script.encode("utf-8")


def _read_dispatched_receipt(path_value, bundle_name=BUNDLE_NAME) -> tuple[Path, dict]:
    receipt_path = _receipt_path(path_value)
    try:
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        _fail("E_UPGRADE_RECEIPT", "升级回执无效，无法验证设备安装。")
    if not isinstance(receipt, dict) or receipt.get("version") != 1:
        _fail("E_UPGRADE_RECEIPT", "升级回执版本无效，无法验证设备安装。")
    if (not isinstance(bundle_name, str) or len(bundle_name) > 255 or not BUNDLE_PATTERN.fullmatch(bundle_name)) or receipt.get('bundleName') != bundle_name:
        _fail("E_UPGRADE_RECEIPT", "升级回执与指定包名不一致。")
    if receipt.get("status") == "verified":
        actual = receipt.get('actualApplicationInfo')
        version, code = receipt.get('versionName'), receipt.get('versionCode')
        if (not isinstance(version, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', version) or
                type(code) is not int or code < 1 or not isinstance(actual, dict) or
                actual != {'bundleName': bundle_name, 'versionName': version, 'versionCode': code}):
            _fail("E_UPGRADE_RECEIPT", "已验证回执的设备身份不一致。")
        return receipt_path, receipt
    if receipt.get("status") not in ("dispatched", "verification_pending"):
        _fail("E_UPGRADE_RECEIPT", "此回执不是可继续验证的升级派发记录。")
    bundle = receipt.get("bundleName")
    version = receipt.get("versionName")
    code = receipt.get("versionCode")
    digest = receipt.get("sha256")
    result_path = receipt.get("remoteResultPath")
    hap_path = receipt.get("remoteHapPath")
    if (bundle != bundle_name or not isinstance(version, str) or
            not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", version) or
            type(code) is not int or code < 1 or
            not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest)):
        _fail("E_UPGRADE_RECEIPT", "升级回执不符合 Courier 目标版本约束。")
    match = re.fullmatch(re.escape(PHONE_TMP_ROOT) + r"-([a-f0-9]{24})/upgrade-result\.txt", result_path or "")
    if not match or hap_path != result_path.rsplit("/", 1)[0] + "/courier.hap":
        _fail("E_UPGRADE_RECEIPT", "升级回执中的设备路径无效。")
    return receipt_path, receipt


def _parse_install_result(output: str) -> dict | None:
    if NO_SUCH_FILE.search(output):
        return None
    entries = {}
    for line in output.splitlines():
        line = line.strip()
        if not line:
            continue
        if "=" not in line:
            _fail("E_UPGRADE_RESULT", "设备安装回执格式无效。")
        key, value = line.split("=", 1)
        if key not in {"INSTALL_EXIT", "VERIFY_EXIT", "LAUNCH_EXIT"} or key in entries:
            _fail("E_UPGRADE_RESULT", "设备安装回执字段无效。")
        entries[key] = value
    if not entries:
        return None
    install_text = entries.get("INSTALL_EXIT")
    if install_text is None or install_text == "":
        return None
    if not re.fullmatch(r"-?\d+", install_text):
        _fail("E_UPGRADE_RESULT", "设备安装回执中的安装状态无效。")
    install_exit = int(install_text)
    if install_exit != 0:
        return {"installExit": install_exit, "launchExit": entries.get("LAUNCH_EXIT", "NOT_REPORTED")}
    if entries.get("VERIFY_EXIT") not in (None, "PENDING_HOST"):
        _fail("E_UPGRADE_RESULT", "设备安装回执中的验证状态无效。")
    launch_text = entries.get("LAUNCH_EXIT")
    if launch_text is None or launch_text == "":
        return None
    if launch_text == "NOT_RUN":
        return {"installExit": install_exit, "launchExit": launch_text}
    if not re.fullmatch(r"-?\d+", launch_text):
        _fail("E_UPGRADE_RESULT", "设备安装回执中的启动状态无效。")
    return {"installExit": install_exit, "launchExit": int(launch_text)}


def _installed_application_info(output: str) -> dict:
    start = output.find("{")
    if start < 0:
        _fail("E_UPGRADE_VERIFY_OUTPUT", "设备未返回应用版本信息。")
    try:
        document = json.loads(output[start:])
    except (TypeError, ValueError):
        _fail("E_UPGRADE_VERIFY_OUTPUT", "设备返回的应用版本信息无效。")
    app = document.get("applicationInfo") if isinstance(document, dict) else None
    if not isinstance(app, dict):
        _fail("E_UPGRADE_VERIFY_OUTPUT", "设备返回的应用版本信息缺少 applicationInfo。")
    bundle = app.get("bundleName")
    name = app.get("versionName")
    code = app.get("versionCode")
    if (not isinstance(bundle, str) or not isinstance(name, str) or type(code) is not int or
            code < 1):
        _fail("E_UPGRADE_VERIFY_OUTPUT", "设备返回的应用版本字段无效。")
    return {"bundleName": bundle, "versionName": name, "versionCode": code}


def _save_verification(receipt_path: Path, receipt: dict) -> None:
    receipt["verifiedAt"] = int(time.time() * 1000)
    _write_receipt(receipt_path, receipt)


def wait_for_upgrade(receiptPath, timeout=300, client=None, *, poll_interval=2, bundle_name=BUNDLE_NAME):
    """Verify one already-dispatched install; this never starts or repeats installation."""
    if isinstance(timeout, bool) or not isinstance(timeout, int) or not 1 <= timeout <= 300:
        _fail("E_UPGRADE_WAIT_LIMIT", "验证等待时间必须是 1 至 300 秒。")
    if isinstance(poll_interval, bool) or not isinstance(poll_interval, (int, float)) or poll_interval <= 0:
        _fail("E_UPGRADE_WAIT_LIMIT", "验证轮询间隔无效。")
    receipt_path, receipt = _read_dispatched_receipt(receiptPath, bundle_name)
    if receipt.get("status") == "verified":
        return receipt
    receipt["status"] = "verification_pending"
    receipt.pop("verificationError", None)
    _write_receipt(receipt_path, receipt)

    owned_client = client is None
    if client is None:
        try:
            client = ssh.connect()
        except Exception:
            receipt["verificationError"] = "E_DEVICE_UNAVAILABLE"
            _write_receipt(receipt_path, receipt)
            _fail("E_DEVICE_UNAVAILABLE", "无法恢复设备管理连接；升级仍待验证。")

    deadline = time.monotonic() + timeout
    last_actual = None
    try:
        while True:
            try:
                _probe_device(client, fast=True)
                result_output = _remote_hdc(client,
                    ["-t", HDC_TARGET, "shell", "cat", receipt["remoteResultPath"]],
                    timeout=8, error_code="E_DEVICE_UNAVAILABLE", allow_missing_file=True)
                installer = _parse_install_result(result_output)
                if installer is not None:
                    receipt["installerResult"] = installer
                    if installer["installExit"] != 0:
                        receipt["status"] = "failed"
                        receipt["verificationError"] = "E_UPGRADE_INSTALL"
                        _write_receipt(receipt_path, receipt)
                        _fail("E_UPGRADE_INSTALL", "设备安装回执报告安装失败；没有重试安装。")
                    if installer["launchExit"] == "NOT_RUN":
                        receipt["status"] = "failed"
                        receipt["verificationError"] = "E_UPGRADE_LAUNCH"
                        _write_receipt(receipt_path, receipt)
                        _fail("E_UPGRADE_LAUNCH", "应用未能启动；没有重试安装。")
                    if isinstance(installer["launchExit"], int) and installer["launchExit"] != 0:
                        receipt["status"] = "failed"
                        receipt["verificationError"] = "E_UPGRADE_LAUNCH"
                        _write_receipt(receipt_path, receipt)
                        _fail("E_UPGRADE_LAUNCH", "应用启动命令失败；没有重试安装。")
                    if installer["launchExit"] == 0:
                        dump = _remote_hdc(client,
                            ["-t", HDC_TARGET, "shell", "bm", "dump", "-n", bundle_name],
                            timeout=15, error_code="E_DEVICE_UNAVAILABLE")
                        try:
                            actual = _installed_application_info(dump)
                        except UpgradeError as error:
                            if error.code != "E_UPGRADE_VERIFY_OUTPUT":
                                raise
                            actual = None
                        if actual is not None:
                            expected = {"bundleName": receipt["bundleName"],
                                        "versionName": receipt["versionName"],
                                        "versionCode": receipt["versionCode"]}
                            if actual == expected:
                                receipt["status"] = "verified"
                                receipt["actualApplicationInfo"] = actual
                                receipt["verificationError"] = None
                                _save_verification(receipt_path, receipt)
                                return receipt
                            last_actual = actual
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    if last_actual is not None:
                        receipt["status"] = "verification_failed"
                        receipt["actualApplicationInfo"] = last_actual
                        receipt["verificationError"] = "E_UPGRADE_VERSION_MISMATCH"
                        _write_receipt(receipt_path, receipt)
                        _fail("E_UPGRADE_VERSION_MISMATCH", "设备实际包版本与目标不一致；安装结果未确认成功。")
                    receipt["status"] = "verification_pending"
                    receipt["verificationError"] = "E_UPGRADE_VERIFY_TIMEOUT"
                    _write_receipt(receipt_path, receipt)
                    _fail("E_UPGRADE_VERIFY_TIMEOUT", "等待设备重连或安装回执超时；升级仍待验证，未重复安装。")
                time.sleep(min(poll_interval, remaining))
            except UpgradeError as error:
                if error.code in {"E_UPGRADE_INSTALL", "E_UPGRADE_LAUNCH", "E_UPGRADE_VERSION_MISMATCH",
                                  "E_UPGRADE_VERIFY_TIMEOUT"}:
                    raise
                if error.code != "E_DEVICE_UNAVAILABLE":
                    receipt["status"] = "verification_pending"
                    receipt["verificationError"] = error.code
                    _write_receipt(receipt_path, receipt)
                    raise
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    receipt["status"] = "verification_pending"
                    receipt["verificationError"] = "E_UPGRADE_VERIFY_TIMEOUT"
                    _write_receipt(receipt_path, receipt)
                    _fail("E_UPGRADE_VERIFY_TIMEOUT", "等待设备重连超时；升级仍待验证，未重复安装。")
                time.sleep(min(poll_interval, remaining))
    finally:
        if owned_client:
            try: client.close()
            except Exception: pass


def _sftp_write(sftp, path: str, content: bytes) -> None:
    try:
        with sftp.open(path, "wb") as remote:
            remote.write(content)
        sftp.chmod(path, 0o600)
    except Exception:
        _fail("E_REMOTE_STORAGE", "无法安全准备服务器临时文件。")


def _ensure_server_private(sftp) -> None:
    for directory in ("/opt/harmony-factory", "/opt/harmony-factory/relay", SERVER_PRIVATE):
        created = False
        try:
            attributes = sftp.lstat(directory)
        except OSError as error:
            if not isinstance(error, FileNotFoundError) and error.errno != errno.ENOENT:
                _fail("E_REMOTE_STORAGE", "无法核对 Relay 私有临时目录。")
            try:
                sftp.mkdir(directory)
                created = True
                attributes = sftp.lstat(directory)
            except Exception:
                _fail("E_REMOTE_STORAGE", "无法准备 Relay 私有临时目录。")
        if not isinstance(attributes.st_mode, int) or not stat.S_ISDIR(attributes.st_mode):
            _fail("E_REMOTE_STORAGE", "Relay 私有临时目录类型无效。")
        if directory != SERVER_PRIVATE:
            continue
        if created:
            try:
                sftp.chmod(directory, 0o700)
                attributes = sftp.lstat(directory)
            except Exception:
                _fail("E_REMOTE_STORAGE", "无法设置 Relay 私有目录权限。")
            if not stat.S_ISDIR(attributes.st_mode) or stat.S_IMODE(attributes.st_mode) != 0o700:
                _fail("E_REMOTE_STORAGE", "Relay 私有目录权限无效。")
        elif stat.S_IMODE(attributes.st_mode) not in (0o700, 0o1770):
            _fail("E_REMOTE_STORAGE", "Relay 私有目录权限无效。")


def _cleanup_remote(sftp, directory: str) -> None:
    try:
        for name in sftp.listdir(directory):
            try:
                sftp.remove(directory + "/" + name)
            except Exception:
                pass
    except Exception:
        pass
    try:
        sftp.rmdir(directory)
    except Exception:
        pass


def _best_effort_phone_cleanup(client, phone_dir: str) -> None:
    try:
        _remote_hdc(client, ["-t", HDC_TARGET, "shell", "rm", "-r", phone_dir], timeout=20)
    except UpgradeError:
        pass


def check_upgrade(hap, expectedVersion, expectedCode, *, baseline_hap, baseline_sha256, deveco_home, required_acls=(), bundle_name=BUNDLE_NAME):
    try:
        result = verify_upgrade(baseline_hap, hap, baseline_sha256, deveco_home, required_acls, bundle_name=bundle_name)
    except ArtifactError as error:
        _fail(error.code, str(error))
    if result['version'] != expectedVersion or result['versionCode'] != expectedCode:
        _fail('E_HAP_IDENTITY', '候选包版本与指定目标不一致。')
    return result


def dispatch_upgrade(hap, expectedVersion, expectedCode, receiptPath, client=None, *, baseline_hap, baseline_sha256, deveco_home, required_acls=(), bundle_name=BUNDLE_NAME, phone_package_id=None):
    if phone_package_id is not None and (not isinstance(phone_package_id, str) or not re.fullmatch(r"[a-f0-9]{64}", phone_package_id)):
        _fail("E_PACKAGE_RECEIPT", "Invalid package identifier.")
    hap_path = Path(hap).expanduser()
    checked = check_upgrade(hap_path, expectedVersion, expectedCode, baseline_hap=baseline_hap,
                            baseline_sha256=baseline_sha256, deveco_home=deveco_home, required_acls=required_acls, bundle_name=bundle_name)
    metadata = _pack_info(hap_path, expectedVersion, expectedCode, bundle_name)
    full_digest, size = _digest_file(hap_path)
    if full_digest != checked['sha256'] or _digest_file(Path(baseline_hap))[0] != baseline_sha256.lower():
        _fail('E_HAP_CHANGED', '本机 HAP 在检查后发生变化。')
    receipt_path = _receipt_path(receiptPath)

    owned_client = client is None
    if client is None:
        try:
            client = ssh.connect()
        except Exception:
            _fail("E_UPDATE_PRE_DISPATCH", "无法连接自有计算工作室；未上传或安装升级文件。")

    remote_dir = None
    sftp = None
    phone_dir = None
    dispatched = False
    try:
        try:
            _probe_device(client)
        except UpgradeError:
            if isinstance(client, LocalHdcClient):
                _fail('E_UPDATE_PRE_DISPATCH', '设备探测失败；未上传或安装升级文件。')
            raise
        if _digest_file(hap_path)[0] != full_digest or _digest_file(Path(baseline_hap))[0] != baseline_sha256.lower():
            _fail('E_HAP_CHANGED', '本机 HAP 在传输前发生变化。')
        sftp = client.open_sftp()
        if isinstance(client, LocalHdcClient):
            parent=receipt_path.parent
            parent_stat=parent.lstat()
            if not stat.S_ISDIR(parent_stat.st_mode) or parent.is_symlink() or parent_stat.st_uid!=os.getuid() or parent_stat.st_mode&0o022:
                _fail('E_REMOTE_STORAGE', '更新临时目录不可用。')
            remote_dir=tempfile.mkdtemp(prefix='.courier-upgrade-',dir=parent)
        else:
            _ensure_server_private(sftp)
            remote_dir = SERVER_PRIVATE + "/.courier-upgrade-" + secrets.token_hex(12)
            sftp.mkdir(remote_dir)
            sftp.chmod(remote_dir, 0o700)
        phone_dir = PHONE_TMP_ROOT + "-" + secrets.token_hex(12)
        phone_chunks = phone_dir + "/chunks"
        phone_hap = phone_dir + "/courier.hap"
        phone_script = phone_dir + "/install-upgrade.sh"
        phone_result = phone_dir + "/upgrade-result.txt"

        _remote_hdc(client, ["-t", HDC_TARGET, "shell", "mkdir", phone_dir], timeout=25)
        if phone_package_id is not None:
            phone_source = './data/storage/el2/base/haps/entry/files/install-packages/' + phone_package_id + '.hap'
            _remote_hdc(client, ['-t', HDC_TARGET, 'shell', '-b', bundle_name, 'cp', phone_source, phone_hap], timeout=120)
            phone_size = _remote_hdc(client, ['-t', HDC_TARGET, 'shell', 'stat', '-c', '%s', phone_hap], timeout=35)
            if not re.fullmatch(r'\s*[0-9]+\s*', phone_size) or int(phone_size.strip()) != size or _phone_sha256(client, phone_hap) != full_digest:
                _fail('E_DEVICE_HASH', 'Downloaded package hash mismatch.')
        else:
            _remote_hdc(client, ["-t", HDC_TARGET, "shell", "mkdir", phone_chunks], timeout=25)
            full = hashlib.sha256()
            count = 0
            pending_hashes = []
            with hap_path.open("rb") as source:
                while True:
                    chunk = source.read(CHUNK_BYTES)
                    if not chunk:
                        break
                    full.update(chunk)
                    server_chunk = remote_dir + "/part-%06d" % count
                    phone_chunk = phone_chunks + "/part-%06d" % count
                    _sftp_write(sftp, server_chunk, chunk)
                    _remote_hdc(client, ["-t", HDC_TARGET, "file", "send", server_chunk, phone_chunk], timeout=60)
                    pending_hashes.append((phone_chunk, hashlib.sha256(chunk).hexdigest()))
                    if len(pending_hashes) == CHUNK_HASH_BATCH:
                        _verify_phone_chunks(client, pending_hashes)
                        pending_hashes.clear()
                    count += 1
            if pending_hashes:
                _verify_phone_chunks(client, pending_hashes)
            if full.hexdigest() != full_digest:
                _fail("E_HAP_CHANGED", "本机 HAP 在传输期间发生变化；安装已停止。")

            join_command = f"cat {shlex.quote(phone_chunks)}/part-* > {shlex.quote(phone_hap)}"
            _remote_hdc(client, ["-t", HDC_TARGET, "shell", join_command], timeout=60)
            if _phone_sha256(client, phone_hap) != full_digest:
                _fail("E_DEVICE_HASH", "设备重组 HAP 的 SHA256 不匹配；安装已停止。")

        script = _write_script(phone_dir, phone_hap, bundle_name)
        script_server_path = remote_dir + "/upgrade.sh"
        if phone_package_id is not None:
            # The HAP is already verified in the client's HTTPS cache. Keep its
            # small generated launcher on the command channel as well: emulator
            # HDC bridges can support shell while their file channel stalls.
            if len(script) > 8192:
                _fail('E_DEVICE_SCRIPT', '设备安装脚本超出传输边界。')
            encoded = base64.b64encode(script).decode('ascii')
            command = 'umask 077; printf %s ' + shlex.quote(encoded) + ' | base64 -d > ' + shlex.quote(phone_script)
            _remote_hdc(client, ['-t', HDC_TARGET, 'shell', command], timeout=40)
        else:
            _sftp_write(sftp, script_server_path, script)
            _remote_hdc(client, ["-t", HDC_TARGET, "file", "send", script_server_path, phone_script], timeout=40)
        if _phone_sha256(client, phone_script) != hashlib.sha256(script).hexdigest():
            _fail("E_DEVICE_HASH", "设备安装脚本 SHA256 不匹配；未派发安装。")

        dispatch_shell = (
            f"setsid nohup sh {shlex.quote(phone_script)} </dev/null "
            f">{shlex.quote(phone_dir + '/dispatch.log')} 2>&1 & "
            f"echo {DISPATCH_MARKER}"
        )
        response = _remote_hdc(client, ["-t", HDC_TARGET, "shell", dispatch_shell], timeout=35,
                               error_code="E_DEVICE_UNAVAILABLE")
        if DISPATCH_MARKER not in response or BAD_HDC_OUTPUT.search(response):
            _fail("E_DEVICE_UNAVAILABLE", "设备未确认独立安装任务已派发；请重连后检查。")
        dispatched = True

        receipt = {
            "version": 1,
            "status": "dispatched",
            "bundleName": metadata["bundleName"],
            "versionName": metadata["version"],
            "versionCode": metadata["versionCode"],
            "sha256": full_digest,
            "sizeBytes": size,
            "hapPath": str(hap_path.resolve()),
            "remoteHapPath": phone_hap,
            "remoteResultPath": phone_result,
            "dispatchedAt": int(time.time() * 1000),
        }
        _write_receipt(receipt_path, receipt)
        return receipt
    except UpgradeError:
        if phone_dir and not dispatched:
            _best_effort_phone_cleanup(client, phone_dir)
        raise
    except Exception:
        if phone_dir and not dispatched:
            _best_effort_phone_cleanup(client, phone_dir)
        _fail("E_DEVICE_UNAVAILABLE", "升级任务未能安全派发；请检查设备代理后重试。")
    finally:
        if sftp is not None and remote_dir:
            _cleanup_remote(sftp, remote_dir)
            try:
                sftp.close()
            except Exception:
                pass
        if owned_client and client is not None:
            try:
                client.close()
            except Exception:
                pass


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Dispatch and verify a Courier HAP upgrade through the local HDC proxy")
    parser.add_argument("--hap")
    parser.add_argument("--bundle", default=BUNDLE_NAME)
    parser.add_argument("--version")
    parser.add_argument("--version-code", type=int)
    parser.add_argument("--receipt")
    parser.add_argument("--baseline-hap")
    parser.add_argument("--baseline-sha256")
    parser.add_argument("--deveco-home")
    parser.add_argument("--require-acl", action="append", default=[])
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--verify-receipt", action="store_true",
                        help="verify an existing dispatched receipt without starting another install")
    parser.add_argument("--wait", nargs="?", const=300, type=int, metavar="SECONDS",
                        help="wait up to 300 seconds for device reconnect and strict install verification")
    args = parser.parse_args(argv)
    if args.wait is not None and not 1 <= args.wait <= 300:
        parser.error("--wait 必须是 1 至 300 秒")
    if args.verify_receipt:
        if any(value is not None for value in (args.hap, args.version, args.version_code, args.baseline_hap, args.baseline_sha256, args.deveco_home)) or args.check_only or args.require_acl or not args.receipt:
            parser.error("--verify-receipt requires --receipt and cannot be combined with dispatch arguments")
        try:
            receipt = wait_for_upgrade(args.receipt, timeout=args.wait if args.wait is not None else 300, bundle_name=args.bundle)
        except UpgradeError as error:
            print(f"{error.code}: {error}", file=sys.stderr)
            return 1
        except Exception:
            print("E_UPGRADE_FAILED: 无法验证已派发的升级。", file=sys.stderr)
            return 1
        print(f"Courier {receipt['versionName']} ({receipt['versionCode']}) 已验证安装。")
        return 0
    if not args.hap or not args.version or args.version_code is None or not args.baseline_hap or not args.baseline_sha256 or not args.deveco_home or (not args.check_only and not args.receipt):
        parser.error("需要候选包、版本、基线包、基线 SHA256 和 DevEco 路径；派发还需要回执")
    if args.check_only and (args.receipt or args.wait is not None):
        parser.error("--check-only 不能与回执或等待选项组合")
    try:
        if args.check_only:
            result = check_upgrade(args.hap, args.version, args.version_code, baseline_hap=args.baseline_hap,
                                   baseline_sha256=args.baseline_sha256, deveco_home=args.deveco_home,
                                   required_acls=args.require_acl, bundle_name=args.bundle)
            print(json.dumps(result, ensure_ascii=False))
            return 0
        receipt = dispatch_upgrade(args.hap, args.version, args.version_code, args.receipt,
                                   baseline_hap=args.baseline_hap, baseline_sha256=args.baseline_sha256,
                                   deveco_home=args.deveco_home, required_acls=args.require_acl, bundle_name=args.bundle)
        if args.wait is not None:
            receipt = wait_for_upgrade(args.receipt, timeout=args.wait, bundle_name=args.bundle)
    except UpgradeError as error:
        print(f"{error.code}: {error}", file=sys.stderr)
        return 1
    except Exception:
        print("E_UPGRADE_FAILED: 升级任务未能安全派发。", file=sys.stderr)
        return 1
    if receipt.get("status") == "verified":
        print(f"Courier {receipt['versionName']} ({receipt['versionCode']}) 已验证安装。")
    else:
        print(f"升级任务已派发；回执：{args.receipt}。安装结果需设备重连后验证。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
