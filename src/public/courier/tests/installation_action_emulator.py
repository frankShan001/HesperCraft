"""Exercise delayed installation reads without any business install or real service."""
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import time

from PIL import Image, ImageChops
from tls_emulator_smoke import (Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture,
                                bootstrap_files, isolated_project, build_fixture)
from market_emulator import exclusive

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process


def main():
    out = ROOT / os.environ.get('COURIER_INSTALLATION_OUTPUT', 'local/generated/installation-state-1396-20261115/fixture')
    out.mkdir(parents=True, exist_ok=True)
    device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'), target='127.0.0.1:5555')
    with exclusive(), Relay() as relay, temporary_fixture() as temp:
        if FIXTURE_BUNDLE in device.shell('bm dump -a'):
            raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
        port = 19153
        if ('tcp:' + str(port) + ' ') in device.run('fport', 'ls'):
            raise RuntimeError('E_FIXTURE_PORT_BUSY')
        with Wire(relay) as wire:
            credential = wire.pair(relay.invite())
        project = isolated_project(temp, {**relay.trust, 'port': port}, bootstrap_files(temp, credential))
        print('Building isolated query fixture', flush=True)
        hap = build_fixture(project)
        jobs, apps, work = temp / 'jobs', temp / 'apps', temp / 'work'
        for folder in (jobs, apps, work):
            folder.mkdir()
        mode = out / 'query-state.txt'
        mode.write_text('absent', encoding='utf-8')
        trace = out / 'requests.jsonl'
        trace.write_text('', encoding='utf-8')
        all_pages = os.environ.get('COURIER_INSTALLATION_ALL_PAGES') == '1'
        list_mode = out / 'list-state.json'
        list_mode.write_text(json.dumps({'state': 'unknown', 'delayMs': 0}), encoding='utf-8')
        env = {**os.environ, 'FIXTURE_LIBRARY': '1', 'FIXTURE_INSTALLATION_QUERY_STATE': str(mode),
               'FIXTURE_TRACE': str(trace), 'FIXTURE_PROFILE': str(relay.foreman_profile),
               'FIXTURE_TASKS': str(jobs), 'FIXTURE_APPS': str(apps), 'FIXTURE_WORKSPACES': str(work),
               'FIXTURE_DEVECO': str(DEVECO), 'COURIER_UPDATE_MANIFEST': str(out / 'absent-update.json'),
               'COURIER_UPDATE_RECEIPT': str(out / 'update-receipt.json')}
        if all_pages:
            env['FIXTURE_INSTALLATION_LIST_STATE'] = str(list_mode)
        log = (out / 'server.log').open('w', encoding='utf-8')
        server = subprocess.Popen(['node', str(ROOT / 'src/public/devtools/tests/workspace-emulator-server.js')],
                                  cwd=ROOT, env=env, stdout=log, stderr=log)
        installed = mapped = False
        has = lambda rows, key: any(r.get('id') == key for r in rows)

        def action_label(rows):
            action = next(r for r in rows if r.get('id') == 'app-detail-primary')
            return ''.join(r.get('text', '') for r in rows if r.get('type') == 'Text' and
                           r.get('hierarchy', '').startswith(action['hierarchy'] + ','))

        def capture(name):
            remote = '/data/local/tmp/courier-query-action.jpeg'
            device.shell('snapshot_display -f ' + remote)
            device.run('file', 'recv', remote, str(out / (name + '.jpeg')))
            rows = device.layout()
            assert not any(r.get('type') == 'Text' and any(old in r.get('text', '') for old in
                           ('核对安装', '安装状态待核对', '正在检查…')) for r in rows), 'E_LEGACY_INSTALLATION_COPY'
            (out / (name + '.layout.json')).write_text(json.dumps(rows, ensure_ascii=False), encoding='utf-8')
            return rows

        list_checks = []

        def configure_list(delay=0, state='unknown', fail=False):
            list_mode.write_text(json.dumps({'state': state, 'delayMs': delay, 'fail': fail}), encoding='utf-8')

        def loading_rows(rows):
            return [r for r in rows if r.get('id', '').startswith('market-action-progress-')]

        def settled(timeout=25):
            return device.wait(lambda rows: not loading_rows(rows), timeout)

        def refresh_list():
            device.shell('uitest uiInput swipe 660 980 660 2360 600')

        def check_list_loading(name, trigger, animated=False, timeout=False):
            configure_list(70000 if timeout else 6500)
            trigger()
            rows = device.wait(lambda rs: bool(loading_rows(rs)), 15)
            for spinner in loading_rows(rows):
                identifier = spinner['id'].replace('market-action-progress-', 'market-action-', 1)
                action = next(r for r in rows if r.get('id') == identifier)
                assert action.get('enabled') == 'false', identifier
                assert not any(r.get('type') == 'Text' and r.get('text') and
                               r.get('hierarchy', '').startswith(action['hierarchy'] + ',') for r in rows), identifier
            pending = next((r for r in rows if r.get('id') == 'market-action-fixture-project-2'), None)
            if pending:
                assert pending.get('enabled') == 'true', 'E_REAL_TASK_PROGRESS_DISABLED'
            capture(name + '-loading')
            if animated:
                spinner = loading_rows(rows)[0]
                box = list(map(int, re.findall(r'\d+', spinner['bounds'])))
                time.sleep(.3); capture(name + '-loading-two')
                with Image.open(out / (name + '-loading.jpeg')) as first, Image.open(out / (name + '-loading-two.jpeg')) as second:
                    assert ImageChops.difference(first.crop(box), second.crop(box)).getbbox(), 'E_LIST_SPINNER_STATIC'
            settled(75 if timeout else 25); capture(name + '-settled')
            list_checks.append(name)
            print('PASS list route: ' + name, flush=True)
            configure_list()

        def check_all_lists():
            device.click('nav-apps')
            device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 20); settled()
            device.click('library-layout-toggle')
            check_list_loading('my-apps-list', refresh_list, animated=True)
            device.click('library-layout-toggle')
            check_list_loading('my-apps-grid', refresh_list)
            configure_list(6500)
            device.click('market-detail-fixture-installed')
            rows = device.wait(lambda rs: has(rs, 'app-detail-action-progress'), 15)
            assert action_label(rows) == ''
            capture('managed-app-detail-loading')
            device.wait(lambda rs: not has(rs, 'app-detail-action-progress'), 20)
            capture('managed-app-detail-retry'); list_checks.append('managed-app-detail')
            device.click('app-detail-back'); configure_list()
            device.click('library-filter-collected'); device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 20); settled()
            check_list_loading('collected-grid', refresh_list)
            device.click('market-detail-fixture-project-3')
            rows = device.wait(lambda rs: has(rs, 'app-detail-action-progress'), 15)
            assert action_label(rows) == ''
            capture('collected-project-detail-loading')
            device.wait(lambda rs: not has(rs, 'app-detail-action-progress'), 20)
            capture('collected-project-detail-ready'); list_checks.append('collected-project-detail')
            device.click('app-detail-back')
            device.click('library-search-open'); device.wait(lambda rs: has(rs, 'library-search-input'), 5)
            device.fill('library-search-input', '示例', keyboard=True); device.click(text='搜索')
            device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 20); settled(); capture('my-apps-search')
            list_checks.append('my-apps-search')
            device.click('nav-discover')
            device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 25); settled()
            check_list_loading('discovery-home', refresh_list)
            device.click('market-types-open'); device.click('market-category-games')
            device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 20); settled()
            check_list_loading('category-grid', refresh_list)
            device.click('library-search-open'); device.wait(lambda rs: has(rs, 'library-search-input'), 5)
            device.fill('library-search-input', '示例', keyboard=True); device.click(text='搜索')
            device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 20); settled(); capture('discovery-search')
            list_checks.append('discovery-search')
            device.click('nav-discover'); device.click('market-rankings-open')
            device.wait(lambda rs: has(rs, 'ranking-row-1'), 20); settled(); capture('ranking-stars')
            device.click('ranking-tab-downloads'); device.wait(lambda rs: has(rs, 'ranking-row-1'), 20); settled(); capture('ranking-downloads')
            list_checks.extend(['ranking-stars', 'ranking-downloads'])
            device.click('nav-discover'); device.click('market-types-open'); device.click('market-category-games')
            device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 20); settled()

        try:
            time.sleep(1)
            assert server.poll() is None
            device.run('rport', 'tcp:' + str(port), 'tcp:' + str(relay.reg_port)); mapped = True
            assert 'success' in device.run('install', '-r', str(hap)).lower(); installed = True
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rs: has(rs, 'nav-discover'), 30)
            if all_pages:
                check_all_lists()
            device.click('nav-discover'); device.click('market-types-open'); device.click('market-category-games')
            device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 25)
            device.click('market-detail-fixture-project-3')
            rows = device.wait(lambda rs: has(rs, 'app-detail-action-progress'), 15)
            action = next(r for r in rows if r.get('id') == 'app-detail-primary')
            assert action.get('enabled') == 'false'
            assert action_label(rows) == ''
            assert not any(r.get('type') == 'Text' and r.get('text') in ('核对安装', '正在检查…') for r in rows)
            capture('checking-one'); time.sleep(.4); capture('checking-two')
            box = list(map(int, re.findall(r'\d+', action['bounds'])))
            with Image.open(out / 'checking-one.jpeg') as first, Image.open(out / 'checking-two.jpeg') as second:
                assert ImageChops.difference(first.crop(box), second.crop(box)).getbbox(), 'E_SPINNER_STATIC'
            device.wait(lambda rs: not has(rs, 'app-detail-action-progress') and has(rs, 'app-detail-primary'), 20)
            assert action_label(device.layout()) == '安装'
            capture('install-ready')
            before_detail = len([json.loads(line) for line in trace.read_text(encoding='utf-8').splitlines()
                                 if json.loads(line)['op'] == 'catalog.get'])
            for value, label in [('unknown', '重试'), ('installed', '打开'), ('update', '更新')]:
                mode.write_text(value, encoding='utf-8')
                if value == 'installed':
                    device.click('app-detail-primary')  # Retry only, never the install action.
                else:
                    device.click('app-detail-back')
                    device.click('market-detail-fixture-project-3')
                device.wait(lambda rs: has(rs, 'app-detail-action-progress'), 15)
                rows = device.wait(lambda rs: not has(rs, 'app-detail-action-progress') and
                                   has(rs, 'app-detail-primary') and action_label(rs) == label, 25)
                if value == 'unknown':
                    assert has(rows, 'app-installation-status-error')
                capture(value)
            if all_pages:
                configure_list()
                device.click('app-developer-open')
                device.wait(lambda rs: has(rs, 'developer-back'), 15)
                device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 20); settled()
                check_list_loading('developer-apps', refresh_list)
                device.click('nav-apps'); device.click('library-filter-all')
                device.wait(lambda rs: has(rs, 'market-detail-fixture-project-3'), 20); settled()
                check_list_loading('list-timeout', refresh_list, timeout=True)
                configure_list(6500); refresh_list()
                device.wait(lambda rs: bool(loading_rows(rs)), 15)
                stop_process(server)
                device.wait(lambda rs: not loading_rows(rs), 15)
                capture('disconnected-no-spinner'); list_checks.append('disconnect-stops-loading')
            calls = [json.loads(line) for line in trace.read_text(encoding='utf-8').splitlines()]
            assert len([c for c in calls if c['op'] == 'catalog.get']) - before_detail == 3
            assert not any(c['op'] in ['catalog.select', 'projects.install', 'apps.install', 'apps.open'] for c in calls)
            result = {'passed': True, 'spinnerOnlyWhileLoading': True, 'spinnerAnimated': True,
                      'disabledDuringRead': True, 'resolvedInstallOpenUpdate': True, 'unknownHasRetry': True,
                      'detailReadsBounded': True, 'listRoutes': list_checks,
                      'noBusinessInstall': True, 'productionUntouched': True}
            (out / 'acceptance.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
            print(json.dumps(result), flush=True)
        except Exception:
            if installed:
                capture('failure')
            raise
        finally:
            try:
                if installed: device.run('uninstall', FIXTURE_BUNDLE)
                if mapped: device.run('fport', 'rm', 'tcp:' + str(port), 'tcp:' + str(relay.reg_port))
            finally:
                stop_process(server); log.close()
                device.shell('aa start -b com.harmonyfactory.courier.firstconnect -a EntryAbility')


if __name__ == '__main__':
    main()
