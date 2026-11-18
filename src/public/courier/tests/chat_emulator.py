"""API 26 emulator-only chat acceptance with isolated Relay, fixture app and stub Foreman."""
import hashlib, json, os, re, shutil, subprocess, sys, time
from datetime import datetime
from pathlib import Path
from PIL import Image
from tls_emulator_smoke import Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture, bootstrap_files, isolated_project, build_fixture
from market_emulator import exclusive
ROOT=Path(__file__).resolve().parents[4]
RUN_STAMP=datetime.now().strftime('%Y%m%d-%H%M%S-%f')
BASE=ROOT/os.environ.get('COURIER_CHAT_OUTPUT','local/generated/courier-chat-'+RUN_STAMP)
OUT=BASE/('run-'+RUN_STAMP) if BASE.exists() and any(BASE.iterdir()) else BASE
OUT.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process

def main():
 target=(ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip()
 device=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target=target)
 report={'device':'emulator','provider':'stub','verified':False,'checks':{},'error':None,
         'artifactDir':str(OUT)}
 source_files=('components/PrimaryPageHeader.ets','components/MessageBubble.ets',
               'model/SessionDrafts.ts','pages/CreationPage.ets','pages/WorkspacePage.ets',
               'pages/SettingsPage.ets','pages/Index.ets')
 ets_root=ROOT/'src/public/courier/entry/src/main/ets'
 report['sourceSha256']={name:hashlib.sha256((ets_root/name).read_bytes()).hexdigest() for name in source_files}
 with exclusive(), Relay() as relay, temporary_fixture() as temp:
  if FIXTURE_BUNDLE in device.shell('bm dump -a'): raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
  port=19149
  if ('tcp:'+str(port)+' ') in device.run('fport','ls'): raise RuntimeError('E_FIXTURE_PORT_BUSY')
  state_path=relay.directory/'relay-state.json'; state=json.loads(state_path.read_text(encoding='utf8'))
  for identity in state['credentials']+[state['proxy']]: identity['ownerId'],identity['deviceId']='acceptance-owner','acceptance-phone'
  state_path.write_text(json.dumps(state),encoding='utf8')
  profile=json.loads(relay.foreman_profile.read_text(encoding='utf8'));profile['ownerId'],profile['deviceId']='acceptance-owner','acceptance-phone';relay.foreman_profile.write_text(json.dumps(profile),encoding='utf8')
  with Wire(relay) as wire: credential=wire.pair(relay.invite())
  trust=dict(relay.trust);trust['port']=port
  project=isolated_project(temp,trust,bootstrap_files(temp,credential)); hap=build_fixture(project)
  baseline=ROOT/'local/state/acceptance-180';jobs=temp/'jobs';apps=temp/'apps';work=temp/'workspaces';work.mkdir()
  shutil.copytree(baseline/'jobs',jobs);shutil.copytree(baseline/'apps',apps)
  # Fixture has historical metadata; do not point it at any real project/workspace.
  taskfile=jobs/'tasks.json'; data=json.loads(taskfile.read_text(encoding='utf8'))
  for task in data['tasks']:
   if task.get('workspace'): task['workspace']=str(work/(task['taskId']+'-fixture'))
   if task.get('artifact',{}).get('path'): task['artifact']['path']=str(work/'fixture.hap')
  newest=next(task for task in reversed(data['tasks']) if task.get('kind')=='improve')
  if os.environ.get('COURIER_CHAT_UNBOUND_ONLY') == '1':
   data['tasks']=[newest]
   for seq,event in enumerate(newest['events'],1): event['seq']=seq
   newest['seq']=len(newest['events']);data['seq']=newest['seq']
  taskfile.write_text(json.dumps(data,ensure_ascii=False),encoding='utf8')
  seed={'version':1,'seq':1,'sessions':[{'sessionId':'acceptance','ownerId':'acceptance-owner','deviceId':'acceptance-phone',
    'title':'已有应用对话','appId':newest['appId'],'archived':False,'createdAt':'2026-11-03T04:43:40.444Z',
    'updatedAt':'2026-11-03T04:44:52.689Z','seq':1}]}
  if os.environ.get('COURIER_CHAT_UNBOUND_ONLY') == '1': seed['sessions'][0].pop('appId')
  (jobs/'sessions.json').write_text(json.dumps(seed,ensure_ascii=False),encoding='utf8')
  env={**os.environ,'FIXTURE_PROFILE':str(relay.foreman_profile),'FIXTURE_TASKS':str(jobs),'FIXTURE_APPS':str(apps),
       'FIXTURE_APP_WORKSPACES':str(work),'FIXTURE_WORKSPACES':str(work),'FIXTURE_DEVECO':str(DEVECO),
       'COURIER_UPDATE_MANIFEST':str(OUT/'absent-update.json'),'COURIER_UPDATE_RECEIPT':str(OUT/'receipt.json')}
  server=subprocess.Popen(['node',str(ROOT/'src/public/devtools/tests/workspace-emulator-server.js')],cwd=ROOT,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  installed=False; mapping=False
  def capture(name):
   remote='/data/local/tmp/courier-chat-acceptance.jpeg';device.shell('snapshot_display -f '+remote)
   target=temp/'screen.jpeg';device.run('file','recv',remote,str(target));Image.open(target).convert('RGB').save(OUT/(name+'.png'))
   device.shell('rm -f '+remote)
  def texts(): return [row.get('text','') for row in device.layout() if row.get('text')]
  def note(name): report['checks'][name]=True; print('PASS',name,flush=True)
  def bounds(row):
   values=[int(value) for value in re.findall(r'\d+',row.get('bounds',''))]
   if len(values)!=4 or values[2]<=values[0] or values[3]<=values[1]:
    raise AssertionError('E_UI_BOUNDS')
   return values
  def click_row(row):
   left,top,right,bottom=bounds(row)
   device.shell(f'uitest uiInput click {(left+right)//2} {(top+bottom)//2}')
  def sessions(): return json.loads((jobs/'sessions.json').read_text(encoding='utf8'))['sessions']
  try:
   time.sleep(2)
   if server.poll() is not None: raise RuntimeError('E_FIXTURE_FOREMAN_START')
   device.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port));mapping=True
   if 'success' not in device.run('install','-r',str(hap)).lower(): raise RuntimeError('E_FIXTURE_INSTALL')
   installed=True;device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
   device.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),30)
   if '先看看工作台' in texts(): device.click(text='先看看工作台')
   header_boxes=[];title_boxes=[];bar_boxes=[]
   for nav,title in (('nav-create','creation-title'),('nav-apps','workspace-title'),
                     ('nav-settings','settings-title')):
    device.click(nav)
    device.wait(lambda rows:any(r.get('id')==title+'-header' for r in rows),15)
    header_boxes.append(bounds(device.node(title+'-header')))
    title_boxes.append(bounds(device.node(title)))
    bar_boxes.append([bounds(device.node(item)) for item in
      ('nav-discover','nav-apps','nav-create','nav-settings')])
    capture('header-'+nav)
   for coordinate in (0,1):
    assert max(box[coordinate] for box in header_boxes)-min(box[coordinate] for box in header_boxes)<=8, 'E_HEADER_FRAME_MISMATCH'
   for coordinate in (0,1,3):
    assert max(box[coordinate] for box in title_boxes)-min(box[coordinate] for box in title_boxes)<=8, 'E_HEADER_TITLE_MISMATCH'
   assert bar_boxes[0]==bar_boxes[1]==bar_boxes[2], 'E_NATIVE_BAR_MOVED'
   report['headerBoundsVerified']=True;note('primary_header_bounds_and_fixed_bar')
   device.click('nav-apps');device.click(text='新建')
   device.wait(device.contains('创建草稿'),10);capture('header-action-new-app')
   device.click(text='‹ 返回')
   device.wait(lambda rows:any(r.get('id')=='workspace-title' and r.get('text')=='我的应用' for r in rows),10)
   device.click('nav-discover');device.click(text='添加来源')
   device.wait(device.contains('添加开源项目'),10);capture('header-action-add-source')
   device.click(text='‹ 返回')
   device.wait(lambda rows:any(r.get('id')=='workspace-title' and r.get('text')=='发现' for r in rows),10)
   note('workspace_header_actions_open_and_return')
   device.click('nav-create');device.wait(lambda rows:any(r.get('id')=='prompt-input' for r in rows),30)
   capture('01-conversation')
   resting_prompt=bounds(device.node('prompt-input'))
   before_sessions=len(sessions())
   for _ in range(3): device.click('nav-create');device.wait(lambda rows:any(r.get('id')=='prompt-input' for r in rows),10)
   assert len(sessions())==before_sessions, 'E_REPEAT_CREATE_CHANGED_SESSION'
   note('creation_tab_repeated')
   device.click('prompt-input');device.shell("uitest uiInput text 'draft-check-42'")
   focused_rows=device.wait(lambda rows:any(r.get('id')=='prompt-input' and
     bounds(r)[1]<resting_prompt[1]-30 for r in rows),10)
   focused_prompt=bounds(next(r for r in focused_rows if r.get('id')=='prompt-input'))
   capture('02a-draft-focused')
   device.click('creation-title')
   restored_rows=device.wait(lambda rows:any(r.get('id')=='prompt-input' and
     abs(bounds(r)[1]-resting_prompt[1])<=8 and abs(bounds(r)[3]-resting_prompt[3])<=8 for r in rows),10)
   report['keyboardBoundsVerified']=True
   report['promptBounds']={'resting':resting_prompt,'focused':focused_prompt,
                           'restored':bounds(next(r for r in restored_rows if r.get('id')=='prompt-input'))}
   assert any('draft-check-42' in t for t in texts());capture('02-draft-outside');note('outside_tap_preserves_draft')
   device.click('creation-sessions');device.wait(device.contains('历史对话'),10);device.wait(device.contains('已有应用对话'),15);capture('03-history')
   assert any(t in ('今天','昨天','最近 7 天','更早或时间未知') for t in texts());note('history_time_group')
   device.click(text='已有应用对话');device.wait(lambda rows:any(r.get('id')=='prompt-input' for r in rows),10)
   device.wait(lambda rows:any(r.get('id')=='conversation-list' for r in rows),15)
   capture('03b-existing-messages')
   device.wait(lambda rows:any(r.get('id')=='chat-task-process' for r in rows),15)
   device.click('chat-task-process');device.wait(lambda rows:any(r.get('id')=='chat-task-timeline-'+newest['taskId'] for r in rows),10)
   device.click('chat-task-timeline-'+newest['taskId'])
   device.wait(lambda rows:any(row.get('id')=='chat-task-details' for row in rows) and
               any('核验签名' in row.get('text','') for row in rows) and
               any('安装到手机' in row.get('text','') for row in rows),15)
   capture('03a-task-process');device.click('chat-task-back')
   device.wait(lambda rows:any(r.get('id')=='prompt-input' for r in rows),10)
   note('existing_task_process_opened')
   for _ in range(5):
    if device.contains('继续修改这个应用')(device.layout()): break
    device.shell('uitest uiInput swipe 500 1700 500 650 400');time.sleep(.3)
   device.wait(device.contains('继续修改这个应用'),10)
   device.click('prompt-input');device.shell("uitest uiInput text 'draft-check-42'");device.click('creation-title')
   device.click(text='继续修改这个应用');time.sleep(.5)
   assert any('draft-check-42' in t for t in texts());note('continue_modify_preserves_draft')
   if os.environ.get('COURIER_CHAT_UNBOUND_ONLY') == '1':
    end=time.monotonic()+15; bound=None
    while time.monotonic()<end:
     records=json.loads((jobs/'sessions.json').read_text(encoding='utf8'))['sessions']
     bound=next((item for item in records if item['sessionId']!='acceptance' and item.get('appId')==newest['appId']),None)
     if bound: break
     time.sleep(.25)
    assert bound, 'E_UNBOUND_TARGET_NOT_BOUND'
    device.wait(lambda rows:any(r.get('id')=='improve-context' for r in rows),15)
    assert any('draft-check-42' in t for t in texts()), 'E_UNBOUND_DRAFT_LOST'
    assert not device.contains('选择已有应用')(device.layout()), 'E_UNBOUND_RESELECT_APP'
    capture('unbound-continue');note('unbound_task_binds_trusted_app_without_reselection')
    report['scope']='API 26 emulator; isolated fixture, stub task metadata, not actual AI or install'
    report['verified']=True
    return
   device.click('creation-new-session');
   def created():
    records=json.loads((jobs/'sessions.json').read_text(encoding='utf8'))['sessions']
    return next((x for x in records if x['sessionId']!='acceptance' and x['title']=='新对话'),None)
   end=time.monotonic()+15
   while not created() and time.monotonic()<end: time.sleep(.25)
   session=created();assert session and not session.get('appId');note('new_chat_unbound_after_app_session')
   device.wait(lambda rows:any(r.get('id')=='creation-session-title' and r.get('text')=='新对话' for r in rows),10)
   capture('04-new-chat')
   assert not any(r.get('id')=='improve-context' for r in device.layout()), 'E_NEW_CHAT_OLD_APP_CONTEXT'
   assert 'draft-check-42' not in device.node('prompt-input').get('text',''), 'E_NEW_CHAT_DRAFT_LEAK'
   device.click('creation-sessions');device.wait(device.contains('已有应用对话'),10)
   device.click('chat-session-open-acceptance')
   device.wait(lambda rows:any(r.get('id')=='creation-session-title' and r.get('text')=='已有应用对话' for r in rows),10)
   assert 'draft-check-42' in device.node('prompt-input').get('text',''), 'E_OLD_CHAT_DRAFT_LOST'
   device.click('creation-sessions');device.wait(device.contains('新对话'),10)
   device.click('chat-session-open-'+session['sessionId'])
   device.wait(lambda rows:any(r.get('id')=='creation-session-title' and r.get('text')=='新对话' for r in rows),10)
   assert 'draft-check-42' not in device.node('prompt-input').get('text',''), 'E_NEW_CHAT_DRAFT_LEAK'
   note('new_chat_blank_old_draft_restored')
   tasks_before=len(json.loads(taskfile.read_text(encoding='utf8'))['tasks'])
   device.click('chat-mode-discuss');device.wait(lambda rows:any(r.get('id')=='send-button' and r.get('text')=='发送' for r in rows),10)
   capture('04a-mode-discuss')
   device.click('chat-mode-discuss')
   device.click('chat-mode-build');device.wait(lambda rows:any(r.get('id')=='send-button' and r.get('text')=='开始制作' for r in rows),10)
   capture('04b-mode-build')
   assert len(json.loads(taskfile.read_text(encoding='utf8'))['tasks'])==tasks_before, 'E_MODE_SWITCH_SUBMITTED_TASK'
   note('chat_mode_switch_without_submission')
   device.click('creation-sessions');device.wait(device.contains('历史对话'),10);device.wait(device.contains('新对话'),15)
   device.click('chat-session-search')
   device.shell("uitest uiInput text 'no-match-42'");device.shell('uitest uiInput keyEvent Back');time.sleep(.3)
   assert '已有应用对话' not in texts() and not any(t in ('今天','昨天','最近 7 天','更早或时间未知') for t in texts());capture('05-search');note('history_search_loaded_titles')
   device.click('chat-session-search')
   device.shell('uitest uiInput keyEvent 2072 2017');device.shell('uitest uiInput keyEvent 2055');device.shell('uitest uiInput keyEvent Back')
   device.wait(device.contains('新对话'),10)
   device.click('chat-session-menu-'+session['sessionId'])
   device.click(text='重命名');device.fill('chat-session-rename-input','history-check')
   capture('07-rename-before-save');device.click('chat-session-rename-save')
   device.wait(device.contains('history-check'),10)
   assert next(x for x in sessions() if x['sessionId']==session['sessionId'])['title']=='history-check', 'E_RENAME_NOT_PERSISTED'
   note('history_rename')
   device.click('chat-session-menu-'+session['sessionId'])
   device.click(text='归档对话')
   device.wait(lambda rows:next(x for x in sessions() if x['sessionId']==session['sessionId'])['archived'],10)
   device.click(text='查看归档');device.wait(device.contains('history-check'),10);capture('06-archived')
   device.click('chat-session-menu-'+session['sessionId']);device.click(text='恢复对话')
   device.wait(lambda rows:not next(x for x in sessions() if x['sessionId']==session['sessionId'])['archived'],10)
   device.click(text='返回最近对话');device.wait(device.contains('history-check'),10);note('history_archive_restore')
   report['verified']=all(report['checks'].get(name,False) for name in
     ('primary_header_bounds_and_fixed_bar','workspace_header_actions_open_and_return',
      'creation_tab_repeated','outside_tap_preserves_draft','history_time_group',
      'existing_task_process_opened','continue_modify_preserves_draft',
      'new_chat_unbound_after_app_session','new_chat_blank_old_draft_restored','chat_mode_switch_without_submission',
      'history_search_loaded_titles','history_rename','history_archive_restore'))
   report['scope']='API 26 emulator; isolated Relay and stub Foreman; no real AI or physical device'
   report['visualReviewPending']=['header-nav-create','header-nav-apps','header-nav-settings',
                                  '02a-draft-focused','04a-mode-discuss','04b-mode-build']
  except Exception as e:
   report['error']=str(e);capture('failure');print('ERROR',type(e).__name__,str(e),flush=True);raise
  finally:
   if installed:
    try: device.run('uninstall',FIXTURE_BUNDLE)
    except Exception: report['verified']=False;report['cleanupError']='fixture uninstall'
   if mapping:
    try: device.run('fport','rm','tcp:'+str(port),'tcp:'+str(relay.reg_port))
    except Exception: report['verified']=False;report['cleanupError']='port mapping'
   stop_process(server)
   (OUT/'acceptance.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
if __name__=='__main__': main()
