"""Isolated Courier layout acceptance; run only after starting an emulator.

Uses a temporary unsigned fixture and local Relay/Foreman stub, never production.
Requires local/state/acceptance-180/{jobs,apps}, Node, DevEco, PIL and cryptography.
Run: python src/public/courier/tests/layout_emulator.py
Optionally set COURIER_EMULATOR_TARGET to the exact emulator target.
"""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

from PIL import Image
from tls_emulator_smoke import (Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture,
                                bootstrap_files, isolated_project, build_fixture)
from market_emulator import exclusive

ROOT = Path(__file__).resolve().parents[4]
OUTPUT = ROOT / os.environ.get('COURIER_LAYOUT_OUTPUT', 'local/generated/courier-layout-20261107')
PORT = 19149
sys.path.insert(0, str(ROOT / 'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process  # noqa: E402


def main():
    OUTPUT.mkdir(parents=True, exist_ok=False)
    report = {'verified': False, 'scope': 'isolated emulator, local Relay and Foreman stub',
              'checks': {}, 'screenshots': [], 'coordinates': {}, 'error': None}
    device = None
    installed = False
    mapping = None
    server = None
    try:
        with exclusive(), Relay() as relay, temporary_fixture() as directory:
            device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'),
                              target=os.environ.get('COURIER_EMULATOR_TARGET'))
            if FIXTURE_BUNDLE in device.shell('bm dump -a'):
                raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
            if ('tcp:' + str(PORT) + ' ') in device.run('fport', 'ls'):
                raise RuntimeError('E_FIXTURE_PORT_BUSY')
            state_path = relay.directory / 'relay-state.json'
            state = json.loads(state_path.read_text(encoding='utf-8'))
            for identity in state['credentials'] + [state['proxy']]:
                identity['ownerId'], identity['deviceId'] = 'acceptance-owner', 'acceptance-phone'
            state_path.write_text(json.dumps(state), encoding='utf-8')
            profile = json.loads(relay.foreman_profile.read_text(encoding='utf-8'))
            profile['ownerId'], profile['deviceId'] = 'acceptance-owner', 'acceptance-phone'
            relay.foreman_profile.write_text(json.dumps(profile), encoding='utf-8')
            with Wire(relay) as wire:
                credential = wire.pair(relay.invite())
            bootstrap = bootstrap_files(directory, credential)
            trust = dict(relay.trust); trust['port'] = PORT
            hap = build_fixture(isolated_project(directory, trust, bootstrap))
            baseline = ROOT / 'local/state/acceptance-180'
            jobs, apps = directory / 'jobs', directory / 'apps'
            shutil.copytree(baseline / 'jobs', jobs)
            shutil.copytree(baseline / 'apps', apps)
            records = json.loads((jobs / 'tasks.json').read_text(encoding='utf-8')).get('tasks', [])
            workspace = next(Path(task['workspace']).parent for task in records if task.get('workspace'))
            env = {**os.environ, 'FIXTURE_PROFILE': str(relay.foreman_profile), 'FIXTURE_TASKS': str(jobs),
                   'FIXTURE_APPS': str(apps), 'FIXTURE_APP_WORKSPACES': str(ROOT / 'local/workspaces'),
                   'FIXTURE_WORKSPACES': str(workspace), 'FIXTURE_DEVECO': str(DEVECO),
                   'COURIER_UPDATE_MANIFEST': str(OUTPUT / 'fixture-update-manifest.json'),
                   'COURIER_UPDATE_RECEIPT': str(OUTPUT / 'fixture-update-receipt.json')}
            server = subprocess.Popen(['node', str(ROOT / 'src/public/devtools/tests/workspace-emulator-server.js')],
                                      cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                time.sleep(2)
                if server.poll() is not None: raise RuntimeError('E_FIXTURE_FOREMAN_START')
                device.run('rport', 'tcp:' + str(PORT), 'tcp:' + str(relay.reg_port))
                mapping = ('tcp:' + str(PORT), 'tcp:' + str(relay.reg_port))
                if 'success' not in device.run('install', '-r', str(hap)).lower():
                    raise RuntimeError('E_FIXTURE_INSTALL')
                installed = True
                device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
                device.wait(lambda rows: any(row.get('id') == 'nav-discover' for row in rows), 30)
                if any(row.get('text') == '先看看工作台' for row in device.layout()):
                    device.click(text='先看看工作台')

                def capture(name):
                    remote = '/data/local/tmp/courier-layout-fixture.jpeg'
                    try:
                        device.shell('snapshot_display -f ' + remote)
                        image = directory / 'screen.jpeg'
                        device.run('file', 'recv', remote, str(image))
                        path = OUTPUT / (name + '.png')
                        with Image.open(image) as picture:
                            picture.convert('RGB').save(path)
                            dimensions = picture.size
                        report['screenshots'].append(path.name)
                        return dimensions
                    finally:
                        try: device.shell('rm -f ' + remote)
                        except Exception: pass

                width, height = capture('initial')
                def rect(row): return [int(v) for v in re.findall(r'\d+', row.get('bounds', ''))]
                def has(identifier): return any(row.get('id') == identifier for row in device.layout())
                def note(name): report['checks'][name] = True; print('PASS:', name, flush=True)
                def seek(identifier):
                    for _ in range(6):
                        rows = device.layout()
                        row = next((r for r in rows if r.get('id') == identifier), None)
                        if row:
                            bounds = rect(row)
                            if len(bounds) == 4 and bounds[1] >= 0 and bounds[3] < height - 60:
                                return row
                        device.shell(f'uitest uiInput swipe {width//2} {height*3//4} {width//2} {height//3} 350')
                    raise AssertionError('E_CONTROL_' + identifier)
                def click_text(value):
                    device.wait(device.contains(value), 15)
                    device.click(text=value)
                titles = [('nav-discover', 'workspace-title', '应用发现'),
                          ('nav-apps', 'workspace-title', '我的应用'),
                          ('nav-create', 'creation-title', None),
                          ('nav-settings', 'settings-title', '配置管理')]
                navs = [item[0] for item in titles]
                for tab, title_id, title_text in titles:
                    device.click(tab)
                    device.wait(lambda rows: any(r.get('id') == title_id and
                                (title_text is None or r.get('text') == title_text) for r in rows), 15)
                    rows = device.layout()
                    title = next(r for r in rows if r.get('id') == title_id)
                    report['coordinates'][tab] = {'title': rect(title),
                        'tabs': {nav: rect(next(r for r in rows if r.get('id') == nav)) for nav in navs}}
                    capture(tab)
                    if tab == 'nav-discover':
                        text = ' '.join(r.get('text', '') for r in rows)
                        if any(s in text for s in ('灵感补给站', '开源鸿蒙应用与个人创作')):
                            raise AssertionError('E_DISCOVERY_PROMOTION')
                coords = list(report['coordinates'].values())
                if len({tuple(c['title'][:2]) for c in coords}) != 1:
                    raise AssertionError('E_TITLE_ALIGNMENT')
                if any(c['tabs'] != coords[0]['tabs'] for c in coords[1:]):
                    raise AssertionError('E_TAB_ALIGNMENT')
                note('primary_titles_and_fixed_tabs'); note('discovery_no_promotion')
                device.click('nav-apps'); device.wait(device.contains('赛博计时器'), 35)
                click_text('赛博计时器'); device.wait(device.contains('版本历史'), 15)
                capture('app-detail'); device.click('nav-apps')
                device.wait(lambda rows: any(r.get('id') == 'workspace-title' and r.get('text') == '我的应用' for r in rows), 10)
                note('app_detail_reselect_returns')
                device.click('nav-settings')
                settings_ids = ('settings-connection', 'settings-node',
                                'settings-appearance', 'settings-notifications', 'settings-updates',
                                'settings-environment', 'settings-guide', 'settings-data')
                seen = set(); visible_text = []
                for _ in range(5):
                    rows = device.layout(); seen.update(r.get('id') for r in rows)
                    visible_text.extend(r.get('text', '') for r in rows)
                    device.shell(f'uitest uiInput swipe {width//2} {height*3//4} {width//2} {height//3} 350')
                if not set(settings_ids).issubset(seen):
                    report['missingSettingsIds'] = sorted(set(settings_ids) - seen)
                    raise AssertionError('E_SETTINGS_ENTRIES')
                if 'settings-inbox' in seen:
                    raise AssertionError('E_OLD_INBOX_PRESENT')
                forbidden = ('管理你的节点与偏好', '查看进度、结果和失败恢复', '查看消息与任务提醒',
                             '授权并管理云节点', '检查连接、执行与签名工具', '快递员 · 开源鸿蒙应用与个人创作')
                if any(term in text for text in visible_text for term in forbidden):
                    raise AssertionError('E_SETTINGS_EXTRANEOUS_COPY')
                capture('settings-scrolled'); note('settings_entries_and_reduced_copy')
                device.click('nav-create')
                device.fill('prompt-input', 'layout draft 42')
                device.click('nav-discover'); device.click('nav-create')
                device.wait(device.contains('layout draft 42'), 10)
                capture('draft-returned'); note('draft_survives_tab_switch')
                device.click('send-button')
                device.wait(device.contains('这是模拟引擎的测试回复。'), 30)
                capture('chat-stub-reply'); note('chat_send_and_stub_reply')
                device.click('mention-open')
                device.wait(lambda rows: any(r.get('id', '').startswith('mention-app-') for r in rows), 20)
                mention = next(r['id'] for r in device.layout() if r.get('id', '').startswith('mention-app-'))
                device.click(mention); device.wait(lambda rows: any(r.get('id') == 'mention-chip' for r in rows), 10)
                capture('mention-selected'); device.click('mention-clear')
                if has('mention-chip'): raise AssertionError('E_MENTION_CLEAR')
                note('mention_select_and_clear')
                device.click('creation-sessions'); device.wait(device.contains('历史对话'), 10)
                capture('history'); click_text('返回')
                device.wait(lambda rows: any(r.get('id') == 'prompt-input' for r in rows), 10)
                note('history_and_return')
                for theme in ('light', 'dark', 'anime'):
                    device.click('nav-settings')
                    # Re-entering the tab restores the primary page and scroll position may be retained.
                    try: device.click('settings-appearance')
                    except AssertionError:
                        seek('settings-appearance'); device.click('settings-appearance')
                    device.click('appearance-' + theme); time.sleep(.5)
                    capture('appearance-' + theme)
                    click_text('返回'); device.click('nav-discover'); capture('discover-' + theme)
                note('three_themes_selected_and_captured')
                report['verified'] = True
            finally:
                cleanup_errors = []
                if installed:
                    try: device.run('uninstall', FIXTURE_BUNDLE)
                    except Exception: cleanup_errors.append('uninstall')
                if mapping:
                    try: device.run('fport', 'rm', *mapping)
                    except Exception: cleanup_errors.append('forward')
                if server:
                    try: stop_process(server)
                    except Exception: cleanup_errors.append('server')
                if cleanup_errors:
                    report['cleanupErrors'] = cleanup_errors
                    raise RuntimeError('E_FIXTURE_CLEANUP')
    except Exception as error:
        report['verified'] = False
        report['error'] = str(error) or type(error).__name__
        raise
    finally:
        (OUTPUT / 'acceptance.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
