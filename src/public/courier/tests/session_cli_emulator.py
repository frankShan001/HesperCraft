"""Focused emulator-only CLI binding interaction check; no real AI or production state."""
import hashlib,json,os,subprocess,sys,time
from pathlib import Path
from tls_emulator_smoke import Emulator,DEVECO,FIXTURE_BUNDLE,temporary_fixture,bootstrap_files,isolated_project,build_fixture
from market_emulator import exclusive
ROOT=Path(__file__).resolve().parents[4]
sys.path.insert(0,str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay,Wire,stop_process

def main():
 out=ROOT/'local/generated/session-cli-emulator-20261114';out.mkdir(parents=True,exist_ok=True)
 d=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target=(ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip())
 with exclusive(),Relay() as relay,temporary_fixture() as temp:
  if FIXTURE_BUNDLE in d.shell('bm dump -a'):raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
  port=19149
  if ('tcp:'+str(port)+' ') in d.run('fport','ls'):raise RuntimeError('E_FIXTURE_PORT_BUSY')
  scope={'ownerId':'acceptance-owner','deviceId':'acceptance-phone'}
  statefile=relay.directory/'relay-state.json';state=json.loads(statefile.read_text(encoding='utf-8'))
  for item in state['credentials']+[state['proxy']]:item.update(scope)
  statefile.write_text(json.dumps(state),encoding='utf-8')
  profile=json.loads(relay.foreman_profile.read_text(encoding='utf-8'));profile.update(scope);relay.foreman_profile.write_text(json.dumps(profile),encoding='utf-8')
  with Wire(relay) as wire:credential=wire.pair(relay.invite())
  project=isolated_project(temp,{**relay.trust,'port':port},bootstrap_files(temp,credential));hap=build_fixture(project)
  jobs,apps,work=temp/'jobs',temp/'apps',temp/'work';jobs.mkdir();apps.mkdir();work.mkdir()
  selection={'toolId':'codearts','model':'codearts-model','profileId':'codearts-fixture','snapshotSha256':'a'*64}
  sessionfile=jobs/'sessions.json';sessionfile.write_text(json.dumps({'version':1,'seq':1,'sessions':[{**scope,'sessionId':'bound-cli','title':'码道原对话','seq':1,'archived':False,'boundToolId':'codearts','hasMessages':True,'selection':selection,'createdAt':'2026-11-14T01:00:00Z','updatedAt':'2026-11-14T01:00:00Z'}]},ensure_ascii=False),encoding='utf-8')
  key=hashlib.sha256(json.dumps([scope['ownerId'],scope['deviceId'],'bound-cli'],separators=(',',':')).encode()).hexdigest();logs=jobs/'conversations';logs.mkdir()
  log=logs/(key+'.jsonl');original=''.join(json.dumps(e,ensure_ascii=False)+'\n' for e in [{'seq':1,'type':'user','requestId':'u','text':'原会话历史','at':'2026-11-14T01:00:00Z'},{'seq':2,'type':'complete','requestId':'u','at':'2026-11-14T01:00:01Z'}]);log.write_text(original,encoding='utf-8')
  env={**os.environ,'FIXTURE_SESSION_CLI':'1','FIXTURE_TRACE':str(out/'requests.jsonl'),'FIXTURE_PROFILE':str(relay.foreman_profile),'FIXTURE_TASKS':str(jobs),'FIXTURE_APPS':str(apps),'FIXTURE_WORKSPACES':str(work),'FIXTURE_DEVECO':str(DEVECO),
    'COURIER_UPDATE_MANIFEST':str(out/'absent-update.json'),'COURIER_UPDATE_RECEIPT':str(out/'receipt.json')}
  serverlog=(out/'fixture-server.log').open('w',encoding='utf-8')
  server=subprocess.Popen(['node',str(ROOT/'src/public/devtools/tests/workspace-emulator-server.js')],cwd=ROOT,env=env,stdout=serverlog,stderr=serverlog)
  installed=mapping=False
  def sessions():return json.loads(sessionfile.read_text(encoding='utf-8'))['sessions']
  def capture(name):
   path='/data/local/tmp/session-cli.jpeg';d.shell('snapshot_display -f '+path);d.run('file','recv',path,str(out/(name+'.jpeg')))
  try:
   time.sleep(1);assert server.poll() is None
   d.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port));mapping=True
   assert 'success' in d.run('install','-r',str(hap)).lower();installed=True
   d.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility');d.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),30)
   if d.contains('先看看工作台')(d.layout()):d.click(text='先看看工作台')
   d.click('nav-create');d.wait(lambda rows:any(r.get('id')=='chat-session-open-bound-cli' for r in rows),25);capture('history-cli')
   d.click('chat-session-open-bound-cli');d.wait(lambda rows:any(r.get('id')=='prompt-input' for r in rows));d.fill('prompt-input','keep-original-draft')
   d.click('chat-more');d.click('chat-menu-model');d.wait(d.contains('此会话绑定'))
   assert not d.contains('codebuddy-model')(d.layout());d.click('assistant-other-cli');d.click(text='codebuddy-model · 新对话');d.wait(d.contains('不带入原聊天记录'))
   capture('switch-confirmation');before={s['sessionId'] for s in sessions()};d.click(text='取消');assert before=={s['sessionId'] for s in sessions()}
   d.click(text='codebuddy-model · 新对话');d.wait(d.contains('不带入原聊天记录'));d.click(text='新建对话')
   deadline=time.monotonic()+15
   while time.monotonic()<deadline and not any(s['sessionId']!='bound-cli' and s.get('selection',{}).get('toolId')=='codebuddy' for s in sessions()):time.sleep(.2)
   new=next(s for s in sessions() if s['sessionId']!='bound-cli' and s.get('selection',{}).get('toolId')=='codebuddy');assert not new.get('boundToolId');assert len(sessions())<=len(before)+1
   d.wait(lambda rows:any(r.get('id')=='prompt-input' and not r.get('text') for r in rows));capture('new-cli-empty')
   d.click('creation-sessions');d.wait(lambda rows:any(r.get('id')=='chat-session-open-bound-cli' for r in rows));d.click('chat-session-open-bound-cli')
   d.wait(lambda rows:any(r.get('id')=='prompt-input' and r.get('text')=='keep-original-draft' for r in rows));capture('original-draft-restored')
   assert log.read_text(encoding='utf-8')==original
   old=next(s for s in sessions() if s['sessionId']=='bound-cli');assert old['selection']==selection
   result={'passed':True,'emulatorOnly':True,'cancelHasNoEffect':True,'newCLIHasIndependentSession':True,'originalHistoryAndDraftPreserved':True,'sourceAndProductionUntouched':True}
   (out/'acceptance.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result))
  except Exception:
   capture('failure');(out/'failure-layout.json').write_text(json.dumps(d.layout(),ensure_ascii=False),encoding='utf-8')
   (out/'failure-sessions.json').write_text(json.dumps(sessions(),ensure_ascii=False),encoding='utf-8');raise
  finally:
   try:
    if installed:d.run('uninstall',FIXTURE_BUNDLE)
    if mapping:d.run('fport','rm','tcp:'+str(port),'tcp:'+str(relay.reg_port))
   finally:stop_process(server);serverlog.close()
if __name__=='__main__':main()
