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
OUT = ROOT/'local/generated'/('courier-local-notifications-'+STAMP)
OUT.mkdir(parents=True, exist_ok=False)
sys.path.insert(0, str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process


def main():
    target = (ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip()
    device = Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'), target=target)
    report = {'device':'emulator','provider':'stub','verified':False,'checks':{},'error':None,
              'scope':'isolated local notifications; no physical device, real AI, signing, or remote push'}
    files = ('pages/CreationPage.ets','pages/Index.ets','pages/SettingsPage.ets',
             'service/TaskNotifications.ets','model/NotificationInbox.ts','entryability/EntryAbility.ets')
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
               'FIXTURE_DEVECO':str(DEVECO),'FIXTURE_REPLY_DELAY_MS':'20000','COURIER_UPDATE_MANIFEST':str(OUT/'absent-update.json'),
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
        def wait_task(text):
            deadline = time.monotonic()+60
            while time.monotonic()<deadline:
                task = next((x for x in tasks() if x.get('text')==text), None)
                if task and task.get('state')=='succeeded': return task
                time.sleep(.25)
            raise AssertionError('E_FIXTURE_REPLY_TIMEOUT')
        def shade():
            device.shell('uitest uiInput swipe 120 5 120 1750 350')
            time.sleep(1)
        try:
            mode = sys.argv[1] if len(sys.argv)>1 else 'allow'
            assert mode in ('allow','deny')
            report['mode']=mode
            time.sleep(2)
            if server.poll() is not None: raise RuntimeError('E_FIXTURE_FOREMAN_START')
            device.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port)); mapping=True
            if 'success' not in device.run('install','-r',str(hap)).lower(): raise RuntimeError('E_FIXTURE_INSTALL')
            installed=True;device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),35)
            if device.contains('先看看工作台')(device.layout()):device.click(text='先看看工作台')
            device.click('nav-settings');device.click('settings-notifications')
            device.click(text='开启消息与任务通知')
            time.sleep(2);capture('permission')
            rows=device.layout()
            choices=('允许','Allow') if mode=='allow' else ('不允许','拒绝','Don\'t allow','Deny')
            option=next((r.get('text') for r in rows if r.get('text') in choices),None)
            if option: device.click(text=option)
            if mode=='allow':
                device.wait(device.contains('关闭消息与任务通知'),20)
                note('os_notification_allowed')
            else:
                assert option, 'E_PERMISSION_DIALOG_NOT_SHOWN'
                note('os_notification_denied')
            device.click('nav-create');device.fill('prompt-input','keep-current-draft');device.click('creation-new-session')
            device.wait(lambda rows:any(r.get('id')=='creation-session-title' for r in rows),20)
            sid=next(x['sessionId'] for x in sessions() if x['sessionId']!='acceptance')
            device.fill('prompt-input','notify-other-page',keyboard=True);device.click('send-button')
            device.click('nav-apps');task=wait_task('notify-other-page')
            assert task.get('sessionId')==sid
            if mode=='allow':
                time.sleep(3);shade();capture('system-notification')
                device.wait(device.contains('收到新回复'),15);note('system_notification_visible')
                device.click(text='收到新回复')
                device.wait(lambda rows:any(r.get('id')=='task-record-back' for r in rows),20)
                assert any(r.get('id')=='task-detail-tab' for r in device.layout()), 'E_NOTIFICATION_TASK_DETAIL'
                device.wait(device.contains('这是模拟引擎的测试回复'),20)
                note('system_notification_opens_task_detail')
                device.click('nav-create')
                device.fill('prompt-input','notify-current-session',keyboard=True);device.click('send-button')
                wait_task('notify-current-session');time.sleep(3);shade();capture('current-session-no-banner')
                assert not device.contains('收到新回复')(device.layout()), 'E_CURRENT_SESSION_SYSTEM_NOTIFICATION'
                note('current_session_has_no_system_notification')
                device.shell('uitest uiInput swipe 120 1700 120 100 350')
            device.click('nav-create');device.click('chat-task-process')
            device.wait(lambda rows:any(r.get('id')=='task-record-'+task['taskId'] for r in rows),20)
            device.click('task-record-'+task['taskId'])
            device.wait(lambda rows:any(r.get('id')=='task-detail-tab' for r in rows),20)
            device.wait(device.contains('这是模拟引擎的测试回复'),20);capture('task-record')
            note('task_record_result_available')
            device.click('nav-settings')
            rows=device.layout()
            assert any(r.get('id')=='settings-notifications' for r in rows), 'E_NOTIFICATION_SETTINGS_MISSING'
            assert not any(r.get('id')=='settings-inbox' for r in rows), 'E_OLD_INBOX_PRESENT'
            note('notification_settings_without_inbox')
            report['verified']=all(report['checks'].values()) and len(report['checks'])==(6 if mode=='allow' else 3)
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
