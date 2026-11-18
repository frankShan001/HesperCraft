"""Observe an installed lab; recover only the explicit loopback HDC target, never restart HDC."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import secrets
import stat
import sys
import time

from background_lab_emulator import HAP_RELATIVE, ObservationError, artifact_info, checkpoint, fail, now, output_path, verify_install
from ui_driver import flatten
from harmony_delivery import ssh
from harmony_delivery.upgrade_courier import HDC_TARGET, _remote_hdc, _probe_device

BUNDLE = 'com.harmonyfactory.backgroundlab'
SNAPSHOT = 'data/storage/el2/base/haps/entry/files/lab-snapshot.json'
RETURN = 'aa start -b com.harmonyfactory.courier.firstconnect -a EntryAbility'
MAX_SNAPSHOT = 8192
MAX_LAYOUT = 2 * 1024 * 1024


def shell(client, command, timeout=8):
    return _remote_hdc(client, ['-t', HDC_TARGET, 'shell', command], timeout=timeout,
                       error_code='E_LAB_DEVICE')


def schedule_guard(client):
    marker = '/data/local/tmp/factory-lab-foreground-' + secrets.token_hex(12)
    command = ("command -v setsid >/dev/null 2>&1 && command -v nohup >/dev/null 2>&1 && touch " + marker +
               " && { setsid nohup sh -c 'sleep 20; if [ -f " + marker + ' ]; then ' + RETURN +
               '; rm -f ' + marker + "; fi' </dev/null >/dev/null 2>&1 & echo FACTORY_GUARD_SCHEDULED; }")
    if 'FACTORY_GUARD_SCHEDULED' not in shell(client, command):
        fail('E_LAB_GUARD')
    return marker


def clear_markers(client, markers):
    for marker in markers:
        if not re.fullmatch(r'/data/local/tmp/factory-lab-(?:foreground|guard|snapshot)-[a-f0-9]{24}', marker):
            fail('E_LAB_GUARD')
        response = shell(client, 'rm -f ' + marker + ' && echo FACTORY_GUARD_CLEARED', timeout=5)
        if 'FACTORY_GUARD_CLEARED' not in response:
            fail('E_LAB_GUARD')
    markers.clear()


def schedule_cleanup(client, duration):
    if type(duration) is not int or not 10 <= duration <= 14400:
        fail('E_LAB_INPUT')
    request = secrets.token_hex(12)
    marker = '/data/local/tmp/factory-lab-guard-' + secrets.token_hex(12)
    # Budget covers setup, snapshot, stop and return beyond the requested observation.
    command = ("command -v setsid >/dev/null 2>&1 && command -v nohup >/dev/null 2>&1 && "
               "touch " + marker + " && { setsid nohup sh -c 'sleep " + str(duration + 120) + '; if [ -f ' + marker +
               ' ]; then aa start -b ' + BUNDLE +
               ' -a EntryAbility --ps labAction stop --ps labRequest ' + request +
               '; sleep 1; ' + RETURN + '; rm -f ' + marker +
               "; fi' </dev/null >/dev/null 2>&1 & echo FACTORY_CLEANUP_SCHEDULED; }")
    if 'FACTORY_CLEANUP_SCHEDULED' not in shell(client, command):
        fail('E_LAB_GUARD')
    return marker


def schedule_snapshot(client, duration):
    if type(duration) is not int or not 10 <= duration <= 14400:
        fail('E_LAB_INPUT')
    clock = shell(client, 'date +%s', timeout=5).strip()
    if not re.fullmatch(r'\d{9,11}', clock):
        fail('E_LAB_CLOCK')
    request = secrets.token_hex(12)
    marker = '/data/local/tmp/factory-lab-snapshot-' + secrets.token_hex(12)
    command = ("command -v setsid >/dev/null 2>&1 && command -v nohup >/dev/null 2>&1 && touch " + marker +
               " && { setsid nohup sh -c 'sleep " + str(duration) + '; if [ -f ' + marker +
               ' ]; then aa start -b ' + BUNDLE + ' -a EntryAbility --ps labAction snapshot --ps labRequest ' + request +
               '; sleep 1; ' + RETURN + '; rm -f ' + marker +
               "; fi' </dev/null >/dev/null 2>&1 & echo FACTORY_SNAPSHOT_SCHEDULED; }")
    if 'FACTORY_SNAPSHOT_SCHEDULED' not in shell(client, command):
        fail('E_LAB_GUARD')
    return {'request': request, 'marker': marker, 'earliestMs': (int(clock) + duration) * 1000}


def read_scheduled_snapshot(client, scheduled, timeout=60):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            _probe_device(client, fast=True)
            state = parse_snapshot(receive(client, SNAPSHOT, MAX_SNAPSHOT, bundle=True),
                                   'snapshot', scheduled['request'], scheduled['earliestMs'])
            if state is not None:
                return state
        except ObservationError:
            raise
        except Exception:
            pass
        time.sleep(2)
    fail('E_LAB_RECEIPT_TIMEOUT')


def receive(client, remote, limit, *, bundle=False):
    directory = '/tmp/factory-lab-' + secrets.token_hex(16)
    filename = directory + '/data'
    sftp = None
    owned = False
    try:
        sftp = client.open_sftp()
        sftp.mkdir(directory, mode=0o700)
        owned = True
        sftp.chmod(directory, 0o700)
        with sftp.open(filename, 'x'):
            pass
        sftp.chmod(filename, 0o600)
        args = ['-t', HDC_TARGET, 'file', 'recv']
        if bundle:
            args += ['-b', BUNDLE]
        _remote_hdc(client, args + [remote, filename], timeout=15, error_code='E_LAB_DEVICE')
        info = sftp.lstat(filename)
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            fail('E_LAB_RECEIPT')
        sftp.chmod(filename, 0o600)
        with sftp.open(filename, 'rb') as stream:
            data = stream.read(limit + 1)
        if len(data) > limit:
            fail('E_LAB_RECEIPT')
        return data
    finally:
        if sftp is not None:
            if owned:
                try: sftp.remove(filename)
                except Exception: pass
                try: sftp.rmdir(directory)
                except Exception: pass
            try: sftp.close()
            except Exception: pass


def parse_snapshot(data, action, request, min_ms):
    try:
        if len(data) > MAX_SNAPSHOT:
            fail('E_LAB_RECEIPT')
        def pairs(items):
            result = {}
            for key, value in items:
                if key in result: raise ValueError('duplicate')
                result[key] = value
            return result
        obj = json.loads(data.decode('utf-8'), object_pairs_hook=pairs)
        keys = {'version', 'updatedAt', 'requestId', 'action', 'acl', 'mode', 'taskState', 'tick', 'errors', 'reasons'}
        if not isinstance(obj, dict) or set(obj) != keys or type(obj['version']) is not int or obj['version'] != 1:
            fail('E_LAB_RECEIPT')
        if obj['requestId'] != request or obj['action'] != action:
            return None
        if type(obj['updatedAt']) is not int or obj['updatedAt'] < min_ms:
            return None
        if obj['acl'] not in ('granted', 'denied', 'unknown') or obj['mode'] not in ('未选择', 'TASK_KEEPING', 'MULTI_DEVICE_CONNECTION'):
            fail('E_LAB_RECEIPT')
        if obj['taskState'] not in ('未知', '已停止', '已登记', '登记未确认', '已暂停', '已取消', '已恢复', '启动失败'):
            fail('E_LAB_RECEIPT')
        if type(obj['tick']) is not int or not 0 <= obj['tick'] <= 2**53 or not isinstance(obj['errors'], list) or not isinstance(obj['reasons'], list):
            fail('E_LAB_RECEIPT')
        if len(obj['errors']) > 60 or len(obj['reasons']) > 60:
            fail('E_LAB_RECEIPT')
        for item in obj['errors']:
            if not isinstance(item, dict) or set(item) != {'code', 'number'} or not re.fullmatch(r'E_LAB_[A-Z_]{1,60}', item['code'] if isinstance(item['code'], str) else '') or type(item['number']) is not int:
                fail('E_LAB_RECEIPT')
        for item in obj['reasons']:
            if not isinstance(item, dict) or set(item) != {'event', 'reason'} or item['event'] not in ('suspend', 'cancel') or type(item['reason']) is not int:
                fail('E_LAB_RECEIPT')
        return {key: obj[key] for key in ('acl', 'mode', 'taskState', 'tick', 'errors', 'reasons', 'updatedAt')}
    except (UnicodeError, ValueError, TypeError, KeyError, RecursionError):
        fail('E_LAB_RECEIPT')


def action(client, name, guards):
    if name not in ('startTaskKeeping', 'stop', 'snapshot'):
        fail('E_LAB_INPUT')
    guards.append(schedule_guard(client))
    clock = shell(client, 'date +%s', timeout=5).strip()
    if not re.fullmatch(r'\d{9,11}', clock):
        fail('E_LAB_CLOCK')
    request = secrets.token_hex(12)
    shell(client, 'aa start -b ' + BUNDLE + ' -a EntryAbility --ps labAction ' + name +
          ' --ps labRequest ' + request, timeout=8)
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        try:
            data = receive(client, SNAPSHOT, MAX_SNAPSHOT, bundle=True)
            state = parse_snapshot(data, name, request, int(clock) * 1000)
            if state is not None:
                return state
        except ObservationError:
            raise
        except Exception:
            pass
        time.sleep(.3)
    fail('E_LAB_RECEIPT_TIMEOUT')


def confirm_courier(client):
    remote = '/data/local/tmp/factory-lab-' + secrets.token_hex(12) + '.json'
    try:
        shell(client, 'uitest dumpLayout -p ' + remote, timeout=15)
        data = receive(client, remote, MAX_LAYOUT)
        node = json.loads(data.decode('utf-8'))
        rows = list(flatten(node))
        if len(rows) > 10000:
            return False
        texts = {row.get('text') for row in rows if isinstance(row.get('text'), str)}
        return {'创作', '连接', '设置'}.issubset(texts) and not any(
            isinstance(text, str) and text.startswith('SYSTEM ACL：') for text in texts)
    except (ValueError, TypeError, KeyError, UnicodeError, RecursionError):
        return False
    finally:
        try: shell(client, 'rm -f ' + remote, timeout=5)
        except Exception: pass


def return_and_confirm(client, on_phase=None):
    if on_phase: on_phase('return_courier')
    try:
        shell(client, RETURN, timeout=5)
    except Exception:
        # The foreground switch can break the old target before its response arrives.
        pass
    if on_phase: on_phase('confirm_courier')
    for attempt in range(2):
        try:
            _probe_device(client, fast=True)
            if confirm_courier(client):
                return True
        except Exception:
            pass
        if attempt == 0: time.sleep(1)
    return False


def observe(args):
    if (not args.allow_physical or not 10 <= args.background_seconds <= 14400 or
            not re.fullmatch(r'[a-fA-F0-9]{64}', args.expected_sha256 or '')):
        fail('E_LAB_INPUT')
    output = output_path(args.output)
    project = Path(args.project).resolve(strict=True)
    artifact = artifact_info(project / HAP_RELATIVE)
    if artifact['sha256'] != args.expected_sha256.lower():
        fail('E_LAB_HAP_HASH')
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('x', encoding='utf-8') as stream:
        json.dump({'status': 'starting'}, stream)
    runner_sha256 = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    summary = {'status': 'starting', 'startedUtc': now(), 'artifact': artifact, 'method': 'device_scheduled_intent',
               'runnerSha256': runner_sha256, 'stopConfirmed': False, 'stopState': None,
               'backgroundSecondsRequested': args.background_seconds, 'before': None, 'after': None,
               'elapsedSeconds': None, 'probeReachable': 0, 'probeUnavailable': 0, 'error': None, 'cleanupError': None,
               'courierReturn': 'not_attempted', 'backgroundUiConfirmed': False,
               'note': '本机 HAP 与预期 SHA 一致；设备只核包与版本。此观察不证明按钮或长期 TLS 保活。'}
    client = None
    cleanup_marker = None
    scheduled = None
    guards = []
    def set_phase(value):
        summary['phase'] = value
        checkpoint(output, summary)
    try:
        client = ssh.connect()
        summary['phase'] = 'device_preflight'; checkpoint(output, summary)
        model = shell(client, 'param get const.product.model').strip()
        if not model or model.lower() in ('emulator', 'unknown'):
            fail('E_LAB_PHYSICAL')
        if not verify_install(shell(client, 'bm dump -n com.harmonyfactory.backgroundlab'), artifact):
            fail('E_LAB_INSTALL_VERIFY')
        if artifact_info(project / HAP_RELATIVE) != artifact:
            fail('E_LAB_HAP_CHANGED')
        cleanup_marker = schedule_cleanup(client, args.background_seconds)
        summary['phase'] = 'start_task'; checkpoint(output, summary)
        state = action(client, 'startTaskKeeping', guards)
        summary['before'] = state
        checkpoint(output, summary)
        if state['acl'] != 'granted' or state['mode'] != 'TASK_KEEPING' or state['taskState'] not in ('已登记', '已恢复') or state['errors']:
            fail('E_LAB_NOT_REGISTERED')
        if not return_and_confirm(client, set_phase):
            fail('E_LAB_RETURN')
        clear_markers(client, guards)
        summary['courierReturn'] = 'confirmed'
        summary['backgroundUiConfirmed'] = True
        summary['phase'] = 'schedule_snapshot'; checkpoint(output, summary)
        scheduled = schedule_snapshot(client, args.background_seconds)
        summary['snapshotEarliestDeviceMs'] = scheduled['earliestMs']
        summary['backgroundStartedUtc'] = now()
        summary['phase'] = 'observe_background'; start = time.monotonic(); checkpoint(output, summary)
        while time.monotonic() - start < args.background_seconds:
            time.sleep(max(0, min(20, args.background_seconds - (time.monotonic() - start))))
            try:
                if 'FACTORY_LAB_PROBE' not in shell(client, 'echo FACTORY_LAB_PROBE', timeout=5):
                    raise ValueError('probe')
                summary['probeReachable'] += 1
            except Exception:
                summary['probeUnavailable'] += 1
            checkpoint(output, summary)
        summary['elapsedSeconds'] = round(time.monotonic() - start, 2)
        summary['backgroundEndedUtc'] = now()
        summary['phase'] = 'snapshot'; checkpoint(output, summary)
        summary['after'] = read_scheduled_snapshot(client, scheduled)
        summary['snapshotReadUtc'] = now()
        # Device date has one-second precision and predates scheduling; this is not exact lateness.
        summary['snapshotDelayFromEarliestMs'] = max(0, summary['after']['updatedAt'] - scheduled['earliestMs'])
        summary['evidence'] = {'modeMatches': summary['after']['mode'] == 'TASK_KEEPING',
                               'tickNondecreasing': summary['after']['tick'] >= summary['before']['tick'],
                               'afterTaskState': summary['after']['taskState'],
                               'reasonsPresent': bool(summary['after']['reasons']),
                               'continuousBackgroundProven': False}
        if summary['after']['errors']:
            fail('E_LAB_RECEIPT')
        summary['status'] = 'observed'
    except ObservationError as error:
        summary['status'] = 'failed'; summary['error'] = error.code; summary['failurePhase'] = summary.get('phase')
    except Exception:
        summary['status'] = 'failed'; summary['error'] = 'E_LAB_DEVICE'; summary['failurePhase'] = summary.get('phase')
    finally:
        if client:
            stopped_ok = False
            if cleanup_marker:
                try:
                    if not return_and_confirm(client, set_phase):
                        fail('E_LAB_RETURN')
                    clear_markers(client, guards)
                    summary['phase'] = 'stop'; checkpoint(output, summary)
                    stopped = action(client, 'stop', guards)
                    summary['stopState'] = stopped
                    if stopped['taskState'] != '已停止' or stopped['errors']:
                        raise ValueError('stop')
                    summary['stopConfirmed'] = True
                    stopped_ok = True
                except Exception:
                    summary['cleanupError'] = 'E_LAB_STOP'
                    summary['cleanupFailurePhase'] = summary.get('phase')
                    summary['status'] = 'failed'
            try:
                summary['courierReturn'] = 'not_confirmed'
                if not return_and_confirm(client, set_phase):
                    fail('E_LAB_RETURN')
                summary['courierReturn'] = 'confirmed'
                clear_markers(client, guards)
                if stopped_ok and cleanup_marker:
                    if scheduled:
                        clear_markers(client, [scheduled['marker']])
                    clear_markers(client, [cleanup_marker])
            except Exception:
                summary['courierReturn'] = 'failed'; summary['status'] = 'failed'
                summary['error'] = summary['error'] or 'E_LAB_RETURN'
            client.close()
        summary['finishedUtc'] = now(); checkpoint(output, summary)
    return 0 if summary['status'] == 'observed' else 1


def main(argv=None):
    parser = argparse.ArgumentParser(description='观察已安装的独立后台实验应用；仅定向恢复回环 HDC，不重启共享 HDC。')
    parser.add_argument('--allow-physical', action='store_true', required=True)
    parser.add_argument('--project', required=True)
    parser.add_argument('--background-seconds', type=int, required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--expected-sha256', required=True)
    args = parser.parse_args(argv)
    try: code = observe(args)
    except (ObservationError, OSError, ValueError):
        print(json.dumps({'status': 'failed', 'error': 'E_LAB_PRECHECK'}), file=sys.stderr)
        return 1
    print(json.dumps({'status': 'observed' if code == 0 else 'failed'}))
    return code


if __name__ == '__main__':
    raise SystemExit(main())
