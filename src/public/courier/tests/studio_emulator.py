"""Isolated emulator UI fixture: project creation, two targets, scheduling display and persistence."""
import json,os,subprocess,sys,time
from pathlib import Path
from tls_emulator_smoke import Emulator,DEVECO,FIXTURE_BUNDLE,temporary_fixture,bootstrap_files,isolated_project,build_fixture
from market_emulator import exclusive
ROOT=Path(__file__).resolve().parents[4]
sys.path.insert(0,str(ROOT/'src/public/devtools/tests/integration'))
from support import Relay,Wire,stop_process
def main():
 out=ROOT/'local/generated/studio-isolation-20261114/emulator';out.mkdir(parents=True,exist_ok=True)
 d=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target=(ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip())
 with exclusive(),Relay() as relay,temporary_fixture() as temp:
  if FIXTURE_BUNDLE in d.shell('bm dump -a'):raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
  port=19149
  if ('tcp:'+str(port)+' ') in d.run('fport','ls'):raise RuntimeError('E_FIXTURE_PORT_BUSY')
  with Wire(relay) as wire:credential=wire.pair(relay.invite())
  project=isolated_project(temp,{**relay.trust,'port':port},bootstrap_files(temp,credential));hap=build_fixture(project)
  jobs,apps,work=temp/'jobs',temp/'apps',temp/'work'
  for path in [jobs,apps,work]:path.mkdir()
  pair=json.loads(relay.foreman_profile.read_text());scope={k:pair[k] for k in ['ownerId','deviceId']}
  selection={'toolId':'codearts','model':'codearts-model','profileId':'codearts-fixture','snapshotSha256':'a'*64}
  (jobs/'sessions.json').write_text(json.dumps({'version':1,'seq':1,'sessions':[{**scope,'sessionId':'studio-chat','title':'工程验收对话','seq':1,'archived':False,'selection':selection,'createdAt':'2026-11-14T01:00:00Z','updatedAt':'2026-11-14T01:00:00Z'}]},ensure_ascii=False),encoding='utf-8')
  trace=out/'requests.jsonl'
  if trace.exists():trace.unlink()
  env={**os.environ,'FIXTURE_SESSION_CLI':'1','FIXTURE_STUDIO':'1','FIXTURE_TRACE':str(trace),'FIXTURE_PROFILE':str(relay.foreman_profile),'FIXTURE_TASKS':str(jobs),'FIXTURE_APPS':str(apps),'FIXTURE_WORKSPACES':str(work),'FIXTURE_DEVECO':str(DEVECO),'STUDIO_MAX_WORKERS':'2','COURIER_UPDATE_MANIFEST':str(out/'absent-update.json'),'COURIER_UPDATE_RECEIPT':str(out/'receipt.json')}
  log=(out/'server.log').open('w',encoding='utf-8');server=subprocess.Popen(['node',str(ROOT/'src/public/devtools/tests/workspace-emulator-server.js')],cwd=ROOT,env=env,stdout=log,stderr=log);installed=mapping=False
  def capture(name):
   remote='/data/local/tmp/studio-fixture.jpeg';d.shell('snapshot_display -f '+remote);d.run('file','recv',remote,str(out/(name+'.jpeg')))
  try:
   time.sleep(1);assert server.poll() is None
   d.run('rport','tcp:'+str(port),'tcp:'+str(relay.reg_port));mapping=True
   assert 'success' in d.run('install','-r',str(hap)).lower();installed=True
   d.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility');d.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),30)
   if d.contains('先看看工作台')(d.layout()):d.click(text='先看看工作台')
   d.click('nav-create');d.wait(lambda rows:any(r.get('id')=='chat-session-open-studio-chat' for r in rows),25);d.click('chat-session-open-studio-chat');d.wait(lambda rows:any(r.get('id')=='prompt-input' for r in rows),25)
   # A saved empty conversation receives its server session ID before opening its project list.
   d.fill('prompt-input','fixture draft');d.click('chat-more');d.click('chat-studio-projects')
   d.wait(lambda rows:any(r.get('id')=='studio-project-name' for r in rows))
   for name in ['Timer fixture','Ledger fixture']:
    d.fill('studio-project-name',name);d.click('studio-project-create');d.wait(d.contains(name),20)
   registry=jobs/'studio/registry.json';projects=json.loads(registry.read_text())['projects'];assert len(projects)==2
   for p in projects:d.click('studio-project-'+p['projectId'])
   d.click('studio-parallel');capture('two-targets')
   d.shell('uitest uiInput keyEvent Back');d.wait(d.contains('2 个工程'));d.fill('prompt-input','Apply to both');d.click('send-button')
   deadline=time.monotonic()+20
   while time.monotonic()<deadline:
    state=json.loads(registry.read_text());runs=state.get('executions',[])
    if len(runs)==2 and all(e['state']=='completed' for e in runs):break
    time.sleep(.25)
   assert len(runs)==2 and all(e['state']=='completed' for e in runs);assert len({e['contextId'] for e in runs})==2;assert len({e['workspaceId'] for e in runs})==2
   d.wait(d.contains('Ledger fixture'));capture('project-results')
   d.shell('aa force-stop '+FIXTURE_BUNDLE);d.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility');d.wait(lambda rows:any(r.get('id')=='nav-create' for r in rows),25);d.click('nav-create');d.wait(lambda rows:any(r.get('id')=='chat-session-open-studio-chat' for r in rows));d.click('chat-session-open-studio-chat');d.wait(d.contains('2 个工程'));capture('targets-restored')
   result={'passed':True,'emulatorOnly':True,'twoIndependentProjects':True,'twoTargetSubmission':True,'parallelMode':True,'targetPersistence':True,'realAI':False,'productionUntouched':True}
   (out/'acceptance.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result))
  except Exception:
   capture('failure');(out/'failure-layout.json').write_text(json.dumps(d.layout(),ensure_ascii=False),encoding='utf-8');raise
  finally:
   if installed:d.run('uninstall',FIXTURE_BUNDLE)
   if mapping:d.run('fport','rm','tcp:'+str(port),'tcp:'+str(relay.reg_port))
   stop_process(server);log.close()
if __name__=='__main__':main()
