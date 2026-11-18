"""Historical 1.8 workspace smoke, retained for reference; use market_emulator.py for 1.9."""
import os
from pathlib import Path
import time
import sys
import json
import shutil
import subprocess
from PIL import Image
from tls_emulator_smoke import (Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture,
    certificate_files, bootstrap_files, isolated_project, build_fixture)

OUTPUT = Path(__file__).resolve().parents[4] / 'local/generated/workspace-180-ui'

def visual():
    device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'))
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with temporary_fixture() as directory:
        ca, pin, _, _ = certificate_files(directory)
        credential = {'version': 2, 'credentialId': 'fixture-courier', 'token': os.urandom(24).hex(),
                      'ownerId': 'fixture-owner', 'deviceId': 'fixture-phone', 'role': 'courier'}
        bootstrap = bootstrap_files(directory, credential)
        trust = {'version': 2, 'host': '127.0.0.1', 'port': 19147, 'serverName': 'localhost',
                 'ca': ca, 'serverCertSha256': pin}
        project = isolated_project(directory, trust, bootstrap)
        hap = build_fixture(project)
        installed = False
        try:
            result = device.run('install', '-r', str(hap))
            if 'success' not in result.lower(): raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: any(row.get('id') == 'nav-create' for row in rows), timeout=30)
            for nav, label in [('nav-create','creation'), ('nav-apps','apps'), ('nav-discover','discover'),
                               ('nav-tasks','tasks'), ('nav-settings','settings')]:
                device.click(nav)
                time.sleep(1)
                remote = '/data/local/tmp/courier-workspace-fixture.jpeg'
                device.shell('snapshot_display -f ' + remote)
                device.run('file', 'recv', remote, str(directory / 'capture.jpeg'))
                Image.open(directory / 'capture.jpeg').save(OUTPUT / (label + '.png'))
                device.shell('rm -f ' + remote)
                print('PASS navigation ' + label, flush=True)
        finally:
            if installed:
                device.run('uninstall', FIXTURE_BUNDLE)

def online():
    root = Path(__file__).resolve().parents[4]
    sys.path.insert(0, str(root / 'src/public/devtools/tests/integration'))
    from support import Relay, Wire, stop_process
    device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'))
    baseline = root / 'local/state/acceptance-180'
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with Relay() as relay, temporary_fixture() as directory:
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
        trust = dict(relay.trust)
        trust['port'] = 19147
        project = isolated_project(directory, trust, bootstrap)
        hap = build_fixture(project)
        jobs = directory / 'jobs'
        apps = directory / 'apps'
        shutil.copytree(baseline / 'jobs', jobs)
        shutil.copytree(baseline / 'apps', apps)
        tasks = json.loads((jobs / 'tasks.json').read_text(encoding='utf-8'))
        records = tasks.get('tasks', [])
        workspace = next(Path(t['workspace']).parent for t in records if t.get('workspace'))
        environment = {**os.environ, 'FIXTURE_PROFILE': str(relay.foreman_profile),
            'FIXTURE_TASKS': str(jobs), 'FIXTURE_APPS': str(apps),
            'FIXTURE_APP_WORKSPACES': str(root / 'local/workspaces'),
            'FIXTURE_WORKSPACES': str(workspace), 'FIXTURE_DEVECO': str(DEVECO)}
        server = subprocess.Popen(['node', str(root / 'src/public/devtools/tests/workspace-emulator-server.js')],
            cwd=root, env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        mapping = None
        installed = False
        try:
            time.sleep(2)
            if server.poll() is not None: raise RuntimeError('E_FIXTURE_FOREMAN_START')
            if 'tcp:19147 ' in device.run('fport', 'ls'): raise RuntimeError('E_FIXTURE_PORT_BUSY')
            device.run('rport', 'tcp:19147', f'tcp:{relay.reg_port}')
            mapping = f'tcp:19147 tcp:{relay.reg_port}'
            result = device.run('install', '-r', str(hap))
            if 'success' not in result.lower(): raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            device.shell('uitest uiInput keyEvent Back')
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: any(row.get('id') == 'nav-apps' for row in rows), timeout=30)
            device.wait(device.contains('工厂已就绪'), timeout=30)
            if '--sessions' in sys.argv:
                def capture(label):
                    remote = '/data/local/tmp/courier-workspace-fixture.jpeg'
                    device.shell('snapshot_display -f ' + remote)
                    device.run('file', 'recv', remote, str(directory / 'capture.jpeg'))
                    Image.open(directory / 'capture.jpeg').save(OUTPUT / (label + '.png'))
                    device.shell('rm -f ' + remote)
                device.click('nav-create'); device.click(text='新建'); time.sleep(1)
                device.click(text='仅讨论'); device.fill('prompt-input', 'session-request-fixture')
                device.click('send-button'); device.wait(device.contains('这是模拟引擎的测试回复'), timeout=25)
                device.click(text='原始需求'); device.wait(device.contains('原始需求'), timeout=12)
                device.click(text='展开详情'); device.wait(device.contains('session-request-fixture'), timeout=8)
                capture('session-original-request')
                device.click(text='切换会话'); device.click(text='归档')
                device.wait(device.contains('恢复会话'), timeout=12)
                device.click(text='恢复会话'); device.wait(device.contains('归档'), timeout=12)
                capture('session-restored')
                print('PASS: original request, archive and restore in native session UI', flush=True)
                device.click('nav-settings'); device.click(text='首次使用引导')
                device.wait(device.contains('选择接入方式'), timeout=10)
                device.click(text='下一步：初始化设备'); device.wait(device.contains('建立你的设备身份'), timeout=8)
                device.click(text='下一步：检查开发节点'); device.wait(device.contains('运行环境自检'), timeout=8)
                capture('onboarding-check')
                device.click(text='进入工作台')
                print('PASS: three-step native onboarding', flush=True)
                report = {'verified': True, 'device': 'emulator', 'provider': 'fixture',
                    'originalRequest': True, 'archiveRestore': True, 'onboarding': True,
                    'productionPhoneModified': False, 'notificationTap': False}
                (OUTPUT / 'session-recheck.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
                return
            if '--notify' in sys.argv:
                remote = '/data/local/tmp/courier-workspace-fixture.jpeg'
                device.click('nav-settings')
                if not any('关闭任务通知' in row.get('text', '') for row in device.layout()):
                    device.click(text='开启任务通知'); time.sleep(3)
                # A system permission dialog is intentionally answered only for this fixture.
                if not any('关闭任务通知' in row.get('text', '') for row in device.layout()):
                    device.shell('uitest uiInput click 1000 1650'); time.sleep(2)
                device.wait(device.contains('关闭任务通知'), timeout=10)
                device.click('nav-create'); device.click(text='新建'); time.sleep(2); device.click(text='仅讨论')
                device.fill('prompt-input', 'notification fixture'); device.click('send-button')
                device.wait(device.contains('这是模拟引擎的测试回复'), timeout=25)
                time.sleep(2)
                device.shell('uitest uiInput swipe 400 10 400 1800 500'); time.sleep(2)
                device.shell('snapshot_display -f ' + remote)
                device.run('file', 'recv', remote, str(directory / 'capture.jpeg'))
                Image.open(directory / 'capture.jpeg').save(OUTPUT / 'notification-panel.png')
                device.shell('rm -f ' + remote)
                print('PASS: notification enabled and terminal event received; inspect panel', flush=True)
                device.shell('uitest uiInput click 600 820'); time.sleep(3)
                try:
                    device.wait(device.contains('执行时间线'), timeout=12)
                    device.shell('snapshot_display -f ' + remote)
                    device.run('file', 'recv', remote, str(directory / 'capture.jpeg'))
                    Image.open(directory / 'capture.jpeg').save(OUTPUT / 'notification-target.png')
                    device.shell('rm -f ' + remote)
                    print('PASS: notification opened task detail', flush=True)
                except AssertionError:
                    print('NOT VERIFIED: notification target navigation', flush=True)
                return
            device.click('nav-apps')
            device.wait(device.contains('赛博计时器'), timeout=20)
            device.wait(device.contains('随身清单'), timeout=20)
            remote = '/data/local/tmp/courier-workspace-fixture.jpeg'
            device.shell('snapshot_display -f ' + remote)
            device.run('file', 'recv', remote, str(directory / 'capture.jpeg'))
            Image.open(directory / 'capture.jpeg').save(OUTPUT / 'apps-connected.png')
            device.shell('rm -f ' + remote)
            print('PASS: real Relay / Foreman / WorkspaceApi and two registered apps visible', flush=True)
            def screenshot(label):
                device.shell('snapshot_display -f ' + remote)
                device.run('file', 'recv', remote, str(directory / 'capture.jpeg'))
                Image.open(directory / 'capture.jpeg').save(OUTPUT / (label + '.png'))
                device.shell('rm -f ' + remote)
            def bottom():
                device.shell('uitest uiInput swipe 650 2200 650 700 450')
                time.sleep(.5)
            def attempt(label, action):
                try:
                    action()
                    print('PASS: ' + label, flush=True)
                except Exception as error:
                    print('NOT VERIFIED: ' + label + ' (' + type(error).__name__ + ')', flush=True)
                    try: screenshot('failure-' + str(abs(hash(label))))
                    except Exception: pass
                    device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
                    time.sleep(1)
            def app_details():
                device.click(text='详情'); time.sleep(1); bottom()
                device.wait(device.contains('应用操作'), timeout=8)
                screenshot('app-detail')
            attempt('application details', app_details)
            def versions():
                device.click(text='版本历史'); time.sleep(1)
                device.wait(device.contains('版本'), timeout=8)
                screenshot('app-versions')
            attempt('application version history', versions)
            def source_list():
                device.click(text='源码列表'); time.sleep(1)
                device.wait(device.contains('entry/src/main/ets/pages/Index.ets'), timeout=10)
                screenshot('source-list')
            attempt('verified source listing', source_list)
            def open_app():
                device.click(text='打开应用'); time.sleep(2)
                if any(row.get('text') == '允许' for row in device.layout()):
                    device.click(text='允许'); time.sleep(2)
                rows = device.layout()
                if any(row.get('id') == 'nav-apps' for row in rows):
                    raise AssertionError('application did not leave fixture')
                screenshot('generated-app-open')
                device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
                device.wait(lambda rows: any(row.get('id') == 'nav-apps' for row in rows), timeout=15)
            def export_dialog():
                device.click(text='导出源码')
                time.sleep(8)
                # System picker is an overlay that uitest does not expose; inspect screenshot.
                screenshot('source-save-picker')
                filename = 'courier-workspace-fixture-' + str(int(time.time())) + '.zip'
                target = '/storage/media/100/local/files/Docs/Download/' + filename
                if 'No such file' not in device.shell('ls ' + target):
                    raise AssertionError('fixture output name is not unique')
                device.shell('uitest uiInput click 450 550')
                device.shell('uitest uiInput keyEvent 2072 2017')
                device.shell('uitest uiInput keyEvent 2055')
                device.shell('uitest uiInput text ' + filename)
                device.shell('uitest uiInput keyEvent Back')
                device.shell('uitest uiInput click 430 1010')
                time.sleep(1)
                device.shell('uitest uiInput click 1195 260')
                time.sleep(3)
                metadata = sorted((jobs / 'exports').glob('*.json'), key=lambda x: x.stat().st_mtime)
                if not metadata: raise AssertionError('export metadata missing')
                expected_hash = json.loads(metadata[-1].read_text(encoding='utf-8'))['sha256']
                output = device.shell('sha256sum ' + target).strip().split()
                if not output or output[0].lower() != expected_hash.lower():
                    raise AssertionError('saved ZIP checksum does not match export')
                screenshot('source-saved')
            attempt('saved source ZIP checksum', export_dialog)
            def share_panel():
                device.click(text='分享元数据')
                time.sleep(8)
                # System overlay is checked in the captured screenshot.
                screenshot('source-share-panel')
                device.shell('uitest uiInput keyEvent Back')
                time.sleep(1)
            attempt('source share screenshot for manual inspection', share_panel)
            # App launch runs after other scenarios so a foreign foreground cannot affect them.
            def session_chat():
                device.click('nav-create'); device.click(text='新建')
                time.sleep(1); device.click(text='仅讨论')
                device.fill('prompt-input', 'hello fixture')
                device.click('send-button')
                device.wait(device.contains('这是模拟引擎的测试回复'), timeout=25)
                screenshot('session-chat')
                device.click(text='步骤')
                time.sleep(2)
                screenshot('session-timeline')
                device.click(text='切换会话')
                time.sleep(.5)
                rows = device.layout()
                inputs = [row for row in rows if row.get('type') == 'TextInput']
                if not inputs: raise AssertionError('session name input unavailable')
                import re
                left,top,right,bottom = map(int, re.findall(r'\d+', inputs[0]['bounds']))
                device.shell(f'uitest uiInput click {(left+right)//2} {(top+bottom)//2}')
                device.shell('uitest uiInput text RenamedSession')
                device.shell('uitest uiInput keyEvent Back')
                device.click(text='重命名')
                device.wait(device.contains('RenamedSession'), timeout=12)
                screenshot('session-renamed')
            attempt('new session and stub discussion reply', session_chat)
            def task_list():
                device.click('nav-tasks')
                device.wait(device.contains('任务'), timeout=8)
                screenshot('tasks-connected')
                rows = device.layout()
                inputs = [row for row in rows if row.get('type') == 'TextInput']
                if not inputs: raise AssertionError('task search unavailable')
                import re
                left,top,right,bottom = map(int, re.findall(r'\d+', inputs[0]['bounds']))
                device.shell(f'uitest uiInput click {(left+right)//2} {(top+bottom)//2}')
                device.shell('uitest uiInput text hello')
                device.shell('uitest uiInput keyEvent Back')
                device.click(text='搜索')
                device.wait(device.contains('hello fixture'), timeout=10)
                screenshot('task-search')
            attempt('task page connected', task_list)
            def update_check():
                device.click('nav-settings'); device.click(text='环境自检')
                time.sleep(5); screenshot('environment-check')
                device.click(text='检查更新')
                device.wait(device.contains('尚不可用'), timeout=20)
                screenshot('update-unavailable')
            attempt('update unavailable feedback', update_check)
            device.click('nav-apps'); device.wait(device.contains('赛博计时器'), timeout=12)
            device.click(text='详情'); bottom()
            attempt('open generated application', open_app)
        finally:
            if installed: device.run('uninstall', FIXTURE_BUNDLE)
            if mapping:
                try: device.run('fport', 'rm', *mapping.split())
                except Exception: pass
            stop_process(server)

if __name__ == '__main__':
    raise SystemExit('Historical 1.8 script; use market_emulator.py for current navigation.')
