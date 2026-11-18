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
OUT=ROOT/'local/generated'/('courier-session-history-'+STAMP)
OUT.mkdir(parents=True,exist_ok=False)
sys.path.insert(0,str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process


def main():
    target=(ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip()
    device=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target=target)
    report={'device':'emulator','provider':'fixture','verified':False,'checks':{},'error':None,
            'scope':'75 synthetic turns; isolated Relay/Foreman; no real AI, signing, or device installation'}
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
        project=isolated_project(temp,trust,bootstrap_files(temp,credential));hap=build_fixture(project)
        baseline=ROOT/'local/state/acceptance-180'
        jobs,apps,work=temp/'jobs',temp/'apps',temp/'workspaces'
        work.mkdir();shutil.copytree(baseline/'jobs',jobs);shutil.copytree(baseline/'apps',apps)
        taskfile=jobs/'tasks.json';data=json.loads(taskfile.read_text(encoding='utf8'))
        for task in data['tasks']:
            if task.get('workspace'):task['workspace']=str(work/(task['taskId']+'-fixture'))
            if task.get('artifact',{}).get('path'):task['artifact']['path']=str(work/'fixture.hap')
        at='2026-11-04T12:00:00.000Z'
        for number in range(1,76):
            data['seq']+=1;seq=data['seq']
            user='history-turn-'+str(number).zfill(3)
            reply='history-reply-'+str(number).zfill(3)
            if number==1:
                user+=' '+('x'*650)+' END-REQUEST'
                reply+=' '+('y'*650)+' END-REPLY'
            data['tasks'].append({'taskId':'history-task-'+str(number),'requestId':'history-request-'+str(number),
                'ownerId':'acceptance-owner','deviceId':'acceptance-phone','sessionId':'history-session',
                'text':user,'kind':'chat','state':'succeeded','stage':'succeeded','createdAt':at,'updatedAt':at,
                'seq':seq,'events':[{'seq':seq,'state':'succeeded','stage':'succeeded','at':at}],
                'result':{'summary':reply}})
        taskfile.write_text(json.dumps(data,ensure_ascii=False),encoding='utf8')
        (jobs/'sessions.json').write_text(json.dumps({'version':1,'seq':1,'sessions':[{'sessionId':'history-session',
            'ownerId':'acceptance-owner','deviceId':'acceptance-phone','title':'旧对话分页验收','archived':False,
            'createdAt':at,'updatedAt':at,'seq':1}]},ensure_ascii=False),encoding='utf8')
        env={**os.environ,'FIXTURE_PROFILE':str(relay.foreman_profile),'FIXTURE_TASKS':str(jobs),
             'FIXTURE_APPS':str(apps),'FIXTURE_APP_WORKSPACES':str(work),'FIXTURE_WORKSPACES':str(work),
             'FIXTURE_DEVECO':str(DEVECO),'FIXTURE_REPLY_DELAY_MS':'25000','COURIER_UPDATE_MANIFEST':str(OUT/'absent-update.json'),
             'COURIER_UPDATE_RECEIPT':str(OUT/'receipt.json')}
        server=subprocess.Popen(['node',str(ROOT/'src/public/devtools/tests/workspace-emulator-server.js')],
            cwd=ROOT,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        installed=False;mapping=False
        def note(name): report['checks'][name]=True;print('PASS',name,flush=True)
        def capture(name):
            remote='/data/local/tmp/courier-history-fixture.jpeg';device.shell('snapshot_display -f '+remote)
            local=temp/'screen.jpeg';device.run('file','recv',remote,str(local))
            Image.open(local).convert('RGB').save(OUT/(name+'.png'));device.shell('rm -f '+remote)
        def scroll_top():
            for _ in range(20):
                rows=device.layout()
                if device.contains('history-turn-001')(rows) or any(r.get('id')=='chat-history-more' for r in rows):
                    return rows
                device.shell('uitest uiInput swipe 500 600 500 1800 180')
            return device.layout()
        try:
            time.sleep(2)
            if server.poll() is not None:raise RuntimeError('E_FIXTURE_FOREMAN_START')
            device.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port));mapping=True
            if 'success' not in device.run('install','-r',str(hap)).lower():raise RuntimeError('E_FIXTURE_INSTALL')
            installed=True;device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),35)
            if device.contains('先看看工作台')(device.layout()):device.click(text='先看看工作台')
            device.click('nav-create');device.wait(lambda rows:any(r.get('id')=='creation-sessions' for r in rows),30)
            device.click('creation-sessions');device.wait(device.contains('旧对话分页验收'),40)
            device.click('chat-session-open-history-session')
            device.wait(device.contains('history-turn-075'),40)
            capture('history-latest');note('old_session_opens_at_latest')
            pages=0
            anchor_preserved=False
            while pages<8:
                rows=scroll_top()
                if device.contains('history-turn-001')(rows):break
                if not any(r.get('id')=='chat-history-more' for r in rows):break
                prior=next((r.get('text','') for r in rows if r.get('text','').startswith('history-turn-')), '')
                device.click('chat-history-more');pages+=1;time.sleep(2)
                if prior and device.contains(prior)(device.layout()):anchor_preserved=True
            scroll_top();device.wait(device.contains('history-turn-001'),20)
            assert pages>=3,'E_HISTORY_PAGES_MISSING'
            assert anchor_preserved,'E_HISTORY_ANCHOR_MOVED'
            capture('history-oldest');note('more_than_sixty_turns_reachable')
            note('older_page_preserves_visible_anchor')
            device.click(text='读取完整需求');device.wait(device.contains('END-REQUEST'),20)
            note('full_user_request_loaded')
            for _ in range(12):
                if device.contains('读取完整回复')(device.layout()):break
                device.shell('uitest uiInput swipe 500 1700 500 700 180')
            device.wait(device.contains('读取完整回复'),15);device.click(text='读取完整回复')
            device.wait(device.contains('END-REPLY'),20);capture('history-full');note('full_assistant_reply_loaded')
            device.click('creation-sessions');device.wait(device.contains('旧对话分页验收'),15)
            device.click('chat-session-open-history-session')
            device.wait(device.contains('history-turn-075'),20)
            assert any(r.get('id')=='chat-history-more' for r in scroll_top()), 'E_HISTORY_REOPEN_PAGINATION'
            note('old_session_reopens_with_pagination')
            device.fill('prompt-input','delayed-scroll-check',keyboard=True)
            device.click('send-button')
            device.click('creation-title')
            for _ in range(4): device.shell('uitest uiInput swipe 500 600 500 1700 180')
            before=device.layout()
            anchor=next((r.get('text','') for r in before if r.get('text','').startswith('history-turn-')), '')
            assert anchor, 'E_BROWSING_ANCHOR_MISSING'
            device.wait(lambda rows:any(r.get('id')=='chat-go-latest' for r in rows),45)
            assert device.contains(anchor)(device.layout()), 'E_NEW_MESSAGE_MOVED_VIEWPORT'
            capture('history-new-message');note('new_reply_keeps_browsing_position')
            device.click('chat-go-latest')
            device.wait(device.contains('这是模拟引擎的测试回复。'),20)
            note('go_latest_shows_new_reply')
            report['verified']=len(report['checks'])==8 and all(report['checks'].values())
        except Exception as exc:
            report['error']=type(exc).__name__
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
