"""Two native Git UI paths on an explicit emulator; all accounts and remote actions are fixtures."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/courier/tests'))
sys.path.insert(0, str(ROOT / 'src/public/devtools/tests/integration'))
from tls_emulator_smoke import Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture, bootstrap_files, isolated_project, build_fixture
from support import Relay, Wire, stop_process

SERVER = r'''
const path=require('node:path'),fs=require('node:fs');
const file=path.resolve('src/public/foreman/src/workspace-api.js'),mod=require(file),original=mod.createWorkspaceApi;
mod.createWorkspaceApi=options=>{const api=original(options),handle=api.handle.bind(api);let binding=null;
 const repo={id:'fixture-repository-1',fullName:'fixture-user/native-sample',private:true,defaultBranch:'main',permissions:{admin:true,push:true}};
 api.handle=async req=>{if(!req.op.startsWith('repositories.'))return handle(req);
  fs.appendFileSync(process.env.GIT_TRACE_FILE,JSON.stringify({op:req.op,args:req.args})+'\n');
  if(req.op==='repositories.binding')return {binding};
  if(req.op==='repositories.list')return {items:[repo],hasMore:false};
  if(req.op==='repositories.get')return {repository:repo};
  if(req.op==='repositories.create')return {task:{taskId:'git-fixture-task',requestId:req.requestId,state:'succeeded',result:{repository:repo}}};
  if(req.op==='repositories.bind'){binding={...req.args,syncCommit:null};return {binding};}
  if(req.op==='repositories.pushPreview')return {previewId:'fixture-preview',fullName:repo.fullName,branch:'main',baseBranch:'main',baseCommit:null,
    files:[{path:'entry/src/main/ets/pages/Index.ets',sha256:'a'.repeat(64),bytes:120}],changes:[{path:'entry/src/main/ets/pages/Index.ets',status:'added'}],fileCount:1,changeCount:1,hasMore:false};
  throw Object.assign(Error('fixture operation unavailable'),{code:'E_FIXTURE'});
 };return api;};
require(path.resolve('src/public/devtools/tests/workspace-emulator-server.js'));
'''

def main():
    output = ROOT / 'local/generated/git-integration-20261112/emulator'
    output.mkdir(parents=True, exist_ok=True)
    device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'), target=os.environ.get('COURIER_EMULATOR_TARGET', '127.0.0.1:15551'))
    if FIXTURE_BUNDLE in device.shell('bm dump -a'):
        raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
    report = {'device': 'emulator', 'accounts': 'fixtures', 'realOAuth': False, 'realRepositoryWrites': False, 'checks': []}
    with Relay() as relay, temporary_fixture() as temp:
        with Wire(relay) as wire:
            credential = wire.pair(relay.invite())
        trust = dict(relay.trust); trust['port'] = 19159
        project = isolated_project(temp, trust, bootstrap_files(temp, credential))
        # Only this disposable project uses account fixtures; production sources remain unchanged.
        service = project / 'entry/src/main/ets/service/NodeManagementService.ets'
        text = service.read_text(encoding='utf-8').replace('async load(): Promise<boolean> {', 'async load(): Promise<boolean> { if (Date.now()>0) return true;')
        start = text.index('  async gitStatus(): Promise<GitStatus> {')
        end = text.index('  async startGitAuthorization', start)
        text = text[:start] + '''  async gitStatus(): Promise<GitStatus> {
    return {providers:[{platform:'gitcode',configured:true,accounts:[{id:'d1a8165e-73fa-4c33-906e-9543ea6aabf2',remoteUserId:'fixture',login:'fixture-user'}]}]};
  }
''' + text[end:]
        service.write_text(text, encoding='utf-8')
        build_env = {**os.environ, 'DEVECO_SDK_HOME': str(DEVECO/'sdk'), 'PATH': str(DEVECO/'jbr/bin')+os.pathsep+os.environ.get('PATH','')}
        with (output/'build.log').open('wb') as build_log:
            built = subprocess.run(['node',str(DEVECO/'tools/hvigor/bin/hvigorw.js'),'assembleHap','--mode','module','-p','product=default','--no-daemon'],
                cwd=project,env=build_env,stdout=build_log,stderr=build_log,timeout=180)
        hap = project/'entry/build/default/outputs/default/entry-default-unsigned.hap'
        if built.returncode or not hap.is_file(): raise RuntimeError('E_FIXTURE_BUILD')
        env = {**os.environ, 'FIXTURE_PROFILE': str(relay.foreman_profile), 'FIXTURE_TASKS': str(temp/'tasks'),
               'FIXTURE_APPS': str(temp/'apps'), 'FIXTURE_WORKSPACES': str(temp/'workspaces'),
               'FIXTURE_DEVECO': str(DEVECO), 'FIXTURE_LIBRARY': '1', 'GIT_TRACE_FILE': str(output/'operations.jsonl'),
               'COURIER_UPDATE_MANIFEST': str(output/'absent-update.json'), 'COURIER_UPDATE_RECEIPT': str(output/'fixture-update-receipt.json')}
        trace = output/'operations.jsonl'; trace.write_text('',encoding='utf-8')
        log = (output/'server.log').open('wb')
        server = subprocess.Popen(['node','-e',SERVER],cwd=ROOT,env=env,stdout=log,stderr=log)
        installed = False
        mapping = False
        def capture(name):
            (output/(name+'.json')).write_text(json.dumps(device.layout(),ensure_ascii=False),encoding='utf-8')
            remote='/data/local/tmp/hc-git-ui.jpeg'
            device.shell('snapshot_display -f '+remote)
            device.run('file','recv',remote,str(output/(name+'.jpeg')))
        try:
            time.sleep(.5)
            if server.poll() is not None: raise RuntimeError('E_FIXTURE_SERVER')
            device.run('rport','tcp:19159','tcp:'+str(relay.reg_port))
            mapping = True
            if 'success' not in device.run('install','-r',str(hap)).lower(): raise RuntimeError('E_FIXTURE_INSTALL')
            installed=True;device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-settings' for r in rows),30)
            if any(r.get('text')=='先看看工作台' for r in device.layout()): device.click(text='先看看工作台')
            device.click('nav-settings');device.click('settings-git-accounts')
            device.wait(device.contains('fixture-user'),15);capture('git-accounts');report['checks'].append('account-page-reuses-existing-binding')
            device.click(text='‹ 返回');device.click('nav-apps')
            device.wait(device.contains('已安装的示例'),20);device.click(text='已安装的示例')
            device.wait(lambda rows:any(r.get('id')=='app-detail-more' for r in rows),10)
            device.click('app-detail-more');device.click('repository-app-open')
            device.wait(device.contains('新建仓库'),15);device.click(text='新建仓库')
            device.fill('repository-new-name','native-sample')
            device.click(text='建仓并预览源码')
            device.wait(device.contains('比较并预览推送'),20)
            for _ in range(5):
                if device.contains('确认推送源码')(device.layout()): break
                device.shell('uitest uiInput swipe 600 1900 600 850 350')
            device.wait(device.contains('确认推送源码'),20)
            capture('push-preview')
            ops=[json.loads(line) for line in trace.read_text(encoding='utf-8').splitlines()]
            assert [o['op'] for o in ops][-3:]==['repositories.create','repositories.bind','repositories.pushPreview']
            assert next(o for o in ops if o['op']=='repositories.create')['args']['private'] is True
            assert not any(o['op']=='repositories.push' for o in ops)
            report['checks'].append('create-private-bind-preview-requires-explicit-push')
        finally:
            stop_process(server);log.close()
            if installed: device.run('uninstall',FIXTURE_BUNDLE)
            if mapping: device.run('fport','rm','tcp:19159','tcp:'+str(relay.reg_port))
            (output/'acceptance.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False))

if __name__ == '__main__':
    main()
