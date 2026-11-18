"""Non-destructive Courier 1.12.1 phone UI acceptance. Explicit --run required.

Uses the existing paired SSH HDC target. It does not submit tasks, reconnect,
clear data, stop apps, or print account, project, conversation, or device data.
"""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from phone_ui_smoke import SshTargetUi  # noqa: E402
from harmony_delivery.upgrade_courier import HDC_TARGET, _installed_application_info  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true')
    if not parser.parse_args().run:
        parser.error('--run is required')

    output = ROOT / 'local/generated/courier-1121-phone'
    output.mkdir(parents=True, exist_ok=True)
    report = {'checkedUtc': datetime.now(timezone.utc).isoformat(),
              'phoneUiVerified': False, 'newTasksCreated': False,
              'forceStopped': False, 'dataCleared': False, 'checks': {}}
    device = SshTargetUi(HDC_TARGET)
    original_theme = None
    theme_dirty = False

    def rows():
        return device.layout()

    def has_text(values, text):
        return any(text in value.get('text', '') for value in values)

    def has_id(values, identifier):
        return any(value.get('id') == identifier for value in values)

    def assert_page(text=None, identifier=None):
        values = rows()
        if text and not has_text(values, text):
            raise RuntimeError('E_UI_PAGE')
        if identifier and not has_id(values, identifier):
            raise RuntimeError('E_UI_CONTROL')
        return values

    def click_text(text):
        found = [value for value in rows() if value.get('text') == text]
        if not found:
            raise RuntimeError('E_UI_CONTROL')
        device.click_row(found[0])

    def back():
        values = rows()
        for label in ('‹ 返回', '返回'):
            found = [value for value in values if value.get('text') == label]
            if found:
                device.click_row(found[0])
                return
        device.shell('uitest uiInput keyEvent Back')

    def note(name, result=True):
        report['checks'][name] = result
        print(('PASS' if result else 'FAIL') + ': ' + name, flush=True)

    try:
        info = _installed_application_info(device.shell('bm dump -n com.example.courier'))
        if (info['versionCode'], info['versionName']) != (1000027, '1.12.1'):
            raise RuntimeError('E_PHONE_VERSION')
        note('installed_courier_1121')
        device.shell('aa start -b com.example.courier -a EntryAbility')
        values = device.wait(lambda v: all(has_id(v, name) for name in
                             ('nav-discover', 'nav-apps', 'nav-create', 'nav-settings')),
                             25)
        if not has_id(values, 'courier-native-tabs'):
            raise RuntimeError('E_NATIVE_TABS_MISSING')
        note('native_four_tab_shell')

        device.click('nav-discover')
        values = assert_page('开源中心')
        note('discovery_center_visible')
        click_text('我的来源')
        assert_page('我的来源')
        note('personal_sources_visible')

        device.click('nav-apps')
        assert_page('我的应用')
        note('my_apps_visible')

        device.click('nav-create')
        assert_page('会话')
        click_text('会话')
        assert_page('会话管理')
        note('session_manager_visible')
        back()

        device.click('nav-settings')
        assert_page('管理你的应用空间')
        values = rows()
        report['executorReady'] = has_text(values, '已就绪')
        report['connectedTextObserved'] = has_text(values, '已连接')
        note('settings_and_connection_status')
        device.click('settings-environment')
        values = assert_page('环境自检', 'native-material-diagnostics')
        diagnostic = next((v.get('text', '') for v in values
                           if v.get('id') == 'native-material-diagnostics'), '')
        report['materialDiagnostics'] = diagnostic if diagnostic.startswith('系统材质诊断：') else 'E_DIAGNOSTIC_FORMAT'
        note('environment_diagnostics')
        back()

        device.click('nav-tasks')
        values = assert_page('任务')
        report['taskPageErrorCodes'] = sorted({code for value in values
            for code in ('E_EXECUTOR_OFFLINE', 'E_NOT_CONNECTED', 'E_TASK_NOT_FOUND')
            if code in value.get('text', '')})
        note('task_center_visible')
        # Historical task details are opened through a result row. A task list
        # alone does not contain its result and recovery guidance.
        completed = [v for v in values if v.get('text') == '已完成'
                     and v.get('bounds', '').startswith('[')
                     and int(v['bounds'].split(',')[1].split(']')[0]) > 700]
        if not completed:
            raise RuntimeError('E_HISTORY_TASK_NOT_FOUND')
        device.click_row(completed[0])
        values = assert_page('任务详情')
        if not all(has_text(values, label) for label in
                   ('状态', '结果', '下一步', '最近更新', '执行阶段', '读取完整需求', '读取完整回复')):
            raise RuntimeError('E_TASK_DETAIL_INCOMPLETE')
        note('persisted_task_result_and_next_step')
        back()
        back()

        device.click('settings-appearance')
        values = assert_page('外观', 'appearance-anime')
        original_theme = next((mode for mode, label in
            (('anime', '二次元'), ('light', '明色'), ('dark', '暗色'))
            if has_text(values, label)), None)
        # Settings summary is the persisted theme, not each choice's label.
        back()
        summary = rows()
        summary_theme = next((mode for mode, label in
            (('anime', '二次元'), ('light', '明色'), ('dark', '暗色'))
            if has_text(summary, label)), None)
        if not summary_theme:
            raise RuntimeError('E_THEME_BASELINE')
        original_theme = summary_theme
        for mode, label in (('anime', '二次元'), ('light', '明色'), ('dark', '暗色')):
            device.click('settings-appearance')
            device.click('appearance-' + mode)
            theme_dirty = True
            back()
            if not has_text(rows(), label):
                raise RuntimeError('E_THEME_' + mode.upper())
            note('theme_' + mode)
        device.click('settings-appearance')
        device.click('appearance-' + original_theme)
        back()
        theme_dirty = False
        note('theme_restored_' + original_theme)
        report['phoneUiVerified'] = all(report['checks'].values())
    except Exception as error:
        code = str(error)
        report['errorCode'] = code if code.startswith('E_') else type(error).__name__
        print('ERROR: ' + report['errorCode'], flush=True)
    finally:
        if theme_dirty and original_theme:
            try:
                device.click('nav-settings')
                if not has_id(rows(), 'appearance-' + original_theme):
                    device.click('settings-appearance')
                device.click('appearance-' + original_theme)
                report['themeRestoredInFinally'] = True
            except Exception:
                report['themeRestorePending'] = True
        device.close()
        (output / 'ui-acceptance.json').write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    if report.get('errorCode'):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
