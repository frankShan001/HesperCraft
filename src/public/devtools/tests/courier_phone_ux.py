"""Courier 1.14.0 phone UI acceptance. Importing and --help have no device effects.

Explicit --run and the existing loopback HDC target are required. This script
never starts/stops apps, changes connection settings, or submits a task.
Evidence is private under local/generated/courier-1140-phone.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import shlex
import sys
import threading
import time

from PIL import Image, ImageChops, ImageStat

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from phone_ui_smoke import SshTargetUi, installed_identity, COURIER_BUNDLE  # noqa: E402
from harmony_delivery.upgrade_courier import HDC_TARGET  # noqa: E402

OUTPUT = ROOT / 'local/generated/courier-1140-phone'
NAV_IDS = ('nav-discover', 'nav-apps', 'nav-create', 'nav-settings')
TEST_DRAFT = '界面验收 Ω 42'


def row_by_id(rows, identifier):
    return next((row for row in rows if row.get('id') == identifier), None)


def bounds(row):
    values = [int(value) for value in re.findall(r'\d+', row.get('bounds', ''))]
    if len(values) != 4:
        raise RuntimeError('E_UI_BOUNDS')
    return values


def title_route(rows):
    title = row_by_id(rows, 'workspace-title')
    if title and title.get('text') == '发现': return 'nav-discover'
    if title and title.get('text') == '我的应用': return 'nav-apps'
    if row_by_id(rows, 'creation-title'): return 'nav-create'
    if row_by_id(rows, 'settings-environment'): return 'nav-settings'
    return None


def primary(rows, nav):
    return title_route(rows) == nav


def mode_from_rows(rows):
    labels = {row.get('text') for row in rows}
    if '仅讨论' in labels and '开发应用' not in labels: return 'discussion'
    if '开发应用' in labels and '仅讨论' not in labels: return 'development'
    return None


def click_text(device, label):
    row = next((item for item in device.layout() if item.get('text') == label), None)
    if not row: raise RuntimeError('E_UI_CONTROL')
    device.click_row(row)


def image_delta(before, after, box):
    with Image.open(before) as first, Image.open(after) as second:
        diff = ImageChops.difference(first.convert('RGB').crop(box), second.convert('RGB').crop(box))
        return round(sum(ImageStat.Stat(diff).mean) / 3, 3)


def spring_probe(device, report):
    before_rows = device.wait(lambda rows: primary(rows, 'nav-discover'), 10)
    before_title = bounds(row_by_id(before_rows, 'workspace-title'))
    before_nav = {name: bounds(row_by_id(before_rows, name)) for name in NAV_IDS}
    before = OUTPUT / 'spring-before.jpeg'
    device.screenshot(before)
    with Image.open(before) as image: width, height = image.size
    failures = []

    def swipe():
        try:
            device.shell(f'uitest uiInput swipe {width//2} {height//3} {width//2} {height*2//3} 200')
        except Exception:
            failures.append('E_SPRING_SWIPE')

    worker = threading.Thread(target=swipe)
    start = time.monotonic(); worker.start()
    frames, times = [], []
    for index, sample_at in enumerate((.7, 1.4, 2.1), 1):
        time.sleep(max(0, start + sample_at - time.monotonic()))
        path = OUTPUT / f'spring-motion-{index}.jpeg'
        device.screenshot(path)
        frames.append(path)
        times.append(round(time.monotonic() - start, 2))
    worker.join(timeout=15)
    if worker.is_alive() or failures: raise RuntimeError('E_SPRING_SWIPE')
    time.sleep(1.2)
    after = OUTPUT / 'spring-after.jpeg'
    device.screenshot(after)
    after_rows = device.layout()
    report['springLayoutReturned'] = before_title == bounds(row_by_id(after_rows, 'workspace-title'))
    report['nativeBarFixed'] = before_nav == {name: bounds(row_by_id(after_rows, name)) for name in NAV_IDS}
    box = (0, height//8, width, height//2)
    rest_delta = image_delta(before, after, box)
    frame_deltas = [image_delta(before, path, box) for path in frames]
    report['springFrameTimesSec'] = times
    report['springFrameMeanDeltas'] = frame_deltas
    report['springRestMeanDelta'] = rest_delta
    report['springMotionCaptured'] = max(frame_deltas) > max(1.0, rest_delta * 1.5)
    if not all(report[key] for key in ('springLayoutReturned', 'nativeBarFixed', 'springMotionCaptured')):
        raise RuntimeError('E_SPRING_NOT_VERIFIED')


def run(device, report):
    identity = installed_identity(device, COURIER_BUNDLE)
    if identity != (COURIER_BUNDLE, 1000033, '1.14.0'):
        raise RuntimeError('E_COURIER_VERSION')
    report['version'] = identity[2]
    report['versionCode'] = identity[1]
    initial = device.layout()
    if not all(row_by_id(initial, name) for name in NAV_IDS):
        raise RuntimeError('E_COURIER_NOT_FOREGROUND')
    original_nav = title_route(initial)
    report['originalPrimaryKnown'] = original_nav is not None
    draft_touched = False
    mode_maybe_changed = False
    original_mode = None
    original_draft = None
    report['restorationSucceeded'] = False
    try:
        for nav in ('nav-apps', 'nav-create', 'nav-settings', 'nav-discover'):
            device.click(nav)
            device.wait(lambda rows: primary(rows, nav), 10)
            for _ in range(3):
                device.click(nav)
                device.wait(lambda rows: primary(rows, nav), 10)
        report['fourTabsRepeated'] = True

        device.click('nav-settings')
        device.wait(lambda rows: primary(rows, 'nav-settings'), 10)
        click_text(device, '外观')
        device.wait(lambda rows: row_by_id(rows, 'appearance-anime') is not None, 10)
        device.click('nav-settings')
        device.wait(lambda rows: primary(rows, 'nav-settings'), 10)
        report['settingsDetailReselect'] = True

        device.click('nav-create')
        values = device.wait(lambda rows: primary(rows, 'nav-create'), 10)
        prompt = row_by_id(values, 'prompt-input')
        send = row_by_id(values, 'send-button')
        original_mode = mode_from_rows(values)
        original_draft = prompt.get('text') if prompt else None
        report['originalDraftNonempty'] = isinstance(original_draft, str) and bool(original_draft)
        busy = any('任务进行中' in row.get('text', '') for row in values)
        enabled = str(send.get('enabled', '')).lower() == 'true' if send else False
        safe_to_write = original_draft == '' and original_mode is not None and not busy and enabled
        report['promptMutationSkipped'] = not safe_to_write
        if not safe_to_write:
            report['promptSkipCode'] = ('E_ORIGINAL_DRAFT_NONEMPTY' if original_draft else
                                        'E_TASK_BUSY' if busy or not enabled else 'E_MODE_UNKNOWN')
        if safe_to_write:
            draft_touched = True
            device.click('prompt-input')
            device.shell('uitest uiInput text ' + shlex.quote(TEST_DRAFT))
            time.sleep(.6)
            values = device.layout()
            if TEST_DRAFT not in str(row_by_id(values, 'prompt-input').get('text', '')):
                raise RuntimeError('E_PROMPT_INPUT')
            focused = OUTPUT / 'prompt-focused.jpeg'; device.screenshot(focused)
            device.click('creation-title'); time.sleep(.5)
            outside = OUTPUT / 'prompt-outside.jpeg'; device.screenshot(outside)
            values = device.layout()
            report['promptPreserved'] = TEST_DRAFT in str(row_by_id(values, 'prompt-input').get('text', ''))
            with Image.open(focused) as image: width, height = image.size
            report['keyboardVisualChanged'] = image_delta(focused, outside,
                (0, height*3//4, width, height)) > 2.0
            if not report['promptPreserved'] or not report['keyboardVisualChanged']:
                raise RuntimeError('E_KEYBOARD_OR_DRAFT')
            mode_maybe_changed = True
            click_text(device, '仅讨论' if original_mode == 'discussion' else '开发应用')
            expected = '开发应用' if original_mode == 'discussion' else '仅讨论'
            values = device.wait(lambda rows: any(row.get('text') == expected for row in rows), 8)
            report['modeButtonWorked'] = any(row.get('text') == expected for row in values)
            if not report['modeButtonWorked']: raise RuntimeError('E_MODE_BUTTON')

        device.click('nav-discover')
        device.wait(lambda rows: primary(rows, 'nav-discover'), 10)
        spring_probe(device, report)
    finally:
        recovery_errors = []
        if draft_touched or mode_maybe_changed:
            try:
                device.click('nav-create')
                device.wait(lambda rows: primary(rows, 'nav-create'), 10)
                if draft_touched:
                    current = row_by_id(device.layout(), 'prompt-input')
                    if current and current.get('text') == TEST_DRAFT:
                        device.fill('prompt-input', '')
                        current = row_by_id(device.layout(), 'prompt-input')
                    elif current and current.get('text') not in ('', None):
                        # Never erase text changed by the user while the check ran.
                        recovery_errors.append('E_DRAFT_CONCURRENT_CHANGE')
                    if current is None or current.get('text') not in ('', None):
                        recovery_errors.append('E_DRAFT_RESTORE')
                if mode_maybe_changed and original_mode:
                    current_mode = mode_from_rows(device.layout())
                    if current_mode is None: raise RuntimeError('E_MODE_UNKNOWN')
                    if current_mode != original_mode:
                        click_text(device, '仅讨论' if current_mode == 'discussion' else '开发应用')
                    current_mode = mode_from_rows(device.layout())
                    if current_mode != original_mode: recovery_errors.append('E_MODE_RESTORE')
            except Exception:
                recovery_errors.append('E_INPUT_RESTORE')
        elif isinstance(original_draft, str):
            try:
                device.click('nav-create')
                values = device.wait(lambda rows: primary(rows, 'nav-create'), 10)
                current = row_by_id(values, 'prompt-input')
                report['originalDraftPreserved'] = current is not None and current.get('text') == original_draft
                if not report['originalDraftPreserved']: recovery_errors.append('E_DRAFT_CHANGED')
            except Exception:
                recovery_errors.append('E_DRAFT_CHECK')
        try:
            device.click(original_nav or 'nav-discover')
            device.wait(lambda rows: primary(rows, original_nav or 'nav-discover'), 10)
        except Exception:
            recovery_errors.append('E_PAGE_RESTORE')
        report['restorationSucceeded'] = not recovery_errors
        report['restorationErrorCodes'] = recovery_errors
        try: device.capture(OUTPUT, 'final-private')
        except Exception: report['finalCaptureFailed'] = True
        if recovery_errors: raise RuntimeError(recovery_errors[0])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true')
    parser.add_argument('--target', required=True)
    args = parser.parse_args()
    if not args.run: parser.error('--run is required')
    if args.target != HDC_TARGET or HDC_TARGET != '127.0.0.1:7101':
        parser.error('the fixed loopback target is required')
    OUTPUT.mkdir(parents=True, exist_ok=True)
    report = {'checkedUtc': datetime.now(timezone.utc).isoformat(), 'verified': False,
              'version': None, 'checks': {}, 'errorCode': None}
    device = None
    try:
        device = SshTargetUi(args.target)
        run(device, report)
        report['verified'] = all(report.get(name) is True for name in
            ('fourTabsRepeated', 'settingsDetailReselect', 'springLayoutReturned',
             'nativeBarFixed', 'springMotionCaptured', 'restorationSucceeded',
              'promptPreserved', 'keyboardVisualChanged', 'modeButtonWorked')) and \
              report.get('promptMutationSkipped') is False
        if not report['verified']:
            raise RuntimeError('E_PROMPT_SKIPPED' if report.get('promptMutationSkipped') else 'E_UX_INCOMPLETE')
    except Exception as error:
        code = str(error)
        report['errorCode'] = code if re.fullmatch(r'E_[A-Z0-9_]+', code) else 'E_PHONE_UX'
    finally:
        if device: device.close()
        (OUTPUT / 'acceptance.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'verified': report['verified'], 'version': report['version'],
                      'errorCode': report['errorCode']}, ensure_ascii=False))
    if not report['verified']: raise SystemExit(1)


if __name__ == '__main__': main()
