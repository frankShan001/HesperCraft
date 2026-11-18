"""Read 75 isolated fixture chat turns through Courier's paginated history.

Only an emulator is accepted. This creates a temporary fixture bundle and
temporary Relay/Foreman data; it does not use real AI, signing, or installation.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
from datetime import datetime

from PIL import Image
from tls_emulator_smoke import Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture, bootstrap_files, isolated_project, build_fixture
from market_emulator import exclusive

ROOT=Path(__file__).resolve().parents[4]
STAMP=datetime.now().strftime('%Y%m%d-%H%M%S-%f')
OUT=ROOT/'local/generated'/('courier-session-reconnect-'+STAMP)
OUT.mkdir(parents=True,exist_ok=False)
sys.path.insert(0,str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process


def main():
    target=(ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip()
    device=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target=target)
    report={'device':'emulator','provider':'fixture','verified':False,'checks':{},'error':None,
            'scope':'isolated Relay/Foreman; no real AI, signing, or device installation'}
    source=ROOT/'src/public/courier/entry/src/main/ets'
    names=('model/SessionHistory.ts','pages/CreationPage.ets','pages/Index.ets','components/MessageBubble.ets')
    report['sourceSha256']={name:hashlib.sha256((source/name).read_bytes()).hexdigest() for name in names}
    with exclusive(),Relay() as relay,temporary_fixture() as temp:
        if FIXTURE_BUNDLE in device.shell('bm dump -a'): raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
        port=19149
        if ('tcp:'+str(port)+' ') in device.run('fport','ls'): raise RuntimeError('E_FIXTURE_PORT_BUSY')
        state_path=relay.directory/'relay-state.json';state=json.loads(state_path.read_text(encoding='utf8'))
        for identity in state['credentials']+[state['proxy']]: identity['ownerId'],identity['deviceId']='acceptance-owner','acceptance-phone'
        state_path.write_text(json.dumps(state),encoding='utf8')
        profile=json.loads(relay.foreman_profile.read_text(encoding='utf8'))
        profile['ownerId'],profile['deviceId']='acceptance-owner','acceptance-phone'
        relay.foreman_profile.write_text(json.dumps(profile),encoding='utf8')
        with Wire(relay) as wire: credential=wire.pair(relay.invite())
        trust=dict(relay.trust);trust['port']=port
        project=isolated_project(temp,trust,bootstrap_files(temp,credential))
        hap=build_fixture(project)
        baseline=ROOT/'local/state/acceptance-180'
        jobs,apps,work=temp/'jobs',temp/'apps',temp/'workspaces'
        work.mkdir();shutil.copytree(baseline/'jobs',jobs);shutil.copytree(baseline/'apps',apps)
        taskfile=jobs/'tasks.json';data=json.loads(taskfile.read_text(encoding='utf8'))
        for task in data['tasks']:
            if task.get('workspace'):task['workspace']=str(work/(task['taskId']+'-fixture'))
            if task.get('artifact',{}).get('path'):task['artifact']['path']=str(work/'fixture.hap')
        at='2026-11-04T12:00:00.000Z'
        for task_id,kind,text,extra in (
            ('fixture-business-task','create','独立业务任务验收',{'appId':'fixture-app'}),
            ('fixture-chat-task','chat','独立对话回执验收',{'sessionId':'receipt-session',
             'result':{'summary':'已受理独立业务任务。','operations':[{'taskId':'fixture-business-task','appId':'fixture-app','kind':'create'}]}})):
            data['seq']+=1;seq=data['seq']
            data['tasks'].append({'taskId':task_id,'requestId':task_id+'-request','kind':kind,'text':text,
                'ownerId':'acceptance-owner','deviceId':'acceptance-phone','state':'succeeded','stage':'succeeded',
                'createdAt':at,'updatedAt':at,'seq':seq,'events':[{'seq':seq,'state':'succeeded','stage':'succeeded','at':at}],**extra})
        taskfile.write_text(json.dumps(data,ensure_ascii=False),encoding='utf8')
        sessionfile=jobs/'sessions.json'
        sessionfile.write_text(json.dumps({'version':1,'seq':1,'sessions':[{'sessionId':'receipt-session',
            'ownerId':'acceptance-owner','deviceId':'acceptance-phone','title':'回执隔离验收','archived':False,
            'createdAt':at,'updatedAt':at,'seq':1}]},ensure_ascii=False),encoding='utf8')
        env={**os.environ,'FIXTURE_PROFILE':str(relay.foreman_profile),'FIXTURE_TASKS':str(jobs),
             'FIXTURE_APPS':str(apps),'FIXTURE_APP_WORKSPACES':str(work),'FIXTURE_WORKSPACES':str(work),
             'FIXTURE_DEVECO':str(DEVECO),'FIXTURE_TRACE':str(OUT/'fixture-workspace-trace.jsonl'),'COURIER_UPDATE_MANIFEST':str(OUT/'absent-update.json'),
             'COURIER_UPDATE_RECEIPT':str(OUT/'receipt.json')}
        server=subprocess.Popen(['node',str(ROOT/'src/public/devtools/tests/workspace-emulator-server.js')],
            cwd=ROOT,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        installed=False;mapping=False
        def note(name):report['checks'][name]=True;print('PASS',name,flush=True)
        def capture(name):
            remote='/data/local/tmp/courier-reconnect-fixture.jpeg';device.shell('snapshot_display -f '+remote)
            local=temp/'screen.jpeg';device.run('file','recv',remote,str(local))
            Image.open(local).convert('RGB').save(OUT/(name+'.png'));device.shell('rm -f '+remote)
        try:
            time.sleep(2)
            if server.poll() is not None:raise RuntimeError('E_FIXTURE_FOREMAN_START')
            device.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port));mapping=True
            if 'success' not in device.run('install','-r',str(hap)).lower():raise RuntimeError('E_FIXTURE_INSTALL')
            installed=True;device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),35)
            if device.contains('先看看工作台')(device.layout()):device.click(text='先看看工作台')
            device.click('nav-create')
            device.fill('prompt-input','中文',keyboard=True);device.shell('uitest uiInput text @')
            device.wait(device.contains('引用我的应用'),15);capture('mention-after-chinese')
            note('chinese_typing_triggers_mention')
            device.shell('uitest uiInput keyEvent Back');device.click('prompt-input')
            device.shell('uitest uiInput keyEvent 2072 2017');device.shell('uitest uiInput keyEvent 2055')
            device.shell('uitest uiInput keyEvent Back')
            device.click('creation-sessions');device.wait(device.contains('回执隔离验收'),30)
            device.click('chat-session-open-receipt-session')
            device.wait(device.contains('查看应用任务'),25)
            assert device.contains('回执隔离验收')(device.layout()), 'E_RECEIPT_AUTO_NAVIGATED'
            capture('receipt-in-conversation');note('receipt_stays_in_conversation')
            device.click(text='查看应用任务');device.wait(device.contains('任务详情'),20)
            device.wait(device.contains('独立业务任务验收'),20);capture('receipt-task-detail')
            note('explicit_receipt_opens_business_task')
            for iteration in range(4):
                device.click('nav-create');device.click('creation-sessions');device.wait(device.contains('回执隔离验收'),20)
                device.click('chat-session-open-receipt-session');device.wait(device.contains('查看应用任务'),20)
                device.click(text='查看应用任务');device.wait(device.contains('任务详情'),20)
                device.wait(device.contains('独立业务任务验收'),20)
            note('receipt_repeated_open_consistent')
            device.click('nav-create');device.click('creation-sessions');device.wait(device.contains('回执隔离验收'),20)
            device.click('chat-session-open-receipt-session');device.click('creation-sessions')
            device.click('chat-session-menu-receipt-session');device.click(text='删除对话');device.click(text='确认删除')
            deadline=time.monotonic()+20
            while time.monotonic()<deadline:
                if not any(s['sessionId']=='receipt-session' for s in json.loads(sessionfile.read_text(encoding='utf8'))['sessions']):break
                time.sleep(.25)
            assert not any(s['sessionId']=='receipt-session' for s in json.loads(sessionfile.read_text(encoding='utf8'))['sessions'])
            assert any(t['taskId']=='fixture-business-task' for t in json.loads(taskfile.read_text(encoding='utf8'))['tasks'])
            note('delete_keeps_independent_business_task')
            device.click('nav-settings');device.click('settings-connection')
            for _ in range(6):
                if any(r.get('id')=='disconnect-button' for r in device.layout()):break
                device.shell('uitest uiInput swipe 650 2100 650 900 250')
            device.wait(lambda rows:any(r.get('id')=='disconnect-button' for r in rows),20)
            device.click('disconnect-button')
            device.wait(lambda rows:any(r.get('id')=='connect-button' for r in rows),20)
            device.click('connect-button')
            for _ in range(5):device.shell('uitest uiInput swipe 650 700 650 2000 250')
            device.wait(device.contains('设备通道已连接'),30)
            device.click('nav-create');device.click('creation-sessions');time.sleep(3)
            assert not device.contains('回执隔离验收')(device.layout()), 'E_DELETED_SESSION_REVIVED'
            assert not any(s['sessionId']=='receipt-session' for s in json.loads(sessionfile.read_text(encoding='utf8'))['sessions'])
            capture('after-reconnect');note('deleted_session_stays_deleted_after_reconnect')
            report['verified']=len(report['checks'])==6 and all(report['checks'].values())
        except Exception as exc:
            report['error']=type(exc).__name__+': '+str(exc)
            try:report['fixtureState']=device.node('fixture-state').get('text','')
            except Exception:pass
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
