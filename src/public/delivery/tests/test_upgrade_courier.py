"""Pure local fixtures for dispatching Courier upgrades; no SSH node or device is used."""

import hashlib
import base64
import io
import json
from pathlib import Path
import re
import shlex
import stat
import tempfile
import unittest
import zipfile
from types import SimpleNamespace
from unittest.mock import patch

from harmony_delivery import upgrade_courier as upgrade


class LocalHdcTests(unittest.TestCase):
    def test_local_hdc_executes_argument_vector_without_ssh(self):
        result=SimpleNamespace(stdout='fixture-probe\n',stderr='',returncode=0)
        with patch.object(upgrade.subprocess,'run',return_value=result) as run, patch.object(upgrade.ssh,'run') as ssh_run:
            self.assertIn('fixture-probe',upgrade._remote_hdc(upgrade.LocalHdcClient(),['-t',upgrade.HDC_TARGET,'shell','echo','fixture-probe']))
            self.assertEqual(run.call_args.args[0],[upgrade.HDC,'-t',upgrade.HDC_TARGET,'shell','echo','fixture-probe'])
            self.assertFalse(run.call_args.kwargs['shell']);ssh_run.assert_not_called()


class RemoteFiles(dict):
    def __init__(self):
        super().__init__()
        self.writes = []


class RemoteWriter(io.BytesIO):
    def __init__(self, store, path):
        super().__init__()
        self.store = store
        self.path = path

    def close(self):
        if not self.closed:
            data = self.getvalue()
            self.store[self.path] = data
            self.store.writes.append((self.path, len(data)))
        super().close()


class FakeSftp:
    def __init__(self, events):
        self.events = events
        self.files = RemoteFiles()
        self.directories = set()
        self.modes = {}
        self.kinds = {}
        self.closed = False

    def mkdir(self, path):
        self.events.append(("sftp-mkdir", path))
        self.directories.add(path)

    def stat(self, path):
        return self.lstat(path)

    def lstat(self, path):
        if path not in self.directories:
            raise FileNotFoundError(path)
        return SimpleNamespace(st_mode=self.kinds.get(path, stat.S_IFDIR) | self.modes.get(path, 0o755))

    def chmod(self, path, mode):
        self.modes[path] = mode

    def open(self, path, mode):
        self.events.append(("sftp-open", path))
        return RemoteWriter(self.files, path)

    def listdir(self, directory):
        prefix = directory.rstrip("/") + "/"
        return [path[len(prefix):] for path in self.files if path.startswith(prefix)]

    def remove(self, path):
        self.files.pop(path, None)

    def rmdir(self, path):
        self.directories.discard(path)

    def close(self):
        self.closed = True


class FakeClient:
    def __init__(self, *, bad_probe=False, corrupt_chunk=False, fail_send=False,
                 remove_no_connection=False, permission_denied=False, hash_reply_fault=None, corrupt_script=False):
        self.events = []
        self.sftp = FakeSftp(self.events)
        self.device_files = {}
        self.bad_probe = bad_probe
        self.corrupt_chunk = corrupt_chunk
        self.corrupt_script = corrupt_script
        self.fail_send = fail_send
        self.remove_no_connection = remove_no_connection
        self.connected = not remove_no_connection
        self.permission_denied = permission_denied
        self.hash_reply_fault = hash_reply_fault
        self.sha_calls = []
        self.sftp_opened = False
        self.closed = False
        self.commands = []
        self.outputs = []
        self.install_script = b""

    def open_sftp(self):
        self.sftp_opened = True
        self.events.append(("open-sftp", ""))
        return self.sftp

    def close(self):
        self.closed = True

    def run(self, command, timeout=60):
        self.commands.append(command)
        self.events.append(("ssh-run", command))
        body = command.split("; rc=$?;", 1)[0]
        argv = shlex.split(body)
        self.assert_command_wrapper(argv)
        hdc_args = argv[2 + 1:]
        output = ""
        exit_code = 0

        # HDC help syntax is `tconn <ip:port> -remove`; endpoint precedes the option.
        if hdc_args[:3] == ["tconn", upgrade.HDC_TARGET, "-remove"]:
            if self.remove_no_connection:
                output = "[Fail] no existing connection"
                exit_code = 1
        elif hdc_args[:1] == ["tconn"]:
            self.connected = True
        elif hdc_args[:3] == ["-t", upgrade.HDC_TARGET, "shell"] and hdc_args[3:4] == ["echo"]:
            if self.bad_probe or not self.connected:
                output = "[Fail] Device not found"
            else:
                output = hdc_args[4] + "\n"
                if self.permission_denied:
                    output += "Permission denied\n"
        elif hdc_args[:4] == ["-t", upgrade.HDC_TARGET, "shell", "mkdir"]:
            pass
        elif hdc_args[:4] == ['-t', upgrade.HDC_TARGET, 'shell', '-b'] and hdc_args[5] == 'cp':
            self.device_files[hdc_args[7]] = self.device_files[hdc_args[6]]
        elif hdc_args[:6] == ['-t', upgrade.HDC_TARGET, 'shell', 'stat', '-c', '%s']:
            output = str(len(self.device_files[hdc_args[6]])) + '\n'
        elif hdc_args[:3] == ['-t', upgrade.HDC_TARGET, 'shell'] and hdc_args[3].startswith('umask 077; printf %s '):
            fields=shlex.split(hdc_args[3]);data=base64.b64decode(fields[4],validate=True)
            if self.corrupt_script:data+=b'corrupt'
            self.device_files[fields[-1]]=data;self.install_script=data
        elif hdc_args[:4] == ["-t", upgrade.HDC_TARGET, "file", "send"]:
            source, destination = hdc_args[4], hdc_args[5]
            data = self.sftp.files[source]
            if self.corrupt_chunk and destination.endswith("part-000000"):
                data += b"corrupt"
            self.device_files[destination] = data
            if destination.endswith("install-upgrade.sh"):
                self.install_script = data
            if self.fail_send:
                output = "[Fail] file transfer rejected"
        elif hdc_args[:4] == ["-t", upgrade.HDC_TARGET, "shell", "sha256sum"]:
            paths = hdc_args[4:]
            self.sha_calls.append(paths)
            lines = [hashlib.sha256(self.device_files[path]).hexdigest() + "  " + path for path in paths]
            if len(paths) > 1 and self.hash_reply_fault == 'missing':
                lines.pop()
            elif len(paths) > 1 and self.hash_reply_fault == 'duplicate':
                lines[1] = lines[0]
            elif len(paths) > 1 and self.hash_reply_fault == 'wrong_path':
                lines[0] = lines[0].split('  ', 1)[0] + '  /tmp/wrong-part'
            output = '\n'.join(lines) + '\n'
        elif hdc_args[:3] == ["-t", upgrade.HDC_TARGET, "shell"] and hdc_args[3].startswith("cat "):
            command_text = hdc_args[3]
            match = re.fullmatch(r"cat (.+)/part-\* > (.+)", command_text)
            assert match, command_text
            prefix = shlex.split(match.group(1))[0]
            destination = shlex.split(match.group(2))[0]
            chunks = sorted((path, data) for path, data in self.device_files.items()
                            if path.startswith(prefix + "/part-"))
            self.device_files[destination] = b"".join(data for _, data in chunks)
        elif hdc_args[:3] == ["-t", upgrade.HDC_TARGET, "shell"] and "setsid nohup sh" in hdc_args[3]:
            output = upgrade.DISPATCH_MARKER + "\n"
        elif hdc_args[:5] == ["-t", upgrade.HDC_TARGET, "shell", "rm", "-r"]:
            pass
        else:
            raise AssertionError("unexpected HDC operation")

        self.outputs.append(output)
        return output + f"\n__COURIER_HDC_EXIT:{exit_code}__\n", ""

    @staticmethod
    def assert_command_wrapper(argv):
        assert argv[0] == "timeout"
        assert argv[2] == upgrade.HDC
        if "-t" in argv:
            index = argv.index("-t")
            assert argv[index + 1] == upgrade.HDC_TARGET


class CourierUpgradeTests(unittest.TestCase):
    def test_firstconnect_target_and_receipt_are_bound(self):
        bundle = 'com.harmonyfactory.courier.firstconnect'
        self.write_hap(self.hap, bundle=bundle, version='1.6.0', code=1000012)
        self.assertEqual(upgrade._pack_info(self.hap, '1.6.0', 1000012, bundle)['bundleName'], bundle)
        with self.assertRaises(upgrade.UpgradeError):
            upgrade._pack_info(self.hap, '1.6.0', 1000012, 'com.example.courier')
        self.assertIn(bundle.encode(), upgrade._write_script('/data/local/tmp/test', '/data/local/tmp/test/a.hap', bundle))
        receipt = {'version': 1, 'status': 'verified', 'bundleName': 'com.example.courier',
                   'versionName': '1.6.0', 'versionCode': 1000012,
                   'actualApplicationInfo': {'bundleName': 'com.example.courier', 'versionName': '1.6.0', 'versionCode': 1000012}}
        self.receipt.write_text(json.dumps(receipt), encoding='utf-8')
        with self.assertRaises(upgrade.UpgradeError):
            upgrade.wait_for_upgrade(self.receipt, bundle_name=bundle)
        with patch.object(upgrade, 'verify_upgrade', return_value={'version': '1.6.0', 'versionCode': 1000012}) as verify:
            upgrade.check_upgrade(self.hap, '1.6.0', 1000012, baseline_hap=self.baseline,
                                  baseline_sha256=self.baseline_sha, deveco_home='fixture', bundle_name=bundle)
            self.assertEqual(verify.call_args.kwargs['bundle_name'], bundle)

    def test_existing_relay_private_directory_keeps_group_and_sticky_mode(self):
        sftp = FakeSftp([])
        sftp.directories.update(('/opt/harmony-factory', '/opt/harmony-factory/relay', upgrade.SERVER_PRIVATE))
        sftp.modes[upgrade.SERVER_PRIVATE] = 0o1770
        upgrade._ensure_server_private(sftp)
        self.assertEqual(sftp.modes[upgrade.SERVER_PRIVATE], 0o1770)

    def test_new_relay_private_directory_is_owner_only(self):
        events = []
        sftp = FakeSftp(events)
        sftp.directories.update(('/opt/harmony-factory', '/opt/harmony-factory/relay'))
        upgrade._ensure_server_private(sftp)
        self.assertIn(('sftp-mkdir', upgrade.SERVER_PRIVATE), events)
        self.assertEqual(sftp.modes[upgrade.SERVER_PRIVATE], 0o700)

    def test_relay_private_symlink_or_regular_file_is_rejected(self):
        for kind in (stat.S_IFLNK, stat.S_IFREG):
            sftp = FakeSftp([])
            sftp.directories.update(('/opt/harmony-factory', '/opt/harmony-factory/relay', upgrade.SERVER_PRIVATE))
            sftp.kinds[upgrade.SERVER_PRIVATE] = kind
            with self.assertRaises(upgrade.UpgradeError):
                upgrade._ensure_server_private(sftp)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.hap = self.root / "courier-signed.hap"
        self.receipt = self.root / "receipt.json"
        self.baseline = self.root / "baseline-signed.hap"
        self.baseline.write_bytes(b"baseline fixture")
        self.baseline_sha = hashlib.sha256(self.baseline.read_bytes()).hexdigest()
        self.payload = b"courier fixture payload" * 1300
        self.write_hap(self.hap, bundle=upgrade.BUNDLE_NAME, version="1.6.0", code=1000012,
                       payload=self.payload)

    @staticmethod
    def write_hap(path, *, bundle, version, code, payload=b"fixture"):
        info = {
            "summary": {"app": {"bundleName": bundle, "version": {"name": version, "code": code}}},
            "packages": [],
        }
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_STORED) as archive:
            archive.writestr("pack.info", json.dumps(info))
            archive.writestr("entry-default", payload)

    def dispatch(self, client, phone_package_id=None):
        with patch.object(upgrade.ssh, "run", side_effect=lambda connection, command, timeout=60:
                          connection.run(command, timeout=timeout)), patch.object(upgrade, 'verify_upgrade', return_value={
                              'verified': True, 'version': '1.6.0', 'versionCode': 1000012,
                              'sha256': hashlib.sha256(self.hap.read_bytes()).hexdigest()}):
            return upgrade.dispatch_upgrade(self.hap, "1.6.0", 1000012, self.receipt, client=client,
                baseline_hap=self.baseline, baseline_sha256=self.baseline_sha, deveco_home='fixture', phone_package_id=phone_package_id)

    def test_phone_download_copy_is_verified_before_dispatch(self):
        package_id = 'a' * 64
        source = './data/storage/el2/base/haps/entry/files/install-packages/' + package_id + '.hap'
        client = FakeClient()
        client.device_files[source] = self.hap.read_bytes()
        self.assertEqual(self.dispatch(client, package_id)['status'], 'dispatched')
        self.assertEqual(len([x for x in client.commands if ' file send ' in x]), 0)
        self.assertIn(b'bm install -r -p',client.install_script)
        self.assertTrue(any(' shell -b ' in x and ' cp ' in x for x in client.commands))

    def test_corrupt_command_channel_launcher_never_dispatches(self):
        package_id='c'*64;client=FakeClient(corrupt_script=True)
        client.device_files['./data/storage/el2/base/haps/entry/files/install-packages/'+package_id+'.hap']=self.hap.read_bytes()
        with self.assertRaises(upgrade.UpgradeError) as caught:self.dispatch(client,package_id)
        self.assertEqual(caught.exception.code,'E_DEVICE_HASH')
        self.assertFalse(any('setsid nohup' in x for x in client.commands))
        self.assertFalse(self.receipt.exists())

    def test_corrupt_phone_download_cannot_dispatch(self):
        package_id = 'b' * 64
        client = FakeClient()
        payload = self.hap.read_bytes()
        client.device_files['./data/storage/el2/base/haps/entry/files/install-packages/' + package_id + '.hap'] = bytes([payload[0] ^ 1]) + payload[1:]
        with self.assertRaises(upgrade.UpgradeError) as caught:
            self.dispatch(client, package_id)
        self.assertEqual(caught.exception.code, 'E_DEVICE_HASH')
        self.assertFalse(any('setsid nohup' in x for x in client.commands))

    def test_probe_precedes_upload_and_dispatch_receipt_is_scoped(self):
        client = FakeClient()
        receipt = self.dispatch(client)
        self.assertEqual(receipt["status"], "dispatched")
        self.assertEqual(receipt["bundleName"], upgrade.BUNDLE_NAME)
        self.assertEqual(receipt["versionName"], "1.6.0")
        self.assertEqual(receipt["versionCode"], 1000012)
        self.assertEqual(receipt["sha256"], hashlib.sha256(self.hap.read_bytes()).hexdigest())
        self.assertEqual(receipt["sizeBytes"], self.hap.stat().st_size)
        self.assertTrue(receipt["remoteResultPath"].startswith(upgrade.PHONE_TMP_ROOT + "-"))
        self.assertNotIn("deviceId", receipt)
        self.assertNotIn("deviceUuid", receipt)
        self.assertNotIn("token", json.dumps(receipt))
        self.assertNotIn("credential", json.dumps(receipt))
        self.assertEqual(json.loads(self.receipt.read_text(encoding="utf-8")), receipt)

        probe_index = next(i for i, item in enumerate(client.events)
                           if item[0] == "ssh-run" and upgrade.PROBE_MARKER in item[1])
        sftp_index = next(i for i, item in enumerate(client.events) if item[0] == "open-sftp")
        self.assertLess(probe_index, sftp_index)
        self.assertEqual(client.events[0][0], "ssh-run")
        self.assertIn(upgrade.PROBE_MARKER, client.commands[0])
        self.assertFalse(any(' tconn ' in command for command in client.commands))
        self.assertTrue(all(size <= upgrade.CHUNK_BYTES for _, size in client.sftp.files.writes))
        sends = [command for command in client.commands if " file send " in command]
        self.assertGreaterEqual(len(sends), 3)
        dispatch_command = next(command for command in client.commands if "setsid nohup sh" in command)
        self.assertIn("echo " + upgrade.DISPATCH_MARKER, dispatch_command)
        script_text = client.install_script.decode("utf-8")
        self.assertIn("bm install -r -p", script_text)
        self.assertIn("INSTALL_EXIT=0", script_text)
        self.assertIn("VERIFY_EXIT=PENDING_HOST", script_text)
        self.assertIn("bm dump -n", script_text)
        self.assertIn("aa start -b", script_text)
        self.assertIn("sleep 5", script_text)
        self.assertIn("switch the Relay TLS endpoint", script_text)
        self.assertLess(script_text.index("sleep 5"), script_text.index("bm install -r -p"))
        self.assertNotIn("awk", script_text)
        self.assertNotIn("grep -Fq", script_text)
        self.assertNotIn("versionCode:", script_text)
        install_failure_start = script_text.index('if [ "$INSTALL_RC"')
        install_failure_end = script_text.index("\nfi", install_failure_start)
        self.assertIn("exit 1", script_text[install_failure_start:install_failure_end])
        self.assertLess(install_failure_end, script_text.index("aa start -b"))
        self.assertNotRegex(script_text, r"(?i)grep.*install.*success|success.*install")
        self.assertIn('printf \'INSTALL_EXIT=0\\nVERIFY_EXIT=PENDING_HOST\\n\' > "$RESULT"', script_text)
        self.assertLess(script_text.index("bm dump -n"), script_text.index("aa start -b"))
        self.assertNotIn("force-stop", script_text)
        self.assertNotIn("uninstall", script_text)
        self.assertNotIn("preferences", script_text)
        self.assertFalse(any("force-stop" in command or "uninstall" in command for command in client.commands))
        self.assertFalse(any("/ca.pem" in path or "foreman-pairing" in path or "pairing-code" in path
                             for path in client.sftp.files))
        self.assertTrue(client.sftp.closed)
        self.assertFalse(client.closed, "injected clients remain owned by the caller")

    def test_empty_install_stdout_with_zero_exit_reaches_host_version_verification(self):
        script = upgrade._write_script("/private/fixture", "/private/fixture/courier.hap").decode("utf-8")
        self.assertIn('bm install -r -p "$HAP" > "$INSTALL_LOG" 2>&1', script)
        self.assertIn('if [ "$INSTALL_RC" -ne 0 ] || grep', script)
        self.assertNotRegex(script, r"(?i)grep[^\n]*success|install.*success")
        self.assertLess(script.index("INSTALL_RC=$?"), script.index("if [ \"$INSTALL_RC\" -ne 0 ]"))
        self.assertLess(script.index("printf 'INSTALL_EXIT=0"), script.index("aa start -b"))

        self._write_dispatched_receipt()
        dump = 'bm dump output\n{"applicationInfo":{"bundleName":"com.harmonyfactory.courier.firstconnect",' \
               '"versionName":"1.6.0","versionCode":1000012}}'
        with patch.object(upgrade, "_probe_device", return_value=None), \
                patch.object(upgrade, "_remote_hdc", side_effect=[
                    "INSTALL_EXIT=0\nVERIFY_EXIT=PENDING_HOST\nLAUNCH_EXIT=0\n", dump,
                ]):
            result = upgrade.wait_for_upgrade(self.receipt, timeout=5, client=object())
        self.assertEqual(result["status"], "verified")

    def test_device_probe_failure_stops_before_sftp_upload(self):
        client = FakeClient(bad_probe=True)
        with self.assertRaises(upgrade.UpgradeError) as caught:
            self.dispatch(client)
        self.assertEqual(caught.exception.code, "E_DEVICE_UNAVAILABLE")
        self.assertFalse(client.sftp_opened)
        self.assertEqual(len(client.commands), 4)
        self.assertFalse(self.receipt.exists())

    def _write_dispatched_receipt(self):
        receipt = {
            "version": 1,
            "status": "dispatched",
            "bundleName": upgrade.BUNDLE_NAME,
            "versionName": "1.6.0",
            "versionCode": 1000012,
            "sha256": "a" * 64,
            "sizeBytes": 1234,
            "remoteHapPath": upgrade.PHONE_TMP_ROOT + "-" + "b" * 24 + "/courier.hap",
            "remoteResultPath": upgrade.PHONE_TMP_ROOT + "-" + "b" * 24 + "/upgrade-result.txt",
            "dispatchedAt": 1,
        }
        self.receipt.write_text(json.dumps(receipt), encoding="utf-8")
        return receipt

    def test_wait_handles_disconnect_then_reconnect_and_verifies_application_info(self):
        receipt = self._write_dispatched_receipt()
        client = object()
        reconnect = upgrade.UpgradeError("E_DEVICE_UNAVAILABLE", "offline")
        dump = 'bm dump output\n{"applicationInfo":{"bundleName":"com.harmonyfactory.courier.firstconnect",' \
               '"versionName":"1.6.0","versionCode":1000012}}'
        with patch.object(upgrade, "_probe_device", side_effect=[reconnect, None]) as probe, \
                patch.object(upgrade, "_remote_hdc", side_effect=[
                    "INSTALL_EXIT=0\nVERIFY_EXIT=PENDING_HOST\nLAUNCH_EXIT=0\n", dump,
                ]) as hdc, patch.object(upgrade.time, "sleep", return_value=None):
            result = upgrade.wait_for_upgrade(self.receipt, timeout=5, client=client, poll_interval=0.01)
        self.assertEqual(probe.call_count, 2)
        self.assertEqual(result["status"], "verified")
        self.assertEqual(result["actualApplicationInfo"], {
            "bundleName": upgrade.BUNDLE_NAME, "versionName": "1.6.0", "versionCode": 1000012,
        })
        self.assertIsInstance(result["verifiedAt"], int)
        self.assertEqual(hdc.call_count, 2)
        self.assertTrue(all("bm install" not in str(call.args) for call in hdc.call_args_list))
        self.assertEqual(json.loads(self.receipt.read_text(encoding="utf-8"))["status"], "verified")

    def test_wait_wrong_actual_version_never_marks_verified(self):
        self._write_dispatched_receipt()
        dump = 'header\n{"applicationInfo":{"bundleName":"com.harmonyfactory.courier.firstconnect",' \
               '"versionName":"1.5.0","versionCode":1000011}}'
        with patch.object(upgrade, "_probe_device", return_value=None), \
                patch.object(upgrade, "_remote_hdc", side_effect=[
                    "INSTALL_EXIT=0\nVERIFY_EXIT=PENDING_HOST\nLAUNCH_EXIT=0\n", dump,
                ] * 4), patch.object(upgrade.time, "monotonic", side_effect=[0, 0, 2]), \
                patch.object(upgrade.time, "sleep", return_value=None):
            with self.assertRaises(upgrade.UpgradeError) as caught:
                upgrade.wait_for_upgrade(self.receipt, timeout=1, client=object(), poll_interval=0.01)
        self.assertEqual(caught.exception.code, "E_UPGRADE_VERSION_MISMATCH")
        saved = json.loads(self.receipt.read_text(encoding="utf-8"))
        self.assertEqual(saved["status"], "verification_failed")
        self.assertNotIn("verifiedAt", saved)
        self.assertEqual(saved["actualApplicationInfo"]["versionName"], "1.5.0")

    def test_wait_install_failure_does_not_retry_or_query_app_version(self):
        self._write_dispatched_receipt()
        with patch.object(upgrade, "_probe_device", return_value=None) as probe, \
                patch.object(upgrade, "_remote_hdc", return_value="INSTALL_EXIT=74\nLAUNCH_EXIT=NOT_RUN\n") as hdc:
            with self.assertRaises(upgrade.UpgradeError) as caught:
                upgrade.wait_for_upgrade(self.receipt, timeout=5, client=object())
        self.assertEqual(caught.exception.code, "E_UPGRADE_INSTALL")
        self.assertEqual(probe.call_count, 1)
        self.assertEqual(hdc.call_count, 1)
        self.assertEqual(json.loads(self.receipt.read_text(encoding="utf-8"))["status"], "failed")
        self.assertNotIn("bm install", str(hdc.call_args))

    def test_wait_connection_timeout_preserves_verification_pending(self):
        self._write_dispatched_receipt()
        unavailable = upgrade.UpgradeError("E_DEVICE_UNAVAILABLE", "offline")
        with patch.object(upgrade, "_probe_device", side_effect=unavailable), \
                patch.object(upgrade.time, "monotonic", side_effect=[0, 0, 2]), \
                patch.object(upgrade.time, "sleep", return_value=None):
            with self.assertRaises(upgrade.UpgradeError) as caught:
                upgrade.wait_for_upgrade(self.receipt, timeout=1, client=object(), poll_interval=0.01)
        self.assertEqual(caught.exception.code, "E_UPGRADE_VERIFY_TIMEOUT")
        saved = json.loads(self.receipt.read_text(encoding="utf-8"))
        self.assertEqual(saved["status"], "verification_pending")
        self.assertEqual(saved["verificationError"], "E_UPGRADE_VERIFY_TIMEOUT")

    def test_wait_result_file_missing_is_pending_but_permission_denial_is_not(self):
        self._write_dispatched_receipt()
        with patch.object(upgrade, "_probe_device", return_value=None), \
                patch.object(upgrade, "_remote_hdc", return_value="No such file or directory"):
            with patch.object(upgrade.time, "monotonic", side_effect=[0, 0, 2]), \
                    patch.object(upgrade.time, "sleep", return_value=None):
                with self.assertRaises(upgrade.UpgradeError) as caught:
                    upgrade.wait_for_upgrade(self.receipt, timeout=1, client=object(), poll_interval=0.01)
        self.assertEqual(caught.exception.code, "E_UPGRADE_VERIFY_TIMEOUT")
        self._write_dispatched_receipt()
        with patch.object(upgrade, "_probe_device", return_value=None), \
                patch.object(upgrade, "_remote_hdc", side_effect=upgrade.UpgradeError("E_DEVICE_PERMISSION", "denied")):
            with self.assertRaises(upgrade.UpgradeError) as caught:
                upgrade.wait_for_upgrade(self.receipt, timeout=5, client=object())
        self.assertEqual(caught.exception.code, "E_DEVICE_PERMISSION")

    def test_probe_allows_missing_old_tconn_then_requires_echo_confirmation(self):
        client = FakeClient(remove_no_connection=True)
        with patch.object(upgrade.ssh, "run", side_effect=lambda connection, command, timeout=60:
                          connection.run(command, timeout=timeout)):
            upgrade._probe_device(client)
        self.assertIn("[Fail] no existing connection", client.outputs[1])
        self.assertIn("tconn 127.0.0.1:7101", client.commands[2])
        self.assertIn(upgrade.PROBE_MARKER, client.commands[3])

    def test_permission_denied_is_rejected_even_when_hdc_exit_is_zero(self):
        client = FakeClient(permission_denied=True)
        with patch.object(upgrade.ssh, "run", side_effect=lambda connection, command, timeout=60:
                          connection.run(command, timeout=timeout)):
            with self.assertRaises(upgrade.UpgradeError) as caught:
                upgrade._probe_device(client)
        self.assertEqual(caught.exception.code, "E_DEVICE_PERMISSION")

    def test_hap_bundle_or_version_mismatch_stops_before_ssh(self):
        self.write_hap(self.hap, bundle="com.example.other", version="1.6.0", code=1000012)
        client = FakeClient()
        with self.assertRaises(upgrade.UpgradeError) as caught:
            self.dispatch(client)
        self.assertEqual(caught.exception.code, "E_HAP_IDENTITY")
        self.assertEqual(client.commands, [])
        self.assertFalse(client.sftp_opened)

    def test_bad_chunk_sha_stops_before_background_install_dispatch(self):
        client = FakeClient(corrupt_chunk=True)
        with self.assertRaises(upgrade.UpgradeError) as caught:
            self.dispatch(client)
        self.assertEqual(caught.exception.code, "E_DEVICE_HASH")
        self.assertFalse(any("setsid nohup sh" in command for command in client.commands))
        self.assertFalse(self.receipt.exists())

    def test_chunk_hash_batches_stop_at_sixteen_and_cover_every_chunk(self):
        self.write_hap(self.hap, bundle=upgrade.BUNDLE_NAME, version="1.6.0", code=1000012,
                       payload=b'x' * (upgrade.CHUNK_BYTES * 17))
        client = FakeClient()
        self.dispatch(client)
        chunk_calls = [paths for paths in client.sha_calls if paths[0].endswith('part-000000') or
                       '/chunks/part-' in paths[0]]
        self.assertEqual([len(paths) for paths in chunk_calls], [16, 2])
        self.assertEqual(len({path for batch in chunk_calls for path in batch}), 18)
        self.assertEqual([len(paths) for paths in client.sha_calls[-2:]], [1, 1],
                         'reassembled HAP and install script keep individual SHA checks')

    def test_bad_batch_receipts_stop_before_install_dispatch(self):
        for fault in ('missing', 'duplicate', 'wrong_path'):
            with self.subTest(fault=fault):
                client = FakeClient(hash_reply_fault=fault)
                with self.assertRaises(upgrade.UpgradeError) as caught:
                    self.dispatch(client)
                self.assertEqual(caught.exception.code, 'E_DEVICE_HASH')
                self.assertFalse(any('setsid nohup sh' in command for command in client.commands))
                self.assertFalse(self.receipt.exists())

    def test_hdc_zero_exit_with_fail_output_is_not_accepted(self):
        client = FakeClient(fail_send=True)
        with self.assertRaises(upgrade.UpgradeError) as caught:
            self.dispatch(client)
        self.assertEqual(caught.exception.code, "E_DEVICE_COMMAND")
        self.assertFalse(any("setsid nohup sh" in command for command in client.commands))
        self.assertFalse(self.receipt.exists())


if __name__ == "__main__":
    unittest.main()
