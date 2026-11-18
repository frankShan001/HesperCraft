"""Explicit, non-destructive 1.11 Courier UI acceptance on the paired phone.

Requires --run. Uses only the configured SSH HDC target, leaves Courier open in
anime mode, and never creates a task, installs another app, clears data or stops
Courier. Screenshots and a redacted report stay under local/generated/.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys
import time
import uuid

from PIL import Image, ImageStat

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from phone_ui_smoke import SshTargetUi  # noqa: E402
from harmony_delivery.upgrade_courier import HDC_TARGET, _probe_device, _installed_application_info  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true')
    if not parser.parse_args().run:
        parser.error('--run is required to operate the paired phone')
    output = ROOT / 'local/generated/market-1111-phone'
    output.mkdir(parents=True, exist_ok=True)
    checks = {}
    report = {'verified': False, 'checkedUtc': datetime.now(timezone.utc).isoformat(),
              'device': 'physical', 'checks': checks, 'newTasksCreated': False,
              'courierForceStopped': False, 'coldRestartTested': False,
              'splashCaptured': False, 'pressedFrameCaptured': False,
              'physicalMaterialEffectVerified': False,
              'nativeTabsTypeVerified': False, 'nativeTabBarObserved': False}
    device = SshTargetUi(HDC_TARGET)
    appearance_changed = False
    immersive_changed = False

    def contains(text):
        return lambda rows: any(text in row.get('text', '') for row in rows)

    def click_text(text):
        for _ in range(6):
            rows = device.layout()
            exact = [row for row in rows if row.get('text') == text]
            for row in exact:
                bounds = [int(value) for value in re.findall(r'\d+', row.get('bounds', ''))]
                if len(bounds) == 4 and 0 <= bounds[1] < bounds[3] <= height - 100:
                    device.click_row(row)
                    return
            device.shell(f'uitest uiInput swipe {width//2} {height*3//4} {width//2} {height//3} 350')
        raise RuntimeError('E_UI_CONTROL')

    def capture(label):
        path = output / (label + '.jpeg')
        device.screenshot(path)
        return path

    def luminance(path):
        with Image.open(path) as picture:
            w, h = picture.size
            sample = picture.convert('RGB').crop((w//10, h//5, w*9//10, h*4//5)).resize((80, 80)).convert('L')
            return ImageStat.Stat(sample).median[0]

    def note(name):
        checks[name] = True
        print('PASS:', name, flush=True)

    def switch_state():
        row = next((item for item in device.layout() if item.get('id') == 'immersive-toggle'), None)
        if not row:
            raise RuntimeError('E_IMMERSIVE_TOGGLE_MISSING')
        enabled = str(row.get('enabled', '')).lower()
        checked = str(row.get('checked', '')).lower()
        if enabled not in ('true', 'false') or checked not in ('true', 'false'):
            raise RuntimeError('E_IMMERSIVE_TOGGLE_STATE')
        return enabled == 'true', checked == 'true'

    def set_immersive(value):
        enabled, checked = switch_state()
        if not enabled:
            raise RuntimeError('E_IMMERSIVE_UNAVAILABLE')
        if checked != value:
            device.click('immersive-toggle')
            device.wait(lambda rows: any(row.get('id') == 'immersive-toggle' and
                        str(row.get('checked', '')).lower() == str(value).lower() for row in rows), 8)

    def pressed_frame():
        row = next((item for item in device.layout() if item.get('id') == 'nav-discover'), None)
        bounds = [int(value) for value in re.findall(r'\d+', row.get('bounds', ''))] if row else []
        if len(bounds) != 4:
            report['pressedFrameReason'] = 'E_NAV_BOUNDS'
            return
        x, y = (bounds[0] + bounds[2]) // 2, (bounds[1] + bounds[3]) // 2
        remote = '/data/local/tmp/courier-material-pressed-' + uuid.uuid4().hex[:12] + '.jpeg'
        local = output / 'material-pressed.jpeg'
        try:
            device.shell(f'uitest uiInput swipe {x} {y} {x+3} {y} 1500 > /dev/null 2>&1 & '
                         f'courier_touch_pid=$!; sleep 0.4; snapshot_display -f {remote}; wait $courier_touch_pid')
            device.run('file', 'recv', remote, str(local))
            if local.read_bytes()[:3] != b'\xff\xd8\xff':
                raise RuntimeError('E_PRESSED_FRAME_FORMAT')
            report['pressedFrameCaptured'] = True
        except Exception:
            report['pressedFrameReason'] = 'E_PRESSED_CAPTURE_UNAVAILABLE'
            local.unlink(missing_ok=True)
        finally:
            try: device.shell('rm -f ' + remote)
            except Exception: pass

    try:
        _probe_device(device.client, fast=True)
        info = _installed_application_info(device.shell('bm dump -n com.example.courier'))
        if info['versionCode'] != 1000025 or info['versionName'] != '1.11.1':
            raise RuntimeError('E_PHONE_VERSION')
        report.update(version=info['versionName'], versionCode=info['versionCode'])
        api_text = device.shell('param get const.ohos.apiversion').strip()
        if not re.fullmatch(r'\d{1,3}', api_text) or int(api_text) < 26:
            raise RuntimeError('E_PHONE_API_VERSION')
        report['deviceApiVersion'] = int(api_text)
        device.shell('aa start -b com.example.courier -a EntryAbility')
        device.wait(lambda rows: all(any(row.get('id') == name for row in rows) for name in
                    ['nav-discover', 'nav-apps', 'nav-create', 'nav-settings']), 25)
        initial = capture('initial-appearance')
        with Image.open(initial) as picture:
            width, height = picture.size
        rows = device.layout()
        if any(row.get('id') in ('header-connection', 'nav-tasks') for row in rows):
            raise RuntimeError('E_OBSOLETE_GLOBAL_NAV')
        native_tabs = next((row for row in rows if row.get('id') == 'courier-native-tabs'), None)
        if not native_tabs:
            raise RuntimeError('E_NATIVE_TABS_MISSING')
        if native_tabs.get('type'):
            if 'Tabs' not in native_tabs['type']:
                raise RuntimeError('E_NATIVE_TABS_TYPE')
            report['nativeTabsTypeVerified'] = True
        report['nativeTabBarObserved'] = any('TabBar' in row.get('type', '') for row in rows)
        note('installed_version_and_four_tabs')

        # Upgrades retain the previous preference, so select the new theme explicitly.
        device.click('nav-settings'); device.click('settings-environment')
        diagnostics = next((row.get('text', '') for row in device.layout()
                            if row.get('id') == 'native-material-diagnostics'), '')
        pattern = (r'^系统材质诊断：api=(\d{1,3});support=(true|false);'
                   r'state=(enable|disable|default);type=(immersive|other);'
                   r'globalLevel=(exquisite|gentle|smooth|unknown)$')
        match = re.fullmatch(pattern, diagnostics)
        if not match or int(match.group(1)) < 26 or match.group(2) != 'true' or \
                match.group(3) != 'enable' or match.group(4) != 'immersive':
            raise RuntimeError('E_NATIVE_MATERIAL_CAPABILITY')
        report['nativeMaterialDiagnostics'] = diagnostics
        click_text('‹ 返回')
        click_text('外观'); device.click('appearance-anime')
        appearance_changed = True
        time.sleep(.5)
        capture('appearance-anime')
        device.click('appearance-preview')
        try:
            if any(row.get('id') == 'courier-splash' for row in device.layout()):
                splash = capture('splash-preview')
                report['splashCaptured'] = any(row.get('id') == 'courier-splash' for row in device.layout())
                if not report['splashCaptured']:
                    splash.unlink(missing_ok=True)
        except Exception:
            report['splashCaptured'] = False
        device.wait(lambda rows: any(row.get('id') == 'appearance-preview' for row in rows), 8)
        immersive_changed = True
        set_immersive(True)
        click_text('返回')
        device.click('nav-discover'); device.wait(contains('灵感补给站'), 15)
        capture('material-on')
        pressed_frame()
        device.click('nav-settings'); click_text('外观'); set_immersive(False)
        click_text('返回'); device.click('nav-discover'); device.wait(contains('灵感补给站'), 15)
        capture('material-off')
        device.click('nav-settings'); click_text('外观'); set_immersive(True)
        click_text('返回'); device.click('nav-discover'); device.wait(contains('灵感补给站'), 15)
        capture('material-on-restored')
        immersive_changed = False
        report['materialComparisonCaptured'] = True
        note('native_material_on_off_on_and_pressed_attempt')
        if luminance(capture('discovery-anime')) < 145:
            raise RuntimeError('E_ANIME_APPEARANCE')
        note('anime_theme_and_discovery')
        device.click('nav-apps'); device.wait(contains('我的应用'), 15)
        capture('applications-anime')
        device.click('nav-create'); device.wait(contains('会话'), 15)
        click_text('会话'); device.wait(contains('会话管理'), 15)
        click_text('返回')
        note('four_tabs_and_session_manager')
        device.click('nav-settings'); device.wait(contains('管理你的应用空间'), 15)
        device.wait(contains('已就绪'), 25)
        device.click('nav-tasks'); device.wait(contains('任务'), 15)
        # Use a persisted request only as a private selector; never log its text.
        tasks = json.loads((ROOT / 'local/jobs-v2/tasks.json').read_text(encoding='utf-8')).get('tasks', [])
        titles = {task.get('text', '')[:80] for task in tasks if task.get('text')}
        device.wait(lambda values: any(row.get('text') in titles for row in values), 20)
        match = next((row for row in device.layout() if row.get('text') in titles), None)
        if not match:
            raise RuntimeError('E_HISTORY_TASK_NOT_FOUND')
        device.click_row(match); device.wait(contains('执行过程'), 15)
        click_text('读取完整需求')
        device.wait(lambda values: not any(row.get('text') == '正在处理…' for row in values), 15)
        click_text('‹ 返回')
        device.click('task-center-back')
        note('persisted_task_detail_and_developer_node_ready')

        click_text('外观'); device.click('appearance-light')
        time.sleep(.5)
        click_text('返回'); device.click('nav-discover'); device.wait(contains('开源中心'), 15)
        if luminance(capture('discovery-light')) < 145:
            raise RuntimeError('E_LIGHT_APPEARANCE')
        note('native_light_mode_across_pages')

        device.click('nav-settings'); click_text('外观'); device.click('appearance-dark')
        time.sleep(1)
        if luminance(capture('appearance-dark')) > 105:
            raise RuntimeError('E_DARK_APPEARANCE')
        click_text('返回'); device.click('nav-discover'); device.wait(contains('开源中心'), 15)
        if luminance(capture('discovery-dark')) > 105:
            raise RuntimeError('E_DARK_GLOBAL')
        note('native_dark_mode_across_pages')
        device.click('nav-settings'); click_text('外观'); device.click('appearance-anime')
        time.sleep(.5)
        click_text('返回'); device.click('nav-discover')
        device.wait(contains('灵感补给站'), 15)
        if luminance(capture('final-discovery-anime')) < 145:
            raise RuntimeError('E_ANIME_RESTORE')
        appearance_changed = False
        note('anime_restored')
        report['verified'] = True
    except Exception as error:
        report['errorCode'] = getattr(error, 'code', str(error) if str(error).startswith('E_') else type(error).__name__)
        raise RuntimeError(report['errorCode']) from None
    finally:
        if appearance_changed or immersive_changed:
            try:
                device.click('nav-settings')
                if not any(row.get('id') == 'immersive-toggle' for row in device.layout()):
                    click_text('外观')
                if immersive_changed:
                    set_immersive(True)
                if appearance_changed:
                    device.click('appearance-anime')
                click_text('返回'); device.click('nav-discover')
            except Exception:
                report['appearanceRestorePending'] = appearance_changed
                report['immersiveRestorePending'] = immersive_changed
        device.close()
        (output / 'acceptance.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
