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
OUT = ROOT/'local/generated'/('courier-independent-assistant-'+STAMP)
OUT.mkdir(parents=True, exist_ok=False)
sys.path.insert(0, str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process


def main():
    target = (ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip()
    device = Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'), target=target)
    report = {'device':'emulator','provider':'stub','verified':False,'checks':{},'error':None,
              'scope':'isolated fixture; no physical device, real AI, signing, or remote push'}
    files = ('pages/CreationPage.ets','pages/Index.ets','pages/WorkspacePage.ets',
             'model/AppMentions.ts','model/SessionCreationGuard.ts')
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
               'FIXTURE_DEVECO':str(DEVECO),'COURIER_UPDATE_MANIFEST':str(OUT/'absent-update.json'),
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
            if server.poll() is not None: raise RuntimeError('E_FIXTURE_FOREMAN_START')
            device.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port)); mapping = True
            if 'success' not in device.run('install','-r',str(hap)).lower(): raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True; device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),30)
            if device.contains('先看看工作台')(device.layout()): device.click(text='先看看工作台')
            for nav,label in (('nav-discover','应用发现'),('nav-apps','我的应用'),
                              ('nav-create','工厂助手'),('nav-settings','配置管理')):
                device.click(nav)
                device.wait(lambda rows:any(r.get('text')==label for r in rows),15)
            note('four_primary_labels')
            device.click('nav-create')
            device.wait(lambda rows:any(r.get('id')=='prompt-input' for r in rows),30)
            rows = device.layout()
            assert not any(r.get('id') in ('chat-mode-discuss','chat-mode-build','improve-context') for r in rows)
            capture('assistant'); note('single_assistant_without_binding_or_mode')
            device.fill('prompt-input','keep-current-draft')
            prior_session_ids = {x['sessionId'] for x in sessions()}
            device.click('creation-new-session')
            deadline = time.monotonic()+15
            while time.monotonic()<deadline and not any(x['sessionId'] not in prior_session_ids for x in sessions()):
                time.sleep(.2)
            created = next(x for x in sessions() if x['sessionId'] not in prior_session_ids)
            sid = created['sessionId']
            assert not created.get('appId'); note('new_session_has_no_app_binding')
            device.wait(lambda rows:any(r.get('id')=='creation-session-title' for r in rows),15)
            device.fill('prompt-input','draft-check-42',keyboard=True)
            device.click('creation-title')
            assert 'draft-check-42' in device.node('prompt-input').get('text',''), 'E_DRAFT_LOST_ON_OUTSIDE_TAP'
            note('outside_tap_preserves_draft')
            device.fill('prompt-input','user@example.com')
            assert not device.contains('引用我的应用')(device.layout()), 'E_EMAIL_TRIGGERED_PICKER'
            device.fill('prompt-input','@',keyboard=True)
            device.wait(device.contains('引用我的应用'),15)
            app_rows = [r for r in device.wait(lambda rows:any(r.get('id','').startswith('mention-app-') for r in rows),20)
                        if r.get('id','').startswith('mention-app-')]
            assert app_rows, 'E_FIXTURE_APPS_MISSING'
            app_id = app_rows[0]['id'][len('mention-app-'):]
            device.click(app_rows[0]['id']); device.wait(lambda rows:any(r.get('id')=='mention-chip' for r in rows),10)
            assert '@' not in device.node('prompt-input').get('text',''), 'E_TRIGGER_NOT_REMOVED'
            note('typed_at_picker_and_email_is_not_mention')
            device.fill('prompt-input','describe-this-app-42')
            capture('mention'); device.click('send-button')
            deadline = time.monotonic()+25; sent = None
            while time.monotonic()<deadline:
                sent = next((x for x in tasks() if x.get('sessionId')==sid and x.get('text')=='describe-this-app-42'),None)
                if sent: break
                time.sleep(.2)
            assert sent and sent.get('kind')=='chat' and sent.get('appId')==app_id
            assert not next(x for x in sessions() if x['sessionId']==sid).get('appId')
            device.wait(lambda rows:not any(r.get('id')=='mention-chip' for r in rows),10)
            note('mention_is_single_message_only')
            deadline = time.monotonic()+25
            while time.monotonic()<deadline:
                sent = next((x for x in tasks() if x.get('sessionId')==sid and x.get('text')=='describe-this-app-42'),None)
                if sent and sent.get('state')=='succeeded': break
                time.sleep(.2)
            assert sent and sent.get('state')=='succeeded', 'E_FIXTURE_CHAT_NOT_DONE'
            device.wait(device.contains('这是模拟引擎的测试回复'),20);capture('assistant-reply')
            device.click('nav-settings')
            assert any(r.get('id')=='settings-notifications' for r in device.layout()), 'E_NOTIFICATION_SETTINGS_MISSING'
            assert not any(r.get('id')=='settings-inbox' for r in device.layout()), 'E_OLD_INBOX_PRESENT'
            device.click('nav-create');device.click('chat-task-process')
            device.wait(lambda rows:any(r.get('id')=='task-record-'+sent['taskId'] for r in rows),15)
            device.click('task-record-'+sent['taskId'])
            device.wait(lambda rows:any(r.get('id')=='task-detail-tab' for r in rows),15)
            device.wait(device.contains('这是模拟引擎的测试回复'),20);capture('task-record')
            note('task_record_result_and_notification_settings')
            device.click('nav-create');device.click('creation-sessions')
            device.wait(lambda rows:any(r.get('id')=='chat-session-menu-'+sid for r in rows),15);capture('session-list')
            device.click('chat-session-menu-'+sid); device.wait(device.contains('置顶对话'),10)
            device.click(text='置顶对话')
            device.wait(lambda rows:next(x for x in sessions() if x['sessionId']==sid).get('pinned') is True,10)
            device.click('chat-session-menu-'+sid);device.click(text='重命名')
            device.fill('chat-session-rename-input','assistant-check-42');device.click('chat-session-rename-save')
            device.wait(device.contains('assistant-check-42'),10)
            assert next(x for x in sessions() if x['sessionId']==sid)['title']=='assistant-check-42'
            note('pin_and_rename')
            device.fill('chat-session-search','z'*100)
            device.wait(device.contains('没有匹配的对话'),15)
            assert len(device.node('chat-session-search').get('text',''))==100, 'E_LONG_SEARCH_TRUNCATED'
            note('long_search_preserved')
            device.fill('chat-session-search','describe-this-app-42')
            device.wait(device.contains('assistant-check-42'),15)
            note('search_matches_message_not_just_title')
            device.click('chat-session-search');device.shell('uitest uiInput keyEvent 2072 2017')
            device.shell('uitest uiInput keyEvent 2055');device.shell('uitest uiInput keyEvent Back')
            device.wait(device.contains('assistant-check-42'),15)
            device.click('chat-session-menu-'+sid);device.click(text='归档对话')
            device.wait(lambda rows:next(x for x in sessions() if x['sessionId']==sid)['archived'],10)
            device.click(text='查看归档');device.wait(device.contains('assistant-check-42'),10)
            device.click('chat-session-menu-'+sid);device.click(text='恢复对话')
            device.wait(lambda rows:not next(x for x in sessions() if x['sessionId']==sid)['archived'],10)
            device.click(text='返回最近对话');device.wait(device.contains('assistant-check-42'),10)
            note('archive_and_restore')
            for mode in ('anime','light','dark'):
                device.click('nav-settings');device.click('settings-appearance')
                device.wait(lambda rows:any(r.get('id')=='appearance-'+mode for r in rows),10)
                device.click('appearance-'+mode);device.click(text='返回')
                device.click('nav-create');device.wait(lambda rows:any(r.get('id')=='creation-sessions' for r in rows),10)
                device.click('creation-sessions');device.wait(device.contains('assistant-check-42'),15)
                capture('session-search-'+mode)
                row = device.node('chat-session-open-'+sid)
                left,top,right,bottom = map(int,re.findall(r'\d+',row['bounds']))
                device.shell(f'uitest uiInput longClick {(left+right)//2} {(top+bottom)//2}')
                device.wait(device.contains('删除对话'),10);capture('session-menu-'+mode)
                device.click(text='删除对话');device.wait(device.contains('确认删除'),10);capture('session-delete-'+mode)
                device.click(text='取消');device.shell('uitest uiInput keyEvent Back')
                device.wait(lambda rows:any(r.get('id')=='chat-session-search' for r in rows),10)
            note('three_theme_search_longpress_delete_confirmation')
            task_count = len(tasks()); app_count = len(json.loads((apps/'apps.json').read_text(encoding='utf8'))['apps'])
            device.click('chat-session-menu-'+sid);device.click(text='删除对话')
            device.wait(device.contains('确认删除'),10);device.click(text='确认删除')
            device.wait(lambda rows:not any(x['sessionId']==sid for x in sessions()),15)
            assert len(tasks())==task_count and len(json.loads((apps/'apps.json').read_text(encoding='utf8'))['apps'])==app_count
            note('delete_preserves_tasks_and_apps')
            time.sleep(1)
            before_sessions = {x['sessionId'] for x in sessions()}
            device.click('nav-apps');device.click(text='新建');device.wait(device.contains('创建草稿'),10)
            device.fill('app-name-input','fixture-app-42');device.click('app-create-draft')
            device.wait(device.contains('开始制作'),20)
            app_data = json.loads((apps/'apps.json').read_text(encoding='utf8'))['apps']
            created_app = next(x for x in app_data if x['name']=='fixture-app-42')
            device.click(text='开始制作');device.wait(lambda rows:any(r.get('id')=='app-develop-input' for r in rows),10)
            device.fill('app-develop-input','fixture-feature-42');capture('app-develop-form')
            device.click('app-develop-submit')
            deadline=time.monotonic()+20; app_task=None
            while time.monotonic()<deadline:
                app_task=next((x for x in tasks() if x.get('appId')==created_app['appId'] and x.get('text')=='fixture-feature-42'),None)
                if app_task: break
                time.sleep(.2)
            assert app_task and app_task.get('kind')=='create' and not app_task.get('sessionId')
            assert {x['sessionId'] for x in sessions()}==before_sessions, 'E_APP_ACTION_CREATED_SESSION'
            assert any(r.get('id')=='app-develop-input' for r in device.layout()), 'E_APP_ACTION_SWITCHED_PAGE'
            note('app_development_stays_on_app_without_chat_binding')
            report['verified'] = all(report['checks'].values()) and len(report['checks'])==14
        except Exception as exc:
            report['error'] = type(exc).__name__
            try: capture('failure')
            except Exception: pass
            raise
        finally:
            if installed:
                try: device.run('uninstall',FIXTURE_BUNDLE)
                except Exception: report['verified']=False;report['cleanupError']='fixture uninstall'
            if mapping:
                try: device.run('fport','rm','tcp:'+str(port),'tcp:'+str(relay.reg_port))
                except Exception: report['verified']=False;report['cleanupError']='port mapping'
            stop_process(server)
            (OUT/'acceptance.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')


if __name__ == '__main__':
    main()
