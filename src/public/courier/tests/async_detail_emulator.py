"""Isolated API 26 Courier assistant acceptance; never touches a real device.

Builds a temporary fixture bundle with its own Relay credentials and stub
Foreman.  Screenshots and assertions describe the fixture, not production AI,
Push Kit delivery, signing, or physical-device behavior.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime

from PIL import Image
from tls_emulator_smoke import Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture, bootstrap_files, isolated_project, build_fixture
from market_emulator import exclusive

ROOT = Path(__file__).resolve().parents[4]
STAMP = datetime.now().strftime('%Y%m%d-%H%M%S-%f')
OUT = ROOT/'local/generated'/('courier-async-detail-'+STAMP)
OUT.mkdir(parents=True, exist_ok=False)
sys.path.insert(0, str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process


def main():
    target = (ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip()
    device = Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'), target=target)
    report = {'device':'emulator','provider':'stub','verified':False,'checks':{},'error':None,
              'scope':'isolated fixture; no physical device, real AI, signing, or remote push'}
    files = ('pages/Index.ets','pages/WorkspacePage.ets','model/Workspace.ts',
             'model/WorkspaceProtocol.ts','service/TunnelService.ets')
    source = ROOT/'src/public/courier/entry/src/main/ets'
    report['sourceSha256'] = {name:hashlib.sha256((source/name).read_bytes()).hexdigest() for name in files}
    with exclusive(), Relay() as relay, temporary_fixture() as temp:
        if FIXTURE_BUNDLE in device.shell('bm dump -a'):
            raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
        port = 19149
        if ('tcp:'+str(port)+' ') in device.run('fport','ls'):
            raise RuntimeError('E_FIXTURE_PORT_BUSY')
        state_path = relay.directory/'relay-state.json'
        state = json.loads(state_path.read_text(encoding='utf8'))
        for identity in state['credentials']+[state['proxy']]:
            identity['ownerId'],identity['deviceId'] = 'acceptance-owner','acceptance-phone'
        state_path.write_text(json.dumps(state),encoding='utf8')
        profile = json.loads(relay.foreman_profile.read_text(encoding='utf8'))
        profile['ownerId'],profile['deviceId'] = 'acceptance-owner','acceptance-phone'
        relay.foreman_profile.write_text(json.dumps(profile),encoding='utf8')
        with Wire(relay) as wire:
            credential = wire.pair(relay.invite())
        trust = dict(relay.trust); trust['port'] = port
        project = isolated_project(temp,trust,bootstrap_files(temp,credential))
        index_path=project/'entry/src/main/ets/pages/Index.ets'
        index_source=index_path.read_text(encoding='utf8')
        needle='            if (this.remoteUnregisterPending || this.notificationsEnabled) {'
        fixture_buttons="""            Button('fixture-register').id('fixture-register').onClick(() => { this.requestWorkspace('notifications.register', { pushToken: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF', enabled: true }, 'fixture'); })
            Button('fixture-unregister').id('fixture-unregister').onClick(() => { this.requestWorkspace('notifications.unregister', {}, 'fixture'); })
"""
        assert needle in index_source
        index_path.write_text(index_source.replace(needle,fixture_buttons+needle,1),encoding='utf8')
        hap = build_fixture(project)
        baseline = ROOT/'local/state/acceptance-180'
        jobs,apps,work = temp/'jobs',temp/'apps',temp/'workspaces'
        work.mkdir(); shutil.copytree(baseline/'jobs',jobs); shutil.copytree(baseline/'apps',apps)
        taskfile = jobs/'tasks.json'; data = json.loads(taskfile.read_text(encoding='utf8'))
        for task in data['tasks']:
            if task.get('workspace'): task['workspace'] = str(work/(task['taskId']+'-fixture'))
            if task.get('artifact',{}).get('path'): task['artifact']['path'] = str(work/'fixture.hap')
        taskfile.write_text(json.dumps(data,ensure_ascii=False),encoding='utf8')
        sessionfile = jobs/'sessions.json'
        sessionfile.write_text(json.dumps({'version':1,'seq':1,'sessions':[{'sessionId':'acceptance',
          'ownerId':'acceptance-owner','deviceId':'acceptance-phone','title':'已有独立对话','archived':False,
          'createdAt':'2026-11-03T04:43:40.444Z','updatedAt':'2026-11-03T04:44:52.689Z','seq':1}]},
          ensure_ascii=False),encoding='utf8')
        env = {**os.environ,'FIXTURE_PROFILE':str(relay.foreman_profile),'FIXTURE_TASKS':str(jobs),
               'FIXTURE_APPS':str(apps),'FIXTURE_APP_WORKSPACES':str(work),'FIXTURE_WORKSPACES':str(work),
               'FIXTURE_DEVECO':str(DEVECO),'FIXTURE_ASYNC_DETAILS':'1','FIXTURE_TRACE':str(OUT/'fixture-workspace-trace.jsonl'),'COURIER_UPDATE_MANIFEST':str(OUT/'absent-update.json'),
               'COURIER_UPDATE_RECEIPT':str(OUT/'receipt.json')}
        server = subprocess.Popen(['node',str(ROOT/'src/public/devtools/tests/workspace-emulator-server.js')],
            cwd=ROOT,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        installed = False; mapping = False
        def note(name):
            report['checks'][name] = True
            print('PASS',name,flush=True)
        def sessions():
            return json.loads(sessionfile.read_text(encoding='utf8'))['sessions']
        def tasks():
            return json.loads(taskfile.read_text(encoding='utf8'))['tasks']
        def capture(name):
            remote = '/data/local/tmp/courier-assistant-fixture.jpeg'
            device.shell('snapshot_display -f '+remote)
            target_file = temp/'screen.jpeg'; device.run('file','recv',remote,str(target_file))
            Image.open(target_file).convert('RGB').save(OUT/(name+'.png'))
            device.shell('rm -f '+remote)
        try:
            time.sleep(2)
            if server.poll() is not None:raise RuntimeError('E_FIXTURE_FOREMAN_START')
            device.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port));mapping=True
            if 'success' not in device.run('install','-r',str(hap)).lower():raise RuntimeError('E_FIXTURE_INSTALL')
            installed=True;device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-apps' for r in rows),35)
            if device.contains('先看看工作台')(device.layout()):device.click(text='先看看工作台')
            device.click('nav-apps');device.wait(device.contains('异步应用验收'),25)
            device.click(text='异步应用验收');device.wait(device.contains('草稿 · 尚未安装'),10)
            try:
                device.wait(device.contains('版本 9.9.9'),15);capture('app-updated');note('app_async_status_updates')
            except AssertionError:
                capture('app-stale');report['checks']['app_async_status_updates']=False
            device.click('nav-discover');device.click(text='我的来源');device.wait(device.contains('异步项目验收'),20)
            device.click(text='异步项目验收')
            device.wait(device.contains('尚未完成固定版本初检'),15)
            try:
                device.wait(device.contains('初检完成，可构建或提交安装任务'),20);note('project_async_inspection_updates')
            except AssertionError:
                capture('project-inspection-stale');report['checks']['project_async_inspection_updates']=False
            for _ in range(5):
                if device.contains('构建状态')(device.layout()):break
                device.shell('uitest uiInput swipe 500 1750 500 700 180')
            device.wait(device.contains('构建状态'),15)
            try:
                device.wait(device.contains('固定版本已通过隔离构建'),15);capture('project-updated');note('project_async_status_updates')
            except AssertionError:
                capture('project-stale');report['checks']['project_async_status_updates']=False
            device.click('nav-settings');device.click('settings-notifications')
            for _ in range(5):
                if any(r.get('id')=='check-push-status' for r in device.layout()):break
                device.shell('uitest uiInput swipe 500 1750 500 700 180')
            device.click('check-push-status')
            device.wait(device.contains('云端待处理'),20)
            assert device.contains('状态代码')(device.layout()) or any(r.get('id')=='notification-status-code' for r in device.layout())
            assert any(r.get('id')=='check-push-status' for r in device.layout()), 'E_NOTIFICATION_STATUS_NAVIGATED'
            capture('notification-status');note('cloud_notification_status_read_only')
            for op in ('register','unregister'):
                button='fixture-'+op
                for _ in range(4):
                    if any(r.get('id')==button for r in device.layout()):break
                    device.shell('uitest uiInput swipe 500 1750 500 700 180')
                device.click(button)
                deadline=time.monotonic()+20
                while time.monotonic()<deadline:
                    trace=(OUT/'fixture-workspace-trace.jsonl').read_text(encoding='utf8')
                    if any(json.loads(line).get('op')=='notifications.'+op and json.loads(line).get('ok') for line in trace.splitlines()):break
                    time.sleep(.25)
                else:raise AssertionError('E_FIXTURE_NOTIFICATION_RESPONSE')
                time.sleep(2)
                device.wait(device.contains('节点已连接'),10)
            note('notification_register_unregister_keep_connection')
            device.click('nav-create');device.click('creation-new-session')
            device.wait(lambda rows:any(r.get('id')=='creation-session-title' and r.get('text')=='新对话' for r in rows),20)
            device.click('mention-open');device.wait(device.contains('引用我的应用'),15)
            device.wait(lambda rows:any(r.get('id')=='mention-app-fixture-async-app' for r in rows),15)
            device.click('mention-app-fixture-async-app');device.fill('prompt-input','invalid-reference-fixture',keyboard=True)
            device.click('send-button');device.wait(device.contains('E_APP_NOT_FOUND'),20)
            assert device.contains('invalid-reference-fixture')(device.layout()), 'E_REJECTED_TEXT_LOST'
            assert device.contains('填回需求')(device.layout()), 'E_REJECTED_DRAFT_RECOVERY_MISSING'
            before_count=len([t for t in tasks() if t.get('text')=='invalid-reference-fixture'])
            time.sleep(7)
            assert len([t for t in tasks() if t.get('text')=='invalid-reference-fixture'])==before_count==0
            trace=(OUT/'fixture-workspace-trace.jsonl').read_text(encoding='utf8')
            assert sum(json.loads(line).get('op')=='fixture.chat.invalidReference' for line in trace.splitlines())==1, 'E_REJECTED_CHAT_REPLAY'
            device.fill('prompt-input','after-rejection-fixture',keyboard=True);device.click('send-button')
            deadline=time.monotonic()+25;following=None
            while time.monotonic()<deadline:
                following=next((t for t in tasks() if t.get('text')=='after-rejection-fixture'),None)
                if following and following.get('state')=='succeeded':break
                time.sleep(.25)
            assert following and following.get('state')=='succeeded', 'E_REJECTED_OUTBOX_STILL_BLOCKS'
            device.click('nav-settings');device.click('settings-connection');device.wait(device.contains('设备通道已连接'),20)
            note('rejected_chat_preserves_text_without_disconnect_or_replay')
            report['verified']=len(report['checks'])==6 and all(report['checks'].values())
        except Exception as exc:
            report['error']=type(exc).__name__+': '+str(exc)
            try:capture('failure')
            except Exception:pass
            raise
        finally:
            if installed:
                try:device.run('uninstall',FIXTURE_BUNDLE)
                except Exception:report['verified']=False;report['cleanupError']='fixture uninstall'
            if mapping:
                try:device.run('fport','rm','tcp:'+str(port),'tcp:'+str(relay.reg_port))
                except Exception:report['verified']=False;report['cleanupError']='port mapping'
            stop_process(server)
            (OUT/'acceptance.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')

if __name__=='__main__':main()
