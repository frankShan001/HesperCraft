"""Opt-in, one-case isolated AI contract probe. Never executes model actions."""
import argparse
import hashlib
import json
from pathlib import Path
import shlex
import sys
import uuid

ROOT=Path(__file__).resolve().parents[4]
SOURCE=ROOT/'src/public/foreman/src/assistant-actions.js'

RUNNER=r'''"use strict";
const {spawnSync}=require('node:child_process');
const {promptFor,parseAssistant}=require('./assistant-actions.js');
const helper='/opt/harmony-factory/node/src/public/control-plane/scripts/ai-cloud-client.cjs';
const restrictions='这是 JSON 格式测试，不访问文件、不调用任何工具；请按用户意图输出完整 JSON，action 仅为文本，由测试端保证不会执行。';
const cases=[
 {name:'discussion',text:'请简单讨论计时器的设计思路，不要创建或修改应用。',expect:'none'},
 {name:'create',text:'请创建一个计时器应用，支持开始、暂停和重置。',expect:'app.create'},
 {name:'improve',text:'请修改我在本条消息引用的测试应用，新增重置按钮。',expect:'app.improve',appId:'app-validation'}
];
const output=[];
for(const item of cases.filter(value=>value.name==='__CASE__')){
 const task={text:restrictions+'\n'+item.text,...(item.appId?{appId:item.appId}:{})};
 const app=item.appId?{appId:item.appId,name:'测试应用',versionName:'1.0.0',sourceAvailable:true}:null;
 const prompt=promptFor(task,'',app,null),started=Date.now();
 const result=spawnSync(process.execPath,[helper],{input:prompt,encoding:'utf8',timeout:230000,maxBuffer:256*1024,
  env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}});
 const row={replyPresent:false,replyIsString:false,formatCategory:'plain',actionCategory:'invalid',actionType:'none',validContract:false,duration:Date.now()-started,safeCode:'E_AI_EXEC'};
 if(result.error){row.safeCode=result.error.code==='ETIMEDOUT'?'E_AI_TIMEOUT':'E_AI_EXEC';}
 else if(result.status!==0){const code=(result.stderr||'').trim();row.safeCode=/^E_[A-Z0-9_]{1,60}$/.test(code)?code:'E_AI_EXEC';}
 else {
  try {
   const text=result.stdout.trim();let classification=text;
   if(text.startsWith('```')){
    row.formatCategory='fenced';const match=text.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
    classification=match?match[1]:'';
   }
   const raw=JSON.parse(classification),projected=parseAssistant(result.stdout);
   if(row.formatCategory!=='fenced')row.formatCategory='json';
   row.replyIsString=!!raw&&typeof raw.reply==='string';
   row.replyPresent=!!(raw&&typeof raw.reply==='string'&&raw.reply.trim());
   const kind=raw?.action?.type;
   row.actionCategory=raw?.action===undefined?'absent':raw.action===null?'null':
    ['app.create','app.improve'].includes(kind)?'known':typeof kind==='string'?'unknown':'invalid';
   row.actionType=['absent','null'].includes(row.actionCategory)?'none':row.actionCategory==='known'?kind:'unknown';
   const fields=raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).every(k=>['reply','action'].includes(k));
   const actionValid=row.actionType==='none'?['absent','null'].includes(row.actionCategory):!!projected.action;
   const targetValid=item.expect!=='app.improve'||projected.action?.appId===item.appId;
   row.validContract=!!(fields&&row.replyPresent&&projected.reply===raw.reply&&actionValid&&targetValid&&row.actionType===item.expect);
   row.safeCode=row.validContract?'OK':'E_AI_CONTRACT';
  } catch { row.safeCode='E_AI_RESPONSE'; }
 }
 output.push(row);
}
process.stdout.write(JSON.stringify({results:output}));
'''


def remote_script(directory,source_hash,runner_hash):
    return '\n'.join([
        'import hashlib,json,os,pathlib,pwd,shutil,subprocess',
        'base=pathlib.Path('+repr(directory)+')',
        "assert base.parent==pathlib.Path('/tmp') and base.name.startswith('harmony-ai-contract-') and not base.is_symlink()",
        'try:',
        ' assert hashlib.sha256((base/"assistant-actions.js").read_bytes()).hexdigest()=='+repr(source_hash),
        ' assert hashlib.sha256((base/"runner.cjs").read_bytes()).hexdigest()=='+repr(runner_hash),
        " actor=pwd.getpwnam('harmony-foreman')",
        ' for target in (base,base/"runner.cjs",base/"assistant-actions.js"): os.chown(target,actor.pw_uid,actor.pw_gid)',
        " command=['/usr/sbin/runuser','-u','harmony-foreman','--','/opt/harmony-node/runtime/node-v24.22.2-linux-x64/bin/node',str(base/'runner.cjs')]",
        ' result=subprocess.run(command,capture_output=True,text=True,timeout=720)',
        ' try:',
        '  value=json.loads(result.stdout);assert result.returncode==0 and isinstance(value.get("results"),list) and len(value["results"])==1',
        ' except Exception: value={"error":"E_AI_PROBE"}',
        'finally:',
        ' shutil.rmtree(base);assert not base.exists()',
        'print(json.dumps(value,separators=(",",":")))',
    ])


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run',action='store_true')
    parser.add_argument('--case',required=True,choices=('discussion','create','improve'))
    parser.add_argument('--output')
    args=parser.parse_args()
    source=SOURCE.read_bytes();source_hash=hashlib.sha256(source).hexdigest()
    if not args.run:
        print(json.dumps({'planned':True,'case':args.case,'maximumCalls':1,'actionsExecuted':False,'sourceSha256':source_hash}))
        return 0
    destination=(ROOT/(args.output or ('local/logs/ai-contract-v2-'+args.case+'-20261105.json'))).resolve()
    if (ROOT/'local').resolve() not in destination.parents or destination.suffix!='.json':raise RuntimeError('E_PROBE_OUTPUT')
    sys.path.insert(0,str(ROOT/'src/public/delivery'))
    from harmony_delivery import ssh
    directory='/tmp/harmony-ai-contract-'+uuid.uuid4().hex
    client=ssh.connect();started=False
    try:
        sftp=client.open_sftp();sftp.mkdir(directory,mode=0o700)
        try:
            runner=RUNNER.replace('__CASE__',args.case).encode('utf8')
            for name,contents in [('assistant-actions.js',source),('runner.cjs',runner)]:
                with sftp.open(directory+'/'+name,'wx') as stream:
                    sftp.chmod(directory+'/'+name,0o600);stream.write(contents)
            started=True
            output,_=ssh.run(client,'python3 -c '+shlex.quote(remote_script(directory,source_hash,hashlib.sha256(runner).hexdigest())),timeout=270)
        finally:
            if not started:
                for name in ('assistant-actions.js','runner.cjs'):
                    try:sftp.remove(directory+'/'+name)
                    except OSError:pass
                try:sftp.rmdir(directory)
                except OSError:pass
            sftp.close()
        try:
            data=json.loads(output)
            if set(data)!={'results'} or not isinstance(data['results'],list) or len(data['results'])!=1:raise ValueError()
            for item in data['results']:
                if (set(item)!={'replyPresent','replyIsString','formatCategory','actionCategory','actionType','validContract','duration','safeCode'} or
                    type(item['replyPresent']) is not bool or type(item['validContract']) is not bool or
                    type(item['replyIsString']) is not bool or item['formatCategory'] not in ('json','plain','fenced') or
                    item['actionCategory'] not in ('absent','null','known','unknown','invalid') or
                    item['actionType'] not in ('none','app.create','app.improve','unknown') or
                    type(item['duration']) is not int or not 0<=item['duration']<=240000 or
                    not isinstance(item['safeCode'],str) or (item['safeCode']!='OK' and
                    not __import__('re').fullmatch(r'E_[A-Z0-9_]{1,60}',item['safeCode']))):raise ValueError()
        except (ValueError,TypeError,KeyError):raise RuntimeError('E_AI_PROBE_UNCERTAIN') from None
        receipt={'version':2,'case':args.case,'realProvider':True,'fixtureOnly':True,'actionsExecuted':False,
                 'assistantSourceSha256':source_hash,'probeSourceSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                 'results':data['results']}
        destination.parent.mkdir(parents=True,exist_ok=True)
        destination.write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
        print(json.dumps(receipt,separators=(',',':')))
        return 0 if all(x['validContract'] for x in data['results']) else 1
    finally:
        client.close()


if __name__=='__main__':sys.exit(main())
