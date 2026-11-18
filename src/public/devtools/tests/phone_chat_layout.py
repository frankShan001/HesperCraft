"""Verify primary-page geometry and chat navigation on the explicit phone target.

Does not send AI requests, create chats, change theme or alter cloud configuration.
Screenshots and layouts stay in local/. Existing input text is never exported in
the result and temporary test input is restored before leaving Creation.
"""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys
import time

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from phone_ui_smoke import SshTargetUi, installed_identity, COURIER_BUNDLE
from harmony_delivery.upgrade_courier import HDC_TARGET


def node(rows, identifier):
    return next((row for row in rows if row.get('id') == identifier), None)


def bounds(row):
    if not row:
        raise RuntimeError('E_UI_CONTROL')
    values = [int(value) for value in re.findall(r'-?\d+', row.get('bounds', ''))]
    if len(values) != 4:
        raise RuntimeError('E_UI_BOUNDS')
    return values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true', required=True)
    parser.add_argument('--bundle', default=COURIER_BUNDLE)
    parser.add_argument('--version', required=True)
    parser.add_argument('--version-code', type=int, required=True)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+', args.bundle):
        parser.error('invalid bundle')
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    output = (args.output or ROOT / 'local/generated' / ('phone-chat-' + stamp)).resolve()
    if not output.is_relative_to((ROOT / 'local').resolve()) or output.exists():
        raise RuntimeError('E_EVIDENCE_DIRECTORY')
    output.mkdir(parents=True)
    report = {'version': args.version, 'versionCode': args.version_code,
              'bundleName': args.bundle, 'checks': {}, 'verified': False, 'scope': 'physical phone UI; no AI submission or new app signing'}
    ui = SshTargetUi(HDC_TARGET)
    temporary_input = False
    original = ''
    try:
        if ui.shell('param get const.product.model').strip() == 'emulator':
            raise RuntimeError('E_PHYSICAL_PHONE_REQUIRED')
        if installed_identity(ui, args.bundle) != (args.bundle, args.version_code, args.version):
            raise RuntimeError('E_COURIER_VERSION')
        report['checks']['actual_installed_version'] = True
        ui.shell('aa start -a EntryAbility -b ' + args.bundle)
        ui.wait(lambda rows: node(rows, 'nav-create') is not None, 20)
        geometry = {}
        bars = []
        pages = [('discover', 'nav-discover', 'workspace-title', '应用发现'),
                 ('create', 'nav-create', 'creation-title', '工厂助手'),
                 ('apps', 'nav-apps', 'workspace-title', '我的应用'),
                 ('settings', 'nav-settings', 'settings-title', '配置管理')]
        for label, tab, title, text in pages:
            ui.click(tab)
            ui.wait(lambda rows: node(rows, title) is not None and node(rows, title).get('text') == text, 15)
            rows = ui.capture(output, 'header-' + label)
            geometry[label] = {'title': bounds(node(rows, title)),
                               'header': bounds(node(rows, title + '-header'))}
            bars.append([bounds(node(rows, item[1])) for item in pages])
        reference = geometry['create']
        for value in geometry.values():
            if any(abs(value['title'][index] - reference['title'][index]) > 8 for index in (0, 1, 3)):
                raise RuntimeError('E_PRIMARY_TITLE_GEOMETRY')
            if any(abs(value['header'][index] - reference['header'][index]) > 8 for index in (0, 1)):
                raise RuntimeError('E_PRIMARY_HEADER_GEOMETRY')
        if any(value != bars[0] for value in bars):
            raise RuntimeError('E_PRIMARY_TAB_GEOMETRY')
        report['checks']['four_primary_headers_aligned'] = True
        report['checks']['bottom_bar_stable'] = True
        report['geometry'] = geometry
        ui.click('nav-create')
        ui.wait(lambda rows: node(rows, 'prompt-input') is not None, 10)
        session = node(ui.layout(), 'creation-session-title').get('text', '')
        for _ in range(3):
            ui.click('nav-create')
            rows = ui.wait(lambda rows: node(rows, 'prompt-input') is not None, 10)
            if node(rows, 'creation-session-title').get('text', '') != session:
                raise RuntimeError('E_RESELECT_CHANGED_CHAT')
        report['checks']['creation_reselect_preserves_chat'] = True
        rows = ui.layout()
        original = node(rows, 'prompt-input').get('text', '')
        # Placeholder text can appear as text in some SDK layout dumps.
        if original in ('发消息，或 @ 应用', '输入消息，使用 @ 引用应用…', '描述想讨论的问题…', '描述你想实现的功能…'):
            original = ''
        resting = bounds(node(rows, 'prompt-input'))
        ui.click('prompt-input')
        if not original:
            temporary_input = True
            ui.shell("uitest uiInput text 'layout-check-1170'")
        time.sleep(.5)
        ui.capture(output, 'composer-focused')
        ui.click('creation-title')
        rows = ui.wait(lambda rows: node(rows, 'prompt-input') is not None and
                       abs(bounds(node(rows, 'prompt-input'))[1] - resting[1]) <= 8, 12)
        expected = original or 'layout-check-1170'
        if node(rows, 'prompt-input').get('text', '') != expected:
            raise RuntimeError('E_DRAFT_CHANGED')
        report['checks']['outside_tap_restores_composer_and_preserves_draft'] = True
        if temporary_input:
            ui.fill('prompt-input', '')
            temporary_input = False
        ui.click('creation-sessions')
        ui.wait(lambda rows: node(rows, 'chat-session-search') is not None and
                any(row.get('text') == '历史对话' for row in rows), 15)
        ui.capture(output, 'history')
        report['checks']['history_header_action_opens'] = True
        ui.click('nav-create')
        ui.wait(lambda rows: node(rows, 'prompt-input') is not None, 10)
        ui.capture(output, 'conversation-final')
        report['checks']['history_returns_to_conversation'] = True
        report['verified'] = all(report['checks'].values())
    except Exception as error:
        report['error'] = str(error) if str(error).startswith('E_') else type(error).__name__
        try:
            ui.capture(output, 'failure')
        except Exception:
            pass
        raise
    finally:
        if temporary_input:
            try:
                ui.fill('prompt-input', original)
                report['temporaryInputRestored'] = True
            except Exception:
                report['temporaryInputRestored'] = False
                report['verified'] = False
        ui.close()
        (output / 'acceptance.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'verified': report['verified'], 'checks': report['checks'],
                          'error': report.get('error')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
