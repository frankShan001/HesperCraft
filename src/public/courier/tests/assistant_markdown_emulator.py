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

from PIL import Image, ImageChops
from tls_emulator_smoke import Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture, bootstrap_files, isolated_project, build_fixture
from market_emulator import exclusive

ROOT = Path(__file__).resolve().parents[4]
STAMP = datetime.now().strftime('%Y%m%d-%H%M%S-%f')
OUT = ROOT/'local/generated'/('courier-markdown-assistant-'+STAMP)
OUT.mkdir(parents=True, exist_ok=False)
sys.path.insert(0, str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process


def main():
    reply = '# 第一节\n文字 **加粗** 与 `内联代码`。\n- 条目一\n1. 条目二\n<script>NO_EXECUTION</script>\n```text\n' + '\n'.join('code-row-'+str(i).zfill(3) for i in range(80)) + '\n```\nEND-REPLY'
    target = (ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip()
    device = Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'), target=target)
    report = {'device':'emulator','provider':'stub','verified':False,'checks':{},'error':None,
              'scope':'isolated markdown fixture; no physical device, real AI, signing, or remote push'}
    files = ('pages/CreationPage.ets','components/MessageBubble.ets','model/AssistantMarkdown.ts')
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
               'FIXTURE_DEVECO':str(DEVECO),'FIXTURE_REPLY_TEXT':reply,'COURIER_UPDATE_MANIFEST':str(OUT/'absent-update.json'),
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
            device.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port));mapping=True
            if 'success' not in device.run('install','-r',str(hap)).lower():raise RuntimeError('E_FIXTURE_INSTALL')
            installed=True;device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),35)
            if device.contains('先看看工作台')(device.layout()):device.click(text='先看看工作台')
            device.click('nav-create');device.click('creation-new-session')
            device.wait(lambda rows:any(r.get('id')=='creation-session-title' and r.get('text')=='新对话' for r in rows),20)
            device.fill('prompt-input','render-markdown-fixture',keyboard=True);device.click('send-button')
            deadline=time.monotonic()+35;task=None
            while time.monotonic()<deadline:
                task=next((t for t in tasks() if t.get('text')=='render-markdown-fixture'),None)
                if task and task.get('state')=='succeeded':break
                time.sleep(.25)
            assert task and task.get('state')=='succeeded', 'E_FIXTURE_REPLY'
            device.wait(device.contains('第一节'),25)
            rows=device.layout()
            if device.contains('读取完整回复')(rows):
                device.click(text='读取完整回复');device.wait(device.contains('END-REPLY'),20)
            note('full_reply_available')
            assert device.contains('<script>NO_EXECUTION</script>')(device.layout()), 'E_HTML_TEXT_MISSING'
            capture('code-before-scroll');note('html_is_visible_text')
            device.shell('uitest uiInput swipe 500 1750 500 1450 250')
            capture('code-after-scroll')
            assert device.contains('<script>NO_EXECUTION</script>')(device.layout()), 'E_PAGE_MOVED_INSTEAD_OF_CODE'
            before=Image.open(OUT/'code-before-scroll.png').crop((100,1400,1100,1750))
            after=Image.open(OUT/'code-after-scroll.png').crop((100,1400,1100,1750))
            assert ImageChops.difference(before,after).getbbox(), 'E_CODE_SCROLL_DID_NOT_MOVE'
            note('long_code_scrolls_inside_block')
            copy_id='copy-answer-'+task['requestId']
            for _ in range(8):
                if any(r.get('id')==copy_id for r in device.layout()): break
                device.shell('uitest uiInput swipe 1250 1750 1250 800 220')
            device.wait(lambda rows:any(r.get('id')==copy_id for r in rows),15)
            device.click(copy_id);device.wait(device.contains('已复制'),15)
            device.click('prompt-input');device.shell('uitest uiInput keyEvent 2072 2038')
            pasted=device.node('prompt-input').get('text','')
            assert pasted==reply, 'E_COPY_RAW_MISMATCH'
            note('copy_preserves_raw_reply')
            for mode in ('light','dark','anime'):
                device.click('nav-settings');device.click('settings-appearance')
                device.wait(lambda rows:any(r.get('id')=='appearance-'+mode for r in rows),10)
                device.click('appearance-'+mode);device.click(text='返回');device.click('nav-create')
                device.wait(device.contains('第一节'),15);capture('markdown-'+mode)
            note('three_themes_render')
            report['verified']=len(report['checks'])==5 and all(report['checks'].values())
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
