'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {listTools}=require('../src/tools/index.cjs');
const {createInstallationGuide}=require('../src/installation-guide.cjs');
const {createServer}=require('../src/server.cjs');

test('installation choices distinguish a managed recipe, AI assistance and incompatibility',()=>{
  const tools=listTools({memoryBytes:8*1024**3});
  const qwen=tools.find(t=>t.id==='qwen'),kimi=tools.find(t=>t.id==='kimi'),old=tools.find(t=>t.id==='openhands');
  assert.equal(qwen.installationPolicy.mode,'integrated');assert.equal(qwen.installationPolicy.recipe,'npm');
  assert.equal(kimi.installationPolicy.mode,'ai_assisted');assert.equal(kimi.installationPolicy.recipe,null);
  assert.equal(old.installationPolicy.mode,'unavailable');
  const guide=createInstallationGuide({...kimi,executionAdapter:false});
  assert.equal(guide.fileName,'kimi-ai-installation.md');assert.match(guide.document,/MoonshotAI\/kimi-code/);
  assert.match(guide.document,/已有执行适配：否/);assert.match(guide.document,/executor\.json/);
  assert.match(guide.document,/暂无集成|暂未纳入/);assert.doesNotMatch(guide.document,/官方没有安装命令/);
  assert.throws(()=>createInstallationGuide(old),{code:'E_TOOL_NOT_COMPATIBLE'});
});

test('owner can read a chosen guide without probing, installing or exposing node credentials',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cli-install-guide-'));
  const token='installation-guide-owner-secret-not-for-document';let mutations=0,probes=0;
  const app=createServer({stateDir:dir,token,origin:'http://127.0.0.1:8765'},
    {planExecutor:()=>{mutations++;},installExecutor:()=>{mutations++;},probeExecutor:async()=>{probes++;return {status:'manual_guided'};}});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}/console/api/v1`;
  assert.equal((await fetch(base+'/tools/kimi/installation-guide')).status,401);
  const auth=await (await fetch(base+'/session',{method:'POST',headers:{origin:'http://127.0.0.1:8765','content-type':'application/json'},body:JSON.stringify({token})})).json();
  const headers={'x-node-session':auth.sessionToken};
  const response=await fetch(base+'/tools/kimi/installation-guide',{headers});assert.equal(response.status,200);
  const guide=await response.json();assert.equal(guide.toolId,'kimi');assert.doesNotMatch(guide.document,new RegExp(token));
  assert.match(guide.document,/已有执行适配：否/);
  assert.equal((await fetch(base+'/tools/unknown/installation-guide',{headers})).status,404);
  assert.equal((await fetch(base+'/tools/openhands/installation-guide',{headers})).status,409);
  assert.equal(probes,0);
  const tools=await (await fetch(base+'/tools',{headers})).json();
  assert.equal(tools.tools.find(t=>t.id==='kimi').nodeInstalled,null);
  assert.equal(mutations,0);
});
