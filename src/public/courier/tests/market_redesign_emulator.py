"""Short emulator-only acceptance for the combined library and categorized market.

Requires the local acceptance-180 app/job fixture. AI replies are a stub. Never
installs generated apps, submits recommendations, shares content, or upgrades Courier.
An error or a missing verification exits nonzero; screenshots and a safe status
record are written under local/generated/market-redesign-20261109. Catalog and
device-installation facts are fixtures, not production/device evidence.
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
OUTPUT = ROOT / os.environ.get('COURIER_MARKET_OUTPUT', 'local/generated/market-redesign-20261109')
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
    report = {'verified': False, 'device': 'emulator', 'provider': 'stub',
              'inventory': 'stub', 'checks': checks}
    with exclusive(), Relay() as relay, temporary_fixture() as directory:
        device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'),
                          target=os.environ.get('COURIER_EMULATOR_TARGET', '127.0.0.1:15551'))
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
        env = {**os.environ, 'FIXTURE_LIBRARY': '1', 'FIXTURE_PROFILE': str(relay.foreman_profile), 'FIXTURE_TASKS': str(jobs),
               'FIXTURE_APPS': str(apps), 'FIXTURE_APP_WORKSPACES': str(ROOT / 'local/workspaces'),
               'FIXTURE_WORKSPACES': str(workspace), 'FIXTURE_DEVECO': str(DEVECO),
               'COURIER_UPDATE_MANIFEST': str(OUTPUT / 'fixture-update-manifest.json'),
               'COURIER_UPDATE_RECEIPT': str(OUTPUT / 'fixture-update-receipt.json')}
        if os.environ.get('COURIER_DISCOVERY_ONLY')=='1': env['FIXTURE_RANKING_RETRY']='1'
        server = subprocess.Popen(['node', str(ROOT / 'src/public/devtools/tests/workspace-emulator-server.js')],
                                  cwd=ROOT, env=env, stdout=subprocess.DEVNULL,
                                  stderr=subprocess.PIPE if os.environ.get('COURIER_INTERACTION_ONLY') == '1' else subprocess.DEVNULL,
                                  text=True)
        mapping = None; installed = False
        try:
            time.sleep(2)
            if server.poll() is not None: raise RuntimeError('E_FIXTURE_FOREMAN_START')
            device.run('rport', 'tcp:' + str(FIXTURE_PORT), 'tcp:' + str(relay.reg_port))
            mapping = ('tcp:' + str(FIXTURE_PORT), 'tcp:' + str(relay.reg_port))
            if 'success' not in device.run('install', '-r', str(hap)).lower(): raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: any(r.get('id') == 'nav-discover' for r in rows), 30)
            if any(r.get('text') == '先看看工作台' for r in device.layout()): device.click(text='先看看工作台')
            def capture(name):
                remote='/data/local/tmp/courier-redesign.jpeg'
                device.shell('snapshot_display -f '+remote)
                local=directory/'screen.jpeg'; device.run('file','recv',remote,str(local))
                Image.open(local).convert('RGB').save(OUTPUT/(name+'.png'))
                device.shell('rm -f '+remote)
            def note(name): checks[name]=True; print('PASS:',name,flush=True)
            device.click(identifier='nav-discover')
            device.wait(lambda rows:any(r.get('id')=='discovery-banner' for r in rows),30)
            if os.environ.get('COURIER_DISCOVERY_ONLY') == '1':
                rows=device.layout()
                assert not any(r.get('id') in ('market-category-all','market-category-other','discovery-priority') for r in rows)
                device.wait(lambda rs:any(r.get('id','').startswith('latest-preview-fixture') for r in rs),30)
                assert not any(r.get('id','').startswith('market-category-') for r in device.layout())
                capture('01-discovery'); note('compact discovery and latest preview')
                device.click('market-types-open')
                rows=device.wait(lambda rs:any(r.get('id')=='category-index-title' for r in rs),15)
                assert len([r for r in rows if r.get('id','').startswith('market-category-')])==6
                capture('02-category-index')
                device.click('market-category-games')
                device.wait(device.contains('动画示例'),20)
                device.click('market-detail-fixture-project-1')
                device.wait(lambda rs:any(r.get('id')=='app-developer-open' for r in rs),20)
                device.shell('uitest uiInput keyEvent Back')
                device.wait(lambda rs:any(r.get('id')=='category-title' for r in rs),15)
                device.shell('uitest uiInput keyEvent Back')
                device.wait(lambda rs:any(r.get('id')=='category-index-title' for r in rs),15)
                device.click('page-back')
                device.wait(lambda rs:any(r.get('id')=='market-types-open' for r in rs),15)
                note('category detail returns through index to discovery')
                device.click('market-rankings-open')
                device.wait(lambda rs:any(r.get('id')=='ranking-tab-stars' for r in rs),20)
                assert not any(r.get('id')=='ranking-tab-recent' for r in device.layout())
                device.click('ranking-tab-downloads')
                device.wait(lambda rs:any(r.get('id')=='ranking-row-1' for r in rs),20)
                capture('03-rankings');note('rankings contain stars and downloads')
                device.click('page-back')
                device.click('market-latest-open')
                device.wait(device.contains('最新应用暂不可用，请点右上角刷新。'),25)
                device.click('latest-refresh')
                device.wait(lambda rs:any(r.get('id')=='latest-row-1' for r in rs),20)
                assert not any(r.get('id','').startswith('ranking-tab-') for r in device.layout())
                capture('04-latest')
                device.click('market-detail-fixture-project-1')
                device.wait(lambda rs:any(r.get('id')=='app-developer-open' for r in rs),20)
                device.shell('uitest uiInput keyEvent Back')
                device.wait(lambda rs:any(r.get('id')=='latest-row-1' for r in rs),20)
                note('latest independent page retry and detail return')
                device.click('nav-discover'); device.click('library-search-open')
                device.click('search-type-atomicService')
                device.wait(device.contains('构建中的示例'),20)
                assert not device.contains('动画示例')(device.layout())
                capture('03-type-filter'); note('atomic-service-only search')
                device.click('search-type-all'); device.wait(device.contains('动画示例'),20)
                device.wait(device.contains('构建中的示例'),20); note('all types restore search results')
                device.click('market-detail-fixture-project-2')
                device.click('app-collect-top'); device.wait(device.contains('♥ 已收藏'),15)
                device.click('app-collect-top'); device.wait(device.contains('♡ 收藏'),15)
                note('app favorite can be added and removed')
                device.click('app-repository-star')
                device.wait(device.contains('去配置'),15)
                capture('04-star'); device.click(text='稍后'); note('Star prompts for Git setup')
                device.click('app-developer-open'); device.click(text='收藏开发者')
                device.wait(device.contains('已收藏'),10)
                device.shell('uitest uiInput keyEvent Back'); device.wait(device.contains('收藏的开发者'),15)
                capture('05-developer'); note('saved developer accessible from discovery')
                report['verified']=True
                return
            device.wait(device.contains('动画示例'),30); capture('01-discovery')
            rows=device.layout()
            assert any(r.get('text')=='游戏娱乐' for r in rows)
            note('discovery banner and categorized group')
            assert not any(r.get('id') in ('market-category-all','market-category-other','discovery-priority') for r in rows)
            device.node('market-latest-open'); device.click('market-types-open')
            row=device.node('market-category-games'); bounds=list(map(int,re.findall(r'\d+',row['bounds'])))
            if len(bounds)!=4 or bounds[0]>=bounds[2]: raise AssertionError('E_CATEGORY_BOUNDS')
            device.click(identifier='market-category-games')
            device.wait(lambda rows:not any(r.get('id')=='discovery-banner' for r in rows) and any('动画示例' in r.get('text','') for r in rows),20)
            capture('02-games'); note('games category')
            device.click(identifier='nav-apps'); device.wait(device.contains('待安装示例'),30)
            device.wait(device.contains('已安装的示例'),20); capture('03-all'); note('all includes installed and collected')
            device.click(identifier='library-filter-installed'); device.wait(lambda rows:any(r.get('text')=='已安装的示例' for r in rows) and not any(r.get('text')=='待安装示例' for r in rows),20)
            capture('04-installed'); note('installed filter')
            device.click('nav-settings')
            device.click('nav-apps')
            device.wait(lambda rows: any(r.get('text') == '已安装的示例' for r in rows) and
                        not any(r.get('text') == '待安装示例' for r in rows), 15)
            note('installed filter and its results survive switching tabs')
            device.click(identifier='library-filter-collected'); device.wait(device.contains('待安装示例'),20)
            device.wait(lambda rows:not any(r.get('text')=='已安装的示例' for r in rows),20); capture('05-collected'); note('collected filter')
            device.click(text='待安装示例'); device.wait(device.contains('‹ 返回'),20); capture('06-detail')
            device.click(text='‹ 返回'); device.wait(device.contains('待安装示例'),20); note('collected detail and return')
            rows=device.layout(); buttons=[r for r in rows if r.get('text')=='安装' and r.get('bounds')]
            assert buttons, 'E_INSTALL_BUTTON'
            heights=[int(re.findall(r'\d+',r['bounds'])[3])-int(re.findall(r'\d+',r['bounds'])[1]) for r in buttons]
            report['buttonPixelHeights']=heights; capture('07-button'); note('compact install button visible; pixel height recorded')
            device.click('library-add-open')
            device.wait(device.contains('添加到我的应用'))
            device.click('library-collect-open')
            device.fill('project-url', 'https://gitcode.com/example/demo')
            device.click('project-options')
            device.fill('project-commit', '123')
            device.click(text='加入收藏')
            device.wait(lambda rows: any(r.get('id') == 'project-error-COMMIT' and '完整提交号' in r.get('text', '') for r in rows))
            assert device.node('project-commit')['text'] == '123'
            capture('08-commit-error'); note('invalid revision stays on form with inline error and original value')
            # This catalog fixture lists an installed app without a backing version ledger.
            device.click('nav-apps')
            device.click('library-filter-installed')
            device.wait(device.contains('已安装的示例'))
            device.click(text='已安装的示例')
            device.click('app-installation-results')
            device.wait(device.contains('应用不存在'))
            assert not device.contains('暂无版本记录')(device.layout())
            device.click('version-records-refresh')
            device.wait(device.contains('应用不存在'))
            capture('09-version-read-error'); note('missing app history shows a retryable error without an empty result')
            report['verified']=True
        except Exception as error:
            report['error']=str(error); raise
        finally:
            cleanup_error=False
            if installed:
                try: device.run('uninstall', FIXTURE_BUNDLE)
                except Exception: cleanup_error=True
            if mapping:
                try: device.run('fport','rm',*mapping)
                except Exception: cleanup_error=True
            try: stop_process(server)
            except Exception: cleanup_error=True
            if cleanup_error: report['verified']=False; report['error']='E_FIXTURE_CLEANUP'
            (OUTPUT/'acceptance.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
            if cleanup_error: raise RuntimeError('E_FIXTURE_CLEANUP')

if __name__=='__main__': main()
