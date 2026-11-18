"""Bounded physical-device background observation for Courier.

During the requested background interval, this tool performs no HDC, screenshot,
input, or device keepalive operations. It reads only fixed Relay event codes over
SSH; a detached phone-side timer brings Courier forward at the interval end.
"""

import argparse
import datetime as dt
import json
import os
from pathlib import Path
import re
import shlex
import sys
import tempfile
import time
import uuid
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from harmony_delivery import ssh  # noqa: E402
from harmony_delivery.upgrade_courier import HDC_TARGET, _probe_device  # noqa: E402
from phone_ui_smoke import COURIER_BUNDLE, SshTargetUi, output_directory, text_rows  # noqa: E402

REMOTE_HDC = '/opt/command-line-tools/sdk/default/openharmony/toolchains/hdc'
PROBE_MARKER = 'PHONE_BACKGROUND_HDC_PROBE_84d19a'
JOURNAL_EVENTS = ('RELAY_AUTH_COURIER', 'RELAY_DISCONNECT_COURIER')
DIAGNOSTIC_CODES = ('taskSuspended', 'taskCanceled')


class BackgroundCheckError(RuntimeError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def utc_now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def safe_probe(device):
    output = device.shell('echo ' + PROBE_MARKER)
    if output.strip() != PROBE_MARKER:
        raise BackgroundCheckError('E_HDC_PROBE')


def physical_device_model(device):
    model = device.shell('param get const.product.model').strip()
    if not model or re.search(r'emulator|simulator', model, re.IGNORECASE):
        raise BackgroundCheckError('E_PHYSICAL_DEVICE_REQUIRED')
    return model


def journal_counts(device, since_epoch, timeout=5):
    marker = 'PHONE_BACKGROUND_JOURNAL_EXIT'
    command = (
        'journalctl -u hm-tunnel.service --since ' + shlex.quote('@' + str(since_epoch)) +
        ' --no-pager -o cat' +
        '; rc=$?; printf "\\n' + marker + ':%s\\n" "$rc"'
    )
    try:
        output, error = ssh.run(device.client, command, timeout=timeout)
    except Exception:
        return None
    if error.strip():
        return None
    counts = {event: 0 for event in JOURNAL_EVENTS}
    lines = output.splitlines()
    exits = [line for line in lines if line.startswith(marker + ':')]
    if len(exits) != 1 or exits[0] != marker + ':0':
        return None
    for line in lines:
        if line in ('', marker + ':0'):
            continue
        if line in JOURNAL_EVENTS:
            counts[line] += 1
    return counts


def _upload_script(device, script_text, remote_dir):
    remote_script = remote_dir + '/return-courier.sh'
    server_script = '/tmp/phone-background-check-' + uuid.uuid4().hex + '.sh'
    sftp = device.client.open_sftp()
    try:
        with sftp.open(server_script, 'wx') as stream:
            sftp.chmod(server_script, 0o600)
            stream.write(script_text.encode('utf-8'))
            stream.flush()
        device._command(['file', 'send', server_script, remote_script])
    finally:
        try: sftp.remove(server_script)
        except Exception: pass
        sftp.close()
    return remote_script


def _receive_private_file(device, phone_path, local_path):
    server_file = '/tmp/phone-background-recv-' + uuid.uuid4().hex
    sftp = device.client.open_sftp()
    try:
        device._command(['file', 'recv', '-b', COURIER_BUNDLE, phone_path, server_file])
        sftp.chmod(server_file, 0o600)
        sftp.get(server_file, str(local_path))
    finally:
        try: sftp.remove(server_file)
        except Exception: pass
        sftp.close()


def _preference_diagnostics(device, output_dir, after_ms):
    """Return only allowlisted event names, numeric reasons, and event times."""
    candidates = (
        'data/storage/el2/base/preferences/courierRuntimeDiagnostics.xml',
        'data/storage/el2/base/preferences/courierRuntimeDiagnostics',
        'data/storage/el2/base/preferences/courierRuntimeDiagnostics.pref',
    )
    raw_path = None
    with tempfile.TemporaryDirectory(prefix='phone-background-pref-') as temporary:
        local = Path(temporary) / 'prefs.xml'
        for candidate in candidates:
            try:
                _receive_private_file(device, candidate, local)
                raw_path = local
                break
            except Exception:
                try: local.unlink()
                except OSError: pass
        if raw_path is None:
            return []
        try:
            root = ET.fromstring(raw_path.read_bytes())
            payload = next((node.text for node in root.iter()
                            if node.attrib.get('name') == 'backgroundEvents' and node.text), None)
            records = json.loads(payload) if payload else []
        except Exception:
            return []
    safe = []
    if not isinstance(records, list):
        return safe
    for item in records[-40:]:
        if not isinstance(item, dict) or item.get('code') not in DIAGNOSTIC_CODES:
            continue
        at = item.get('at'); reason = item.get('reason')
        if type(at) is not int or type(reason) is not int:
            continue
        if at < after_ms:
            continue
        when = dt.datetime.fromtimestamp(at / 1000, dt.timezone.utc)
        safe.append({'atUtc': when.isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
                     'code': item['code'], 'reason': reason})
    return safe[-40:]


def _background_history_reasons(rows, after_ms):
    # UI history contains formatted static codes/reasons only; no raw task payload.
    values = set()
    for text in text_rows(rows):
        match = re.search(r'\b(taskSuspended|taskCanceled) \((-?\d+)\)', text)
        if match:
            values.add((match.group(1), int(match.group(2))))
    return [{'code': code, 'reason': reason} for code, reason in sorted(values)][:40]


def _capture_foreground(device, output):
    rows = device.layout()
    if not any(row.get('id') == 'nav-connection' for row in rows):
        raise BackgroundCheckError('E_CONNECTION_PAGE')
    device.click('nav-connection')
    rows = device.layout()
    status = next((row.get('text', '') for row in rows
                   if row.get('id') == 'background-status' and row.get('text')), '')
    for _ in range(4):
        if any(row.get('id') == 'diagnostics-toggle' for row in rows):
            break
        device.shell('uitest uiInput swipe 400 750 400 250 350')
        rows = device.layout()
        if not status:
            status = next((row.get('text', '') for row in rows
                           if row.get('id') == 'background-status' and row.get('text')), '')
    if not any(row.get('id') == 'diagnostics-toggle' for row in rows):
        raise BackgroundCheckError('E_CONNECTION_PAGE')
    if not any(row.get('id') == 'background-diagnostic-size' for row in rows):
        device.click('diagnostics-toggle')
        rows = device.layout()
    collected = list(rows)
    # History rows have no element ID and can sit below the visible fold.
    for _ in range(5):
        device.shell('uitest uiInput swipe 400 750 400 250 350')
        rows = device.layout()
        collected.extend(rows)
    collected.extend(device.capture(output, 'after-return'))
    if not status:
        status = next((row.get('text', '') for row in collected
                       if row.get('id') == 'background-status' and row.get('text')), '')
    if not status:
        raise BackgroundCheckError('E_BACKGROUND_STATUS')
    return collected, status


def run(seconds, output_value):
    if type(seconds) is not int or not 30 <= seconds <= 14400:
        raise BackgroundCheckError('E_BACKGROUND_DURATION')
    output = output_directory(Path(output_value))
    result = {
        'status': 'starting', 'startedAtUtc': utc_now(), 'requestedSeconds': seconds,
        'scheduledReturnGraceSeconds': 20, 'scheduledReturnSafetyMarginSeconds': 10,
        'observedSeconds': 0, 'physicalDeviceConfirmed': False, 'strictHdcProbePassed': False,
        'scheduledReturn': True, 'naturalKeepaliveProven': False,
        'returnStrictHdcProbePassed': False, 'scheduledReturnSucceeded': False,
        'backgroundDisconnectObserved': False,
        'targetReconnectUsed': False, 'targetReconnectAttempts': 0,
        'targetReconnectSucceeded': False,
        'scheduledReturnExitCode': None, 'journalReadComplete': True,
        'courierAuthEvents': 0, 'courierDisconnectEvents': 0,
        'backgroundStatus': None, 'backgroundEvents': [], 'errorCode': None,
    }
    device = None
    remote_dir = None
    observation_started = None
    deadline = None
    try:
        device = SshTargetUi(HDC_TARGET)
        safe_probe(device)
        result['strictHdcProbePassed'] = True
        physical_device_model(device)
        result['physicalDeviceConfirmed'] = True

        rows = device.layout()
        if not any(row.get('id') == 'nav-connection' for row in rows):
            raise BackgroundCheckError('E_CONNECTION_PAGE')
        device.click('nav-connection')
        rows = device.layout()
        if '设备通道已连接' not in text_rows(rows):
            raise BackgroundCheckError('E_COURIER_NOT_CONNECTED')
        result['connectionBeforeBackground'] = 'connected'
        device.capture(output, 'before-background')

        nonce = uuid.uuid4().hex
        remote_dir = '/data/local/tmp/phone-background-' + nonce
        device.shell('mkdir ' + shlex.quote(remote_dir) + ' && chmod 700 ' + shlex.quote(remote_dir))
        exit_path = remote_dir + '/return.exit'
        script = ('#!/bin/sh\n'
                  # The safety margin covers timer/Home startup and the bounded
                  # final journal read; the following 20 seconds are recovery grace.
                  f'sleep {seconds + 30}\n'
                  f'[ -d {shlex.quote(remote_dir)} ] || exit 125\n'
                  f'aa start -b {COURIER_BUNDLE} -a EntryAbility >/dev/null 2>&1\n'
                  'rc=$?\n'
                  f"printf '%s\\n' \"$rc\" > {shlex.quote(exit_path)}\n")
        remote_script = _upload_script(device, script, remote_dir)
        launch_marker = 'PHONE_BACKGROUND_SCHEDULED_' + nonce[:12]
        launch = device.shell('setsid nohup sh ' + shlex.quote(remote_script) +
                              ' >/dev/null 2>&1 </dev/null & scheduled_pid=$!; '
                              'sleep 1; kill -0 "$scheduled_pid" 2>/dev/null && echo ' + launch_marker)
        if launch.strip().splitlines()[-1:] != [launch_marker]:
            raise BackgroundCheckError('E_BACKGROUND_SCHEDULE')

        device.shell('uitest uiInput keyEvent Home')
        observation_started = time.monotonic()
        start_epoch = int(time.time())
        start_utc = dt.datetime.fromtimestamp(start_epoch, dt.timezone.utc).isoformat(
            timespec='milliseconds').replace('+00:00', 'Z')
        start_ms = int(time.time() * 1000)
        deadline = observation_started + seconds
        result['backgroundStartedAtUtc'] = start_utc
        result['status'] = 'observing_background'
        (output / 'result.json').write_text(json.dumps(result, ensure_ascii=True, indent=2) + '\n', encoding='utf-8')

        latest_counts = {event: 0 for event in JOURNAL_EVENTS}
        while time.monotonic() < deadline:
            counts = journal_counts(device, start_epoch, timeout=5)
            if counts is None:
                result['journalReadComplete'] = False
            else:
                latest_counts = {event: max(latest_counts[event], counts[event]) for event in JOURNAL_EVENTS}
            remaining = deadline - time.monotonic()
            if remaining > 0:
                time.sleep(min(10, remaining))
        final_counts = journal_counts(device, start_epoch, timeout=5)
        if final_counts is None:
            result['journalReadComplete'] = False
        else:
            latest_counts = {event: max(latest_counts[event], final_counts[event]) for event in JOURNAL_EVENTS}
        result['observedSeconds'] = int(time.monotonic() - observation_started)
        result['courierAuthEvents'] = latest_counts['RELAY_AUTH_COURIER']
        result['courierReauthenticatedDuringBackground'] = latest_counts['RELAY_AUTH_COURIER'] > 0
        result['courierDisconnectEvents'] = latest_counts['RELAY_DISCONNECT_COURIER']
        result['backgroundDisconnectObserved'] = result['courierDisconnectEvents'] > 0

        # Background observation is over. Only now resume strict HDC probing.
        recovered = False
        echo_deadline = time.monotonic() + 120
        while time.monotonic() < echo_deadline:
            try:
                safe_probe(device)
                recovered = True
                break
            except Exception:
                # Courier may have reauthenticated while the old HDC target stayed stale.
                # Reconnect only the configured target; never restart the shared HDC server.
                result['targetReconnectUsed'] = True
                result['targetReconnectAttempts'] += 1
                try:
                    _probe_device(device.client, fast=True)
                    safe_probe(device)
                    result['targetReconnectSucceeded'] = True
                    recovered = True
                    break
                except Exception:
                    time.sleep(min(3, max(0, echo_deadline - time.monotonic())))
        if not recovered:
            raise BackgroundCheckError('E_HDC_RETURN')
        result['returnStrictHdcProbePassed'] = True

        exit_code = None
        exit_deadline = time.monotonic() + 40
        while time.monotonic() < exit_deadline:
            try:
                raw = device.shell('cat ' + shlex.quote(exit_path)).strip()
                if re.fullmatch(r'\d+', raw):
                    exit_code = int(raw)
                    break
            except Exception:
                pass
            time.sleep(2)
        result['scheduledReturnExitCode'] = exit_code
        result['scheduledReturnSucceeded'] = exit_code == 0
        result['manualRecoveryUsed'] = False
        rows = device.layout()
        if not any(row.get('id') == 'nav-connection' for row in rows):
            # Do not restart repeatedly or capture/unlock a possible lock screen.
            result['status'] = 'needs_unlock'
            result['errorCode'] = 'E_NEEDS_UNLOCK'
        else:
            rows, status = _capture_foreground(device, output)
            result['backgroundStatus'] = status
            result['backgroundEvents'] = _preference_diagnostics(device, output, start_ms)
            if result['backgroundEvents']:
                result['backgroundEventsSource'] = 'preferences_scoped'
            else:
                result['backgroundEvents'] = _background_history_reasons(rows, start_ms)
                result['backgroundEventsSource'] = ('ui_recent_history_unscoped'
                                                    if result['backgroundEvents'] else 'unavailable')
            result['backgroundEvents'] = result['backgroundEvents'][-40:]
        result['finishedAtUtc'] = utc_now()

        if result['courierDisconnectEvents'] > 0:
            result['status'] = 'failed_background'
            result['errorCode'] = 'E_BACKGROUND_DISCONNECT'
        elif result['status'] == 'needs_unlock':
            pass
        elif not result['journalReadComplete']:
            result['status'] = 'failed_observation'
            result['errorCode'] = 'E_JOURNAL_READ'
        elif exit_code != 0:
            result['status'] = 'failed_scheduled_return'
            result['errorCode'] = 'E_BACKGROUND_RETURN'
        else:
            result['status'] = 'no_disconnect_observed_scheduled_return'
    except BackgroundCheckError as error:
        result['errorCode'] = error.code
        if result.get('courierDisconnectEvents', 0) > 0:
            result['status'] = 'failed_background'
        elif result['status'] not in ('failed_background',):
            result['status'] = 'failed'
        result['finishedAtUtc'] = utc_now()
    except Exception:
        result['status'] = 'failed_background' if result.get('courierDisconnectEvents', 0) > 0 else 'failed'
        result['errorCode'] = 'E_BACKGROUND_CHECK'
        result['finishedAtUtc'] = utc_now()
    finally:
        if device is not None and remote_dir is not None:
            # Cleanup only after the timed observation has ended.
            if observation_started is None or time.monotonic() >= deadline:
                try: device.shell('rm -r ' + shlex.quote(remote_dir))
                except Exception: pass
        if device is not None:
            device.close()
        (output / 'result.json').write_text(json.dumps(result, ensure_ascii=True, indent=2) + '\n', encoding='utf-8')
    if result['status'] in ('failed', 'failed_background', 'failed_observation',
                            'failed_scheduled_return', 'needs_unlock'):
        raise BackgroundCheckError(result['errorCode'] or 'E_BACKGROUND_CHECK')
    return output


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds', type=int, default=180,
                        help='后台观察时长，30..14400 秒（默认 180）')
    parser.add_argument('--output', type=Path,
                        default=ROOT / 'local/generated/courier/phone-background-check')
    args = parser.parse_args(argv)
    try:
        output = run(args.seconds, args.output)
        print('BACKGROUND_CHECK=' + json.loads((output / 'result.json').read_text(encoding='utf-8'))['status'])
        print('EVIDENCE=' + output.relative_to(ROOT / 'local').as_posix())
        return 0
    except BackgroundCheckError as error:
        print(error.code, file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
