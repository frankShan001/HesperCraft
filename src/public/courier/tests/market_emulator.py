"""Emulator-only 1.11.0 market acceptance against real Relay and Foreman RPC.

Requires the local acceptance-180 app/job fixture. AI replies are a stub. Never
installs generated apps, submits recommendations, shares content, or upgrades Courier.
An error or a missing verification exits nonzero; screenshots and a safe status
record are written under local/generated/market-1111-ui.
"""
import json
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from PIL import Image, ImageStat, ImageChops
from tls_emulator_smoke import (Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture,
                                bootstrap_files, isolated_project, build_fixture)

ROOT = Path(__file__).resolve().parents[4]
OUTPUT = ROOT / os.environ.get('COURIER_MARKET_OUTPUT', 'local/generated/market-1111-ui')
FIXTURE_PORT = 19149
sys.path.insert(0, str(ROOT / 'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process  # noqa: E402


@contextmanager
def exclusive():
    """Cooperating market runs cannot operate the emulator simultaneously."""
    import msvcrt
    path = Path(tempfile.gettempdir()) / 'courier-market-emulator.lock'
    handle = path.open('a+b')
    try:
        handle.seek(0); handle.write(b'0'); handle.flush(); handle.seek(0)
        try: msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError: raise RuntimeError('E_FIXTURE_BUSY') from None
        yield
    finally:
        try: handle.seek(0); msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        except OSError: pass
        handle.close()


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    checks = {}
    report = {'version': '1.12.1', 'verified': False, 'device': 'emulator', 'provider': 'stub',
              'splash_preview_screenshot_verified': False, 'nativeTabsTypeVerified': False,
              'nativeTabBarObserved': False, 'immersiveToggleAvailable': False,
              'immersiveToggleRoundTrip': False, 'physicalMaterialEffectVerified': False,
              'checks': checks}
    with exclusive(), Relay() as relay, temporary_fixture() as directory:
        device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'),
                          target=os.environ.get('COURIER_EMULATOR_TARGET'))
        # Refuse to replace an existing fixture or an existing forwarding rule.
        if FIXTURE_BUNDLE in device.shell('bm dump -a'):
            raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
        if ('tcp:' + str(FIXTURE_PORT) + ' ') in device.run('fport', 'ls'):
            raise RuntimeError('E_FIXTURE_PORT_BUSY')
        state_path = relay.directory / 'relay-state.json'
        state = json.loads(state_path.read_text(encoding='utf-8'))
        for identity in state['credentials'] + [state['proxy']]:
            identity['ownerId'], identity['deviceId'] = 'acceptance-owner', 'acceptance-phone'
        state_path.write_text(json.dumps(state), encoding='utf-8')
        profile = json.loads(relay.foreman_profile.read_text(encoding='utf-8'))
        profile['ownerId'], profile['deviceId'] = 'acceptance-owner', 'acceptance-phone'
        relay.foreman_profile.write_text(json.dumps(profile), encoding='utf-8')
        with Wire(relay) as wire: credential = wire.pair(relay.invite())
        bootstrap = bootstrap_files(directory, credential)
        trust = dict(relay.trust); trust['port'] = FIXTURE_PORT
        fixture_project = isolated_project(directory, trust, bootstrap)
        hap = build_fixture(fixture_project)
        if os.environ.get('COURIER_INTERACTION_ONLY') == '1' or os.environ.get('COURIER_SPRING_ONLY') == '1':
            manifest_text = (fixture_project / 'AppScope/app.json5').read_text(encoding='utf-8')
            version = re.search(r'"versionName"\s*:\s*"([^"]+)"', manifest_text)
            report['sourceVersion'] = version.group(1) if version else 'unavailable'
        baseline = ROOT / 'local/state/acceptance-180'
        jobs, apps = directory / 'jobs', directory / 'apps'
        shutil.copytree(baseline / 'jobs', jobs); shutil.copytree(baseline / 'apps', apps)
        tasks_file = jobs / 'tasks.json'; task_state = json.loads(tasks_file.read_text(encoding='utf-8'))
        external_task = next(task for task in reversed(task_state['tasks']) if task.get('kind') == 'improve')
        external_task['kind'] = 'external_install'
        external_task['sourceRef'] = {'id': 'project-external-fixture',
            'repository': 'https://github.com/example/external-fixture', 'commit': 'd' * 40,
            'subPath': 'examples/app'}
        tasks_file.write_text(json.dumps(task_state, ensure_ascii=False), encoding='utf-8')
        commit = 'a' * 40
        scope = hashlib.sha256(json.dumps(['acceptance-owner', 'acceptance-phone'],
                                          ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
        catalog_dir = jobs / 'catalog'; catalog_dir.mkdir(exist_ok=True)
        checks_fixture = {'version': 1, 'commit': commit,
                          'issues': [{'code': 'E_LICENSE_MISSING', 'severity': 'blocker',
                                      'ruleId': 'license.missing', 'path': 'LICENSE',
                                      'summary': '未找到可核对的许可证正文。'}],
                          'facts': {'bundleName': 'org.example.scan', 'versionCode': 1,
                                    'permissions': [], 'license': 'MIT'},
                          'evidence': [{'path': 'entry/src/main/module.json5', 'bytes': 42,
                                        'sha256': 'b' * 64}],
                          'scope': {'complete': True, 'scannedFiles': 3, 'scannedBytes': 100,
                                    'manifestSha256': 'c' * 64, 'excludedDirectories': [],
                                    'unscanned': [], 'reviewStatus': 'unreviewed'}}
        project = {'id': 'project-scan-fixture', 'name': '扫描样例项目', 'summary': '固定提交界面样例',
                   'repository': 'https://gitee.com/example/scan-fixture', 'commit': commit,
                   'subPath': '', 'license': 'MIT', 'permissions': [], 'permissionSource': 'source_scan',
                   'review': {'status': 'unreviewed', 'commit': commit, 'summary': '尚未人工审查。'},
                   'inspection': {'commit': commit, 'files': checks_fixture['evidence'],
                                  'checks': checks_fixture, 'scope': '有限静态初检；不构成安全保证。'}}
        (catalog_dir / (scope + '.json')).write_text(json.dumps({'version': 1, 'projects': [project],
            'recommendations': []}, ensure_ascii=False), encoding='utf-8')
        records = json.loads((jobs / 'tasks.json').read_text(encoding='utf-8')).get('tasks', [])
        workspace = next(Path(task['workspace']).parent for task in records if task.get('workspace'))
        env = {**os.environ, 'FIXTURE_PROFILE': str(relay.foreman_profile), 'FIXTURE_TASKS': str(jobs),
               'FIXTURE_APPS': str(apps), 'FIXTURE_APP_WORKSPACES': str(ROOT / 'local/workspaces'),
               'FIXTURE_WORKSPACES': str(workspace), 'FIXTURE_DEVECO': str(DEVECO),
               'COURIER_UPDATE_MANIFEST': str(OUTPUT / 'fixture-update-manifest.json'),
               'COURIER_UPDATE_RECEIPT': str(OUTPUT / 'fixture-update-receipt.json')}
        server = subprocess.Popen(['node', str(ROOT / 'src/public/devtools/tests/workspace-emulator-server.js')],
                                  cwd=ROOT, env=env, stdout=subprocess.DEVNULL,
                                  stderr=subprocess.PIPE if os.environ.get('COURIER_INTERACTION_ONLY') == '1' else subprocess.DEVNULL,
                                  text=True)
        mapping = None; installed = False
        try:
            time.sleep(2)
            if server.poll() is not None:
                if os.environ.get('COURIER_INTERACTION_ONLY') == '1':
                    codes = re.findall(r'E_[A-Z_]+', server.stderr.read())
                    print('Fixture start error code:', codes[0] if codes else 'unknown', flush=True)
                raise RuntimeError('E_FIXTURE_FOREMAN_START')
            device.run('rport', 'tcp:' + str(FIXTURE_PORT), 'tcp:' + str(relay.reg_port))
            mapping = ('tcp:' + str(FIXTURE_PORT), 'tcp:' + str(relay.reg_port))
            if 'success' not in device.run('install', '-r', str(hap)).lower(): raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: any(row.get('id') == 'nav-discover' for row in rows), 30)
            rows = device.layout()
            if any(row.get('text') == '先看看工作台' for row in rows): device.click(text='先看看工作台')
            device.wait(device.contains('灵感补给站'), 20)
            rows = device.layout()
            tabs = next((row for row in rows if row.get('id') == 'courier-native-tabs'), None)
            if not tabs: raise AssertionError('E_NATIVE_TABS_MISSING')
            if tabs.get('type'):
                if 'Tabs' not in tabs['type']: raise AssertionError('E_NATIVE_TABS_TYPE')
                report['nativeTabsTypeVerified'] = True
            report['nativeTabBarObserved'] = any('TabBar' in row.get('type', '') for row in rows)
            if not all(any(row.get('id') == nav for row in rows) for nav in
                       ('nav-discover', 'nav-apps', 'nav-create', 'nav-settings')):
                raise AssertionError('E_NATIVE_TAB_ITEMS')
            def capture(label):
                remote = '/data/local/tmp/courier-market-fixture.jpeg'
                try:
                    device.shell('snapshot_display -f ' + remote)
                    local = directory / 'screen.jpeg'; device.run('file', 'recv', remote, str(local))
                    target = OUTPUT / (label + '.png'); Image.open(local).convert('RGB').save(target)
                    return target
                finally:
                    try: device.shell('rm -f ' + remote)
                    except Exception: pass
            def luminance(path):
                with Image.open(path) as image:
                    image = image.convert('RGB'); w, h = image.size
                    sample = image.crop((w//10, h//5, w*9//10, h*4//5)).resize((80, 80)).convert('L')
                    return ImageStat.Stat(sample).median[0]
            def click_text(label, timeout=12):
                end = time.monotonic() + timeout
                while time.monotonic() < end:
                    rows = device.layout()
                    matches = [row for row in rows if row.get('text') == label]
                    if not matches: matches = [row for row in rows if label in row.get('text', '')]
                    for row in matches:
                        import re
                        bounds = [int(value) for value in re.findall(r'\d+', row.get('bounds', ''))]
                        if len(bounds) == 4 and 0 <= bounds[1] < bounds[3] <= screen_height - 80:
                            device.shell(f'uitest uiInput click {(bounds[0]+bounds[2])//2} {(bounds[1]+bounds[3])//2}')
                            return
                    device.shell(f'uitest uiInput swipe {screen_width//2} {screen_height*3//4} '
                                 f'{screen_width//2} {screen_height//3} 400')
                    time.sleep(.3)
                raise AssertionError('E_UI_CONTROL')
            def back(): click_text('‹ 返回')
            def note(name): checks[name] = True; print('PASS:', name, flush=True)
            def probe_spring():
                import threading
                with Image.open(capture('interaction-spring-before')) as screen:
                    width, height = screen.size
                def rect(identifier):
                    row = device.node(identifier)
                    return [int(value) for value in re.findall(r'\d+', row.get('bounds', ''))]
                title_before = rect('workspace-title')
                nav_ids = ('nav-discover', 'nav-apps', 'nav-create', 'nav-settings')
                bar_before = {name: rect(name) for name in nav_ids}
                failures = []
                def swipe_short_list():
                    try:
                        device.shell(f'uitest uiInput swipe {width//2} {height//3} '
                                     f'{width//2} {height*2//3} 200')
                    except Exception as error:
                        failures.append(type(error).__name__)
                action = threading.Thread(target=swipe_short_list)
                start = time.monotonic(); action.start()
                frames = []
                timings = []
                for sample_at in (.7, 1.4, 2.1):
                    time.sleep(max(0, start + sample_at - time.monotonic()))
                    frames.append(capture('interaction-spring-swipe-' + str(len(frames) + 1)))
                    timings.append(round(time.monotonic() - start, 2))
                action.join(timeout=15)
                if action.is_alive() or failures: raise AssertionError('E_SPRING_SWIPE')
                time.sleep(1.2)
                rest_after = capture('interaction-spring-after')
                report['springLayoutReturned'] = title_before == rect('workspace-title')
                report['nativeBarFixed'] = bar_before == {name: rect(name) for name in nav_ids}
                before = OUTPUT / 'interaction-spring-before.png'
                with Image.open(before) as first, Image.open(rest_after) as last:
                    crop = (0, height//8, width, height//2)
                    baseline = first.crop(crop)
                    rest = ImageStat.Stat(ImageChops.difference(baseline, last.crop(crop))).mean
                    deltas = []
                    for file in frames:
                        with Image.open(file) as middle:
                            delta = ImageStat.Stat(ImageChops.difference(baseline, middle.crop(crop))).mean
                            deltas.append(round(sum(delta)/3, 3))
                report['springFrameTimesSec'] = timings
                report['springFrameMeanDeltas'] = deltas
                report['springRestMeanDelta'] = round(sum(rest)/3, 3)
                report['springMotionCaptured'] = max(deltas) > max(1.0, report['springRestMeanDelta'] * 1.5)
                if not report['springLayoutReturned'] or not report['nativeBarFixed']:
                    raise AssertionError('E_SPRING_LAYOUT')
                if report['springMotionCaptured']: note('short_list_spring_motion_and_return')
                else: report['springLimit'] = 'swipe frames did not isolate elastic displacement'
            if os.environ.get('COURIER_SPRING_ONLY') == '1':
                report['version'] = 'interaction-fixture'
                report['scope'] = 'API 26 emulator spring probe, local fixture'
                for field in ('splash_preview_screenshot_verified', 'immersiveToggleAvailable',
                              'immersiveToggleRoundTrip', 'physicalMaterialEffectVerified'):
                    report[field] = None
                probe_spring()
                report['verified'] = report['springMotionCaptured']
                return
            if os.environ.get('COURIER_INTERACTION_ONLY') == '1':
                report['version'] = 'interaction-fixture'
                report['scope'] = 'API 26 emulator, local Relay/Foreman fixture, no AI or cloud'
                for field in ('splash_preview_screenshot_verified', 'immersiveToggleAvailable',
                              'immersiveToggleRoundTrip', 'physicalMaterialEffectVerified'):
                    report[field] = None
                with Image.open(capture('interaction-anime-discover')) as screen:
                    screen_width, screen_height = screen.size

                def has_id(identifier):
                    return any(row.get('id') == identifier for row in device.layout())

                def assert_primary(tab):
                    expected = {'nav-discover': 'workspace-title', 'nav-apps': 'workspace-title',
                                'nav-create': 'creation-title', 'nav-settings': 'settings-title'}[tab]
                    try:
                        device.wait(lambda rows: any(row.get('id') == expected for row in rows), 8)
                        if tab in ('nav-discover', 'nav-apps'):
                            title = next(row for row in device.rows if row.get('id') == expected)
                            if title.get('text') != ('发现' if tab == 'nav-discover' else '我的应用'):
                                raise AssertionError('E_WORKSPACE_PRIMARY_TITLE')
                    except AssertionError:
                        capture('interaction-navigation-failure')
                        report['navigationFailure'] = {'tab': tab,
                            'visibleIds': [row.get('id') for row in device.rows if row.get('id') and
                                           row.get('id') in ('workspace-title', 'creation-title', 'settings-title')]}
                        raise

                for tab in ('nav-apps', 'nav-create', 'nav-settings', 'nav-discover'):
                    device.click(tab); assert_primary(tab)
                    for _ in range(3):
                        device.click(tab); assert_primary(tab)
                note('four_tabs_switch_and_three_reselects_each')

                if os.environ.get('COURIER_INTERACTION_SKIP_DETAIL') != '1':
                    click_text('我的来源'); device.wait(device.contains('扫描样例项目'), 15)
                    click_text('扫描样例项目'); device.wait(device.contains('固定版本初检'), 15)
                    device.click('nav-discover'); assert_primary('nav-discover')
                    device.click('nav-apps'); device.wait(device.contains('赛博计时器'), 15)
                    click_text('赛博计时器'); device.wait(device.contains('版本历史'), 15)
                    device.click('nav-apps'); assert_primary('nav-apps')
                    device.click('nav-create'); device.click('creation-sessions'); device.wait(device.contains('历史对话'), 10)
                    device.click('nav-create'); assert_primary('nav-create')
                    device.click('nav-settings'); device.click('settings-environment')
                    device.wait(device.contains('环境自检'), 10)
                    device.click('nav-settings'); assert_primary('nav-settings')
                    note('detail_reselect_returns_to_primary')

                device.click('nav-create'); device.click('prompt-input')
                capture('interaction-prompt-focused')
                device.shell('uitest uiInput text ' + repr('测试保留 Ω 42'))
                time.sleep(.5)
                rows = device.layout()
                report['promptTextObserved'] = any('测试保留 Ω 42' in row.get('text', '') for row in rows)
                capture('interaction-prompt-typed')
                device.click('prompt-input'); capture('interaction-prompt-retapped')
                device.click('chat-mode-discuss')
                device.wait(lambda rows: any(row.get('id') == 'send-button' and row.get('text') == '发送' for row in rows), 10)
                device.click('chat-mode-build')
                device.wait(lambda rows: any(row.get('id') == 'send-button' and row.get('text') == '开始制作' for row in rows), 10)
                capture('interaction-prompt-button')
                report['modeButtonWorked'] = any(row.get('id') == 'chat-mode-build' for row in device.layout())
                device.click('prompt-input')
                prompt = device.node('prompt-input')
                bounds = [int(value) for value in re.findall(r'\d+', prompt.get('bounds', ''))]
                device.shell(f'uitest uiInput longClick {(bounds[0]+bounds[2])//2} {(bounds[1]+bounds[3])//2}')
                capture('interaction-prompt-longpress')
                report['promptTextAfterLongPress'] = any('测试保留 Ω 42' in row.get('text', '') for row in device.layout())
                device.click('creation-title'); time.sleep(.5)
                capture('interaction-prompt-outside')
                report['promptTextAfterOutside'] = any('测试保留 Ω 42' in row.get('text', '') for row in device.layout())
                if not all(report[key] for key in ('promptTextObserved', 'promptTextAfterOutside',
                                                    'promptTextAfterLongPress', 'modeButtonWorked')):
                    raise AssertionError('E_PROMPT_OR_MODE')
                note('prompt_unicode_preserved_after_outside_tap')

                device.click('nav-discover'); assert_primary('nav-discover')
                search = next((row for row in device.layout() if 'TextInput' in row.get('type', '')), None)
                if search:
                    bounds = [int(value) for value in re.findall(r'\d+', search.get('bounds', ''))]
                    device.shell(f'uitest uiInput click {(bounds[0]+bounds[2])//2} {(bounds[1]+bounds[3])//2}')
                    capture('interaction-search-focused')
                    device.shell('uitest uiInput text ' + repr('搜索 Ω'))
                    device.click('workspace-title'); capture('interaction-search-outside')
                    report['searchTextAfterOutside'] = any('搜索 Ω' in row.get('text', '') for row in device.layout())
                else:
                    report['searchTextAfterOutside'] = False
                if not report['searchTextAfterOutside']: raise AssertionError('E_SEARCH_INPUT')

                device.click('nav-settings'); device.click('settings-connection')
                device.click('connection-host'); capture('interaction-connection-focused')
                device.shell('uitest uiInput text ' + repr('uicheck'))
                click_text('连接你的工厂'); time.sleep(.4)
                capture('interaction-connection-outside')
                report['connectionTextAfterOutside'] = any('uicheck' in row.get('text', '') for row in device.layout())
                if not report['connectionTextAfterOutside']: raise AssertionError('E_CONNECTION_INPUT')
                device.click('nav-settings'); assert_primary('nav-settings')
                note('input_touch_and_connection_navigation')

                click_text('外观'); device.click('appearance-light'); time.sleep(.5)
                click_text('返回'); device.click('nav-discover'); capture('interaction-light-discover')
                device.click('nav-settings'); click_text('外观'); device.click('appearance-dark'); time.sleep(.5)
                click_text('返回'); device.click('nav-discover'); capture('interaction-dark-discover')
                device.click('nav-settings'); click_text('外观'); device.click('appearance-anime'); time.sleep(.5)
                click_text('返回'); device.click('nav-discover'); capture('interaction-anime-restored')
                note('three_theme_screenshots')
                probe_spring()
                report['verified'] = all(report[key] for key in ('promptTextObserved', 'promptTextAfterOutside',
                    'promptTextAfterLongPress', 'modeButtonWorked', 'searchTextAfterOutside',
                    'connectionTextAfterOutside', 'springLayoutReturned', 'nativeBarFixed',
                    'springMotionCaptured'))
                return
            # A fresh fixture starts in discovery using the Anime palette.
            anime = capture('discovery-anime')
            with Image.open(anime) as screen: screen_width, screen_height = screen.size
            if luminance(anime) < 145: raise AssertionError('E_DEFAULT_ANIME')
            note('default_discovery_anime')
            if not any('开源中心暂无项目' in row.get('text', '') for row in device.layout()):
                raise AssertionError('E_PUBLIC_CENTER_EMPTY')
            note('public_center_empty_state')
            click_text('我的来源'); device.wait(device.contains('扫描样例项目'), 15)
            click_text('扫描样例项目'); device.wait(device.contains('固定版本初检'), 15)
            device.wait(device.contains('暂不能构建'), 15)
            device.wait(device.contains('许可证正文'), 15)
            device.click(text='展开问题与检查依据  ⌄')
            device.wait(device.contains('E_LICENSE_MISSING'), 15)
            capture('project-scan-detail'); note('source_inspection_detail_and_blocker')
            if os.environ.get('COURIER_PROJECT_ONLY') == '1':
                report['verified'] = True
                return
            back(); device.wait(device.contains('扫描样例项目'), 15)
            device.click('nav-settings'); device.click('settings-environment')
            diagnostic = next((row.get('text', '') for row in device.layout()
                               if row.get('id') == 'native-material-diagnostics'), '')
            pattern = (r'^系统材质诊断：api=(?:\d+|unknown);support=(?:true|false|unknown);'
                       r'state=(?:enable|disable|default|unavailable|unknown);'
                       r'type=(?:immersive|other|unavailable|unknown);'
                       r'globalLevel=(?:exquisite|gentle|smooth|unavailable|unknown)$')
            if not re.fullmatch(pattern, diagnostic): raise AssertionError('E_MATERIAL_DIAGNOSTICS')
            report['nativeMaterialDiagnostics'] = diagnostic
            back()
            note('native_tabs_and_material_diagnostics')
            click_text('外观')
            device.wait(lambda rows: any(row.get('id') == 'appearance-anime' for row in rows), 10)
            # Preview is short-lived. Only report capture as verified if the splash
            # was observed both before and after capture; timing never fails the run.
            click_text('预览开屏')
            try:
                before = device.layout()
                observed = any(row.get('id') == 'courier-splash' for row in before)
                if observed:
                    capture('splash-preview')
                    after = device.layout()
                    report['splash_preview_screenshot_verified'] = any(
                        row.get('id') == 'courier-splash' for row in after)
            except (AssertionError, RuntimeError):
                report['splash_preview_screenshot_verified'] = False
            device.wait(lambda rows: any(row.get('id') == 'appearance-anime' for row in rows), 15)
            note('splash_preview_returned_to_appearance')
            device.click('appearance-preview')
            device.click('splash-skip')
            device.wait(lambda rows: any(row.get('id') == 'appearance-anime' for row in rows), 8)
            note('splash_skip_returns_to_appearance')
            toggle = next((row for row in device.layout() if row.get('id') == 'immersive-toggle'), None)
            if not toggle: raise AssertionError('E_IMMERSIVE_TOGGLE_MISSING')
            enabled_text = str(toggle.get('enabled', '')).lower()
            if enabled_text not in ('true', 'false'): raise AssertionError('E_IMMERSIVE_TOGGLE_ENABLED')
            enabled = enabled_text == 'true'
            api_match = re.search(r'api=(\d+);', diagnostic)
            expected_enabled = (bool(api_match) and int(api_match.group(1)) >= 26 and
                                'support=true;' in diagnostic and 'state=disable;' not in diagnostic)
            if enabled != expected_enabled: raise AssertionError('E_IMMERSIVE_TOGGLE_CAPABILITY')
            report['immersiveToggleAvailable'] = enabled
            if enabled:
                device.click('immersive-toggle'); time.sleep(.6)
                click_text('返回'); device.click('nav-discover'); time.sleep(.6)
                capture('discovery-immersive-off')
                device.click('nav-settings'); click_text('外观')
                device.click('immersive-toggle'); time.sleep(.6)
                click_text('返回'); device.click('nav-discover'); time.sleep(.6)
                capture('discovery-immersive-on')
                report['immersiveToggleRoundTrip'] = True
                device.click('nav-settings'); click_text('外观')
            else:
                report['immersiveToggleReason'] = 'emulator_capability_unavailable'
            note('immersive_toggle_capability_checked')
            device.click('appearance-light'); time.sleep(2)
            click_text('返回'); device.click('nav-discover'); time.sleep(1)
            light = capture('discovery-light')
            if luminance(light) < 145: raise AssertionError('E_LIGHT_APPEARANCE')
            with Image.open(anime) as first, Image.open(light) as second:
                size = (100, 180)
                diff = ImageChops.difference(first.convert('RGB').resize(size), second.convert('RGB').resize(size))
                if sum(ImageStat.Stat(diff).mean) / 3 < 1.0: raise AssertionError('E_ANIME_LIGHT_UNCHANGED')
            device.click('nav-create'); time.sleep(1)
            if luminance(capture('creation-light')) < 145: raise AssertionError('E_LIGHT_GLOBAL')
            device.click('nav-settings'); click_text('外观'); device.click('appearance-dark'); time.sleep(2)
            if luminance(capture('appearance-dark')) > 105: raise AssertionError('E_DARK_APPEARANCE')
            click_text('返回'); device.click('nav-discover'); time.sleep(1)
            if luminance(capture('discovery-dark')) > 105: raise AssertionError('E_DARK_GLOBAL')
            for nav, label in [('nav-apps', 'applications-dark'), ('nav-create', 'creation-dark'),
                               ('nav-settings', 'mine-dark')]:
                device.click(nav); time.sleep(1)
                if luminance(capture(label)) > 105: raise AssertionError('E_DARK_GLOBAL')
            device.click('nav-tasks'); time.sleep(1)
            if luminance(capture('tasks-dark')) > 105: raise AssertionError('E_DARK_GLOBAL')
            device.click('task-center-back')
            device.shell('aa force-stop ' + FIXTURE_BUNDLE)
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: any(row.get('id') == 'nav-settings' for row in rows), 30)
            if luminance(capture('restart-dark')) > 105: raise AssertionError('E_DARK_PERSISTENCE')
            device.click('nav-settings'); click_text('外观'); device.click('appearance-anime'); time.sleep(2)
            click_text('返回'); device.click('nav-discover'); time.sleep(1)
            if luminance(capture('discovery-anime-restored')) < 145: raise AssertionError('E_ANIME_APPEARANCE')
            device.shell('aa force-stop ' + FIXTURE_BUNDLE)
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: any(row.get('id') == 'nav-settings' for row in rows), 30)
            device.click('nav-settings'); device.wait(device.contains('二次元'), 10)
            capture('restart-anime'); note('three_themes_and_dark_anime_persistence')
            device.click('nav-apps')
            device.wait(device.contains('赛博计时器'), 35); device.wait(device.contains('随身清单'), 15)
            capture('applications'); click_text('赛博计时器'); device.wait(device.contains('版本历史'), 15)
            click_text('版本历史'); device.wait(device.contains('版本历史'), 10); capture('versions')
            back(); click_text('源码与分享'); device.wait(device.contains('entry/src/main/ets/pages/Index.ets'), 20)
            capture('sources'); device.shell('uitest uiInput keyEvent Back')
            device.wait(device.contains('版本历史'), 10); note('system_back_from_source')
            back(); note('applications_details_versions_sources_rpc')
            device.click('nav-apps'); click_text('随身清单')
            device.wait(device.contains('开源项目来源'), 15)
            device.wait(device.contains('github.com/example/external-fixture'), 15)
            if any(row.get('text') == '继续创作' or '源码与分享' in row.get('text', '') for row in device.layout()):
                raise AssertionError('E_EXTERNAL_SOURCE_ACTION')
            capture('external-app-origin')
            click_text('版本历史'); device.wait(device.contains('开源项目来源'), 15)
            capture('external-version-origin'); back(); back()
            note('external_origin_and_unavailable_local_source')
            device.click('nav-create'); device.wait(lambda rows: any(row.get('id') == 'creation-sessions' for row in rows), 10)
            device.click('creation-sessions'); device.wait(device.contains('历史对话'), 10); capture('sessions')
            device.click(text='返回'); device.wait(lambda rows: any(row.get('id') == 'creation-sessions' for row in rows), 10)
            # The fixture starts in the unbound default session; form navigation is read-only.
            click_text('新建应用'); device.wait(device.contains('创建草稿'), 10); capture('new-app-form')
            back(); note('creation_session_and_new_application_form')
            device.click('nav-settings'); device.click('nav-tasks'); device.wait(device.contains('任务'), 15); capture('tasks')
            click_text(records[0]['text'][:80]); device.wait(device.contains('执行阶段'), 15)
            device.wait(device.contains('应用已创建'), 15)
            if any('已完成 · 已完成' in row.get('text', '') for row in device.layout()):
                raise AssertionError('E_DUPLICATE_TASK_STATUS')
            click_text('读取完整需求'); device.wait(device.contains(records[0]['text']), 15)
            capture('task-detail'); back(); note('scoped_task_details_and_original_request')
            device.click('task-center-back'); device.wait(device.contains('任务与记录'), 10); note('mine_tasks_and_back')
            device.click('nav-settings')
            # Check access and return from every non-destructive secondary page.
            for label, expected in [('开发节点', '连接你的工厂'), ('任务通知', '任务通知'),
                                    ('环境自检', '环境自检'), ('应用更新', '应用更新'),
                                    ('数据与设备', '数据与设备')]:
                click_text(label); device.wait(device.contains(expected), 15); capture('mine-' + {
                    '开发节点':'connection', '任务通知':'notifications', '环境自检':'environment',
                    '应用更新':'updates', '数据与设备':'data'}[label]); back()
            click_text('使用指南'); device.wait(device.contains('选择接入方式'), 10)
            click_text('先看看工作台'); device.wait(device.contains('我的'), 10)
            note('mine_secondary_pages')
            report['verified'] = True
        except Exception as error:
            report['error'] = type(error).__name__
            raise
        finally:
            cleanup_error = False
            if installed:
                try: device.run('uninstall', FIXTURE_BUNDLE)
                except Exception: cleanup_error = True
            if mapping:
                try: device.run('fport', 'rm', *mapping)
                except Exception: cleanup_error = True
            try: stop_process(server)
            except Exception: cleanup_error = True
            if cleanup_error: report['verified'] = False; report['error'] = 'E_FIXTURE_CLEANUP'
            (OUTPUT / 'acceptance.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
            if cleanup_error: raise RuntimeError('E_FIXTURE_CLEANUP')


if __name__ == '__main__': main()
