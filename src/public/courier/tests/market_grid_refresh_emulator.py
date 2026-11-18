"""Emulator-only grid, automatic pagination and pull-to-refresh acceptance.

Uses an isolated fixture project, local stub server and stub app inventory. It
installs only the temporary fixture bundle on 127.0.0.1:15551 and removes it.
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
OUTPUT = ROOT / os.environ.get('COURIER_MARKET_OUTPUT', 'local/generated/market-grid-refresh-20261109')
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
    (OUTPUT / 'requests.jsonl').unlink(missing_ok=True)
    checks = {}
    report = {'verified': False, 'device': 'emulator', 'provider': 'stub',
              'inventory': 'stub', 'fixturePort': FIXTURE_PORT, 'target': '127.0.0.1:15551', 'server': 'src/public/devtools/tests/workspace-emulator-server.js', 'fixtureInstallation': 'temporary fixture bundle; uninstalled during cleanup', 'checks': checks}
    with exclusive(), Relay() as relay, temporary_fixture() as directory:
        device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'),
                          target='127.0.0.1:15551')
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
        env = {**os.environ, 'FIXTURE_LIBRARY': '1', 'FIXTURE_AUTOPAGING': '1', 'FIXTURE_TRACE': str(OUTPUT / 'requests.jsonl'), 'FIXTURE_PROFILE': str(relay.foreman_profile), 'FIXTURE_TASKS': str(jobs),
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
            # The normal request may still be loading; its Refresh header must not be exposed.
            initial=device.layout()
            assert not any(r.get('text') in ('下拉刷新','正在刷新…') and r.get('bounds') and int(re.findall(r'\d+',r['bounds'])[3]) > int(re.findall(r'\d+',r['bounds'])[1]) for r in initial), 'E_NORMAL_REFRESH_HEADER'
            device.wait(device.contains('动画示例'),30)
            rows=device.layout()
            def bounds_for(name):
                row=next(r for r in rows if r.get('text')==name and r.get('bounds'))
                return list(map(int,re.findall(r'\d+',row['bounds'])))
            bounds=[bounds_for(n) for n in ('动画示例','构建中的示例','待安装示例')]
            assert len({b[1] for b in bounds})==1 and len({b[0] for b in bounds})==3, ('E_GRID_GEOMETRY',bounds)
            report['firstRowBounds']=bounds; capture('01-grid'); note('same category has three columns')
            with Image.open(OUTPUT/'01-grid.png') as shot: width,height=shot.size
            for _ in range(25):
                device.shell(f'uitest uiInput swipe {width//2} {height*4//5} {width//2} {height//4} 250')
                time.sleep(.35)
                if any(r.get('text')=='分页样例45' for r in device.layout()): break
            device.wait(device.contains('分页样例45'),15)
            for _ in range(3):
                device.shell(f'uitest uiInput swipe {width//2} {height*4//5} {width//2} {height//4} 250'); time.sleep(.5)
            rows=device.layout()
            assert not any('加载更多' in r.get('text','') for r in rows), 'E_MORE_BUTTON'
            trace=[json.loads(line) for line in (OUTPUT/'requests.jsonl').read_text(encoding='utf8').splitlines()]
            cursors=[x['cursor'] for x in trace if x['op']=='catalog.list' and x['cursor']]
            assert cursors==['20','40'], ('E_PAGING_CURSORS',cursors)
            report['pageCursors']=cursors; capture('02-last-page'); note('scroll loads each page once')
            # Return to the top, then drag down to trigger the native Refresh builder.
            for _ in range(25):
                device.shell(f'uitest uiInput swipe {width//2} {height//4} {width//2} {height*4//5} 180')
                if any(r.get('id')=='discovery-banner' for r in device.layout()): break
            device.shell(f'uitest uiInput swipe {width//2} {height//3} {width//2} {height*4//5} 600')
            device.wait(device.contains('正在刷新…'),5); capture('03-refresh')
            source=(ROOT/'src/public/courier/entry/src/main/ets/pages/WorkspacePage.ets').read_text(encoding='utf8')
            assert "'下拉刷新').fontSize(11)" in source, 'E_REFRESH_FONT'
            note('normal loading has no refresh header and pull shows small hint')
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
