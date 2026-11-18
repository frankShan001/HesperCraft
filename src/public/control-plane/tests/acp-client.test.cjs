const {test}=require('node:test'),assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');const {EventEmitter}=require('node:events');
const {AcpClient}=require('../src/acp-client.cjs');
test('native authentication errors retain a safe code while quota failures remain ordinary failures',async()=>{
  const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();const {authDiagnostic}=require('../scripts/node-helper.cjs');
  const acp=new AcpClient(child,{classifyError:e=>authDiagnostic(e.message)?'E_AI_UNAUTHORIZED':null});
  const first=acp.request('session/prompt',{});child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:-32000,message:'HTTP 401 Unauthorized'}})+'\n');await assert.rejects(first,{code:'E_AI_UNAUTHORIZED'});
  const second=acp.request('session/prompt',{});child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:2,error:{code:-32000,message:'HTTP 403 quota exceeded'}})+'\n');await assert.rejects(second,{code:'E_AGENT_REQUEST'});acp.close();
});
test('ACP preserves native messages and permissions across UTF-8 frame boundaries',async()=>{
  const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
  const acp=new AcpClient(child);const promise=acp.request('initialize',{protocolVersion:1});
  child.stdout.write('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\n');assert.equal((await promise).protocolVersion,1);
  const updates=[];acp.on('update',p=>updates.push(p));
  const raw=Buffer.from(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'中文'}}}})+'\n');
  for(const byte of raw)child.stdout.write(Buffer.from([byte]));assert.equal(updates[0].update.content.text,'中文');
  child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:8,method:'session/request_permission',params:{sessionId:'s',options:[{optionId:'once'}]}})+'\n');
  assert.throws(()=>acp.permission('8','other'),{code:'E_AGENT_PERMISSION'});acp.permission('8','once');assert.equal(acp.permissions.size,0);acp.close();
});
