"""Observe isolated background-task modes on a selected emulator only."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
import zipfile

from ui_driver import Emulator

ROOT = Path(__file__).resolve().parents[4]
BUNDLE = 'com.harmonyfactory.backgroundlab'
HAP_RELATIVE = Path('entry/build/default/outputs/default/entry-default-signed.hap')
MODES = {'taskKeeping': '启动 TASK_KEEPING', 'multiDeviceConnection': '启动 MULTI_DEVICE_CONNECTION'}


class ObservationError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def fail(code):
    raise ObservationError(code)


def artifact_info(hap):
    try:
        if hap.is_symlink() or not hap.is_file() or not 0 < hap.stat().st_size <= 512 * 1024 * 1024:
            fail('E_LAB_HAP')
        with zipfile.ZipFile(hap) as archive:
            entry = archive.getinfo('pack.info')
            if entry.file_size > 1024 * 1024:
                fail('E_LAB_HAP')
            app = json.loads(archive.read(entry))['summary']['app']
            bundle, version, code = app['bundleName'], app['version']['name'], app['version']['code']
        if bundle != BUNDLE or not isinstance(version, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', version) or type(code) is not int or code < 1:
            fail('E_LAB_HAP_IDENTITY')
        digest = hashlib.sha256()
        with hap.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        return {'versionName': version, 'versionCode': code, 'sha256': digest.hexdigest()}
    except (OSError, KeyError, TypeError, ValueError, zipfile.BadZipFile):
        fail('E_LAB_HAP')


def install_response_allows_verification(output):
    text = output.lower()
    # Some HDC versions return no output; installation still needs bm verification below.
    return (not text.strip() or bool(re.search(r'\bsuccess(?:fully)?\b', text))) and not re.search(
        r'fail|error|unsuccessful|permission\s+denied', text)


def is_lab_ui(rows):
    texts = {row.get('text', '') for row in rows}
    return any(text.startswith('SYSTEM ACL：') for text in texts) and any(label in texts for label in MODES.values())


def wait_background_ui(device, seconds=10):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        rows = device.layout()
        if rows and not is_lab_ui(rows): return True
        time.sleep(.5)
    fail('E_LAB_BACKGROUND_UI')


def verify_install(raw, expected):
    try:
        app = json.loads(raw[raw.index('{'):])['applicationInfo']
        return app['bundleName'] == BUNDLE and app['versionName'] == expected['versionName'] and type(app['versionCode']) is int and app['versionCode'] == expected['versionCode']
    except (ValueError, KeyError, TypeError):
        return False


def read_ui(rows):
    texts = [row.get('text', '') for row in rows if isinstance(row.get('text', ''), str)]
    state = {'acl': 'unknown', 'mode': None, 'taskState': None, 'tick': None, 'errors': [], 'reasons': []}
    for text in texts:
        m = re.fullmatch(r'SYSTEM ACL：(granted|denied|unknown)\s+模式：(.*)', text)
        if m:
            state['acl'] = m.group(1)
            if m.group(2) in ('未选择', 'TASK_KEEPING', 'MULTI_DEVICE_CONNECTION'): state['mode'] = m.group(2)
        m = re.fullmatch(r'系统任务状态：(.*)', text)
        if m and m.group(1) in ('未知', '已停止', '已登记', '登记未确认', '已暂停', '已取消', '已恢复', '启动失败'): state['taskState'] = m.group(1)
        m = re.match(r'本地计时 tick：(\d+)', text)
        if m: state['tick'] = int(m.group(1))
        m = re.match(r'(E_LAB_[A-Z_]+)(?: \((-?\d+)\))?：', text)
        if m: state['errors'].append(m.group(1) + ((':' + m.group(2)) if m.group(2) else ''))
        m = re.search(r'系统(暂停|取消) taskId=-?\d+ reason=(-?\d+)', text)
        if m: state['reasons'].append({'event': 'suspend' if m.group(1) == '暂停' else 'cancel', 'reason': int(m.group(2))})
    return state


def output_path(path):
    path = Path(path).resolve()
    roots = [(ROOT / 'local/logs').resolve(), (ROOT / 'local/soak').resolve()]
    if not any(root in path.parents for root in roots) or path.exists():
        fail('E_LAB_OUTPUT')
    return path


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')


def checkpoint(path, summary):
    path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def stage(name):
    print(json.dumps({'stage': name}, ensure_ascii=True), flush=True)


def wait_ui(device, predicate, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = read_ui(device.layout())
        if value['errors'] or predicate(value): return value
        time.sleep(.5)
    fail('E_LAB_UI_TIMEOUT')


def observe(args):
    if not 10 <= args.background_seconds <= 14400: fail('E_LAB_DURATION')
    output = output_path(args.output)
    hdc = Path(args.deveco_home or os.environ.get('DEVECO_HOME', '')) / 'sdk/default/openharmony/toolchains/hdc.exe'
    deveco = Path(args.deveco_home or os.environ.get('DEVECO_HOME', ''))
    if not (args.deveco_home or os.environ.get('DEVECO_HOME')) or not hdc.is_file() or not (deveco / 'tools/hvigor/bin/hvigorw.bat').is_file() or not (deveco / 'tools/hvigor/bin/hvigorw.js').is_file() or not (deveco / 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar').is_file(): fail('E_LAB_DEVECO')
    project = Path(args.project).resolve()
    hap = project / HAP_RELATIVE
    artifact = artifact_info(hap)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('x', encoding='utf-8') as file:
        json.dump({'status': 'starting'}, file)
    summary = {'status': 'starting', 'artifact': artifact, 'modes': [], 'startedUtc': now(), 'error': None}
    checkpoint(output, summary)
    device = None
    started = False
    try:
        stage('select_emulator')
        device = Emulator(str(hdc), index=args.target_index if args.target_index is not None else 0, target=args.target)
        stage('install')
        if not install_response_allows_verification(device.run('install', '-r', str(hap))): fail('E_LAB_INSTALL')
        if artifact_info(hap) != artifact: fail('E_LAB_HAP_CHANGED')
        if not verify_install(device.shell('bm dump -n ' + BUNDLE), artifact): fail('E_LAB_INSTALL_VERIFY')
        device.shell('aa start -b ' + BUNDLE + ' -a EntryAbility')
        stage('inspect_acl')
        ui = wait_ui(device, lambda value: value['acl'] != 'unknown')
        if ui['errors'] or ui['acl'] != 'granted':
            summary['error'] = ui['errors'][0] if ui['errors'] else 'E_LAB_ACL'
            fail('E_LAB_ACL')
        for mode in (list(MODES) if args.mode == 'both' else [args.mode]):
            result = {'mode': mode, 'status': 'starting', 'before': None, 'after': None,
                      'backgroundStartedUtc': None, 'backgroundEndedUtc': None, 'elapsedSeconds': None, 'backgroundUiConfirmed': False, 'error': None}
            summary['modes'].append(result); checkpoint(output, summary)
            stage('start_mode')
            device.click(text=MODES[mode]); started = True
            ui = wait_ui(device, lambda value: value['mode'] == ('TASK_KEEPING' if mode == 'taskKeeping' else 'MULTI_DEVICE_CONNECTION') and value['taskState'] in ('已登记', '已暂停', '已恢复', '已取消'))
            if ui['errors'] or ui['acl'] != 'granted' or ui['taskState'] not in ('已登记', '已恢复') or ui['tick'] is None:
                result['error'] = ui['errors'][0] if ui['errors'] else 'E_LAB_NOT_REGISTERED'
                result['status'] = 'failed'; fail('E_LAB_NOT_REGISTERED')
            result['before'] = ui
            result['backgroundStartedUtc'] = now(); start = time.monotonic()
            device.shell('uitest uiInput keyEvent Home')
            result['backgroundUiConfirmed'] = wait_background_ui(device)
            checkpoint(output, summary)
            stage('observe_background')
            while True:
                remaining = args.background_seconds - (time.monotonic() - start)
                if remaining <= 0: break
                time.sleep(min(30, remaining))
                device.shell('param get const.product.model')
            result['elapsedSeconds'] = round(time.monotonic() - start, 2)
            result['backgroundEndedUtc'] = now()
            device.shell('aa start -b ' + BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: is_lab_ui(rows), timeout=15)
            ui = wait_ui(device, lambda value: value['tick'] is not None and value['taskState'] is not None)
            result['after'] = ui
            if ui['errors']:
                result['error'] = ui['errors'][0]; result['status'] = 'failed'; fail('E_LAB_UI')
            result['status'] = 'observed'; checkpoint(output, summary)
            device.click(text='停止')
            stopped = wait_ui(device, lambda value: value['taskState'] == '已停止')
            if stopped['errors'] or stopped['taskState'] != '已停止':
                summary['cleanupError'] = stopped['errors'][0] if stopped['errors'] else 'E_LAB_STOP'
                fail('E_LAB_STOP')
            started = False
        summary['status'] = 'observed'
    except ObservationError as error:
        summary['status'] = 'failed'; summary['error'] = summary['error'] or error.code
        if summary['modes'] and summary['modes'][-1]['status'] == 'starting':
            summary['modes'][-1]['status'] = 'failed'; summary['modes'][-1]['error'] = error.code
    except Exception:
        summary['status'] = 'failed'; summary['error'] = 'E_LAB_DEVICE'
        if summary['modes'] and summary['modes'][-1]['status'] == 'starting':
            summary['modes'][-1]['status'] = 'failed'; summary['modes'][-1]['error'] = 'E_LAB_DEVICE'
    finally:
        if device is not None and started:
            try:
                device.shell('aa start -b ' + BUNDLE + ' -a EntryAbility')
                device.click(text='停止')
                stopped = wait_ui(device, lambda value: value['taskState'] == '已停止')
                if stopped['errors'] or stopped['taskState'] != '已停止':
                    summary['cleanupError'] = stopped['errors'][0] if stopped['errors'] else 'E_LAB_STOP'
                    summary['status'] = 'failed'
            except Exception:
                summary['cleanupError'] = 'E_LAB_STOP'
                summary['status'] = 'failed'
        summary['finishedUtc'] = now(); checkpoint(output, summary)
    stage('finished')
    if summary['status'] != 'observed':
        print(json.dumps({'error': summary['error'], 'next': '检查实验状态和模拟器后重试。'}, ensure_ascii=False), file=sys.stderr)
    return 0 if summary['status'] == 'observed' else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', required=True)
    parser.add_argument('--deveco-home')
    targets = parser.add_mutually_exclusive_group(required=True)
    targets.add_argument('--target')
    targets.add_argument('--target-index', type=int)
    parser.add_argument('--output', required=True)
    parser.add_argument('--mode', choices=['taskKeeping', 'multiDeviceConnection', 'both'], default='taskKeeping')
    parser.add_argument('--background-seconds', type=int, default=90)
    args = parser.parse_args()
    try:
        return observe(args)
    except ObservationError as error:
        print(json.dumps({'error': error.code, 'next': '检查实验工程、参数和模拟器后重试。'}, ensure_ascii=False), file=sys.stderr)
        return 1
    except (OSError, ValueError):
        print(json.dumps({'error': 'E_LAB_IO', 'next': '检查输出路径和文件权限后重试。'}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
