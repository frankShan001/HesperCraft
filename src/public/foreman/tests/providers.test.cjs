const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { CliProvider, ApiProvider } = require('../src/providers');

function call(provider, text) {
  return new Promise((resolve, reject) => provider.call(text, (error, value) => error ? reject(error) : resolve(value)));
}

test('availability forwards established context role through the private helper boundary',async t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'availability-helper-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const script=path.join(directory,'ai-cloud-client.cjs');fs.writeFileSync(script,"let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>process.stdout.write(JSON.stringify(JSON.parse(input))));");
 const provider=new CliProvider({aiExecutable:process.execPath,aiArgs:[script],workspaceDir:directory});
 const v=await provider.sessionAvailability([{ownerId:'owner',deviceId:'device',sessionId:'chat',nativeSessionEstablished:true,nativeContextRole:'coordinator',text:'never forward conversation content'}]);
 assert.equal(v.items[0].nativeContextRole,'coordinator');assert.equal(v.items[0].nativeSessionEstablished,true);assert.equal(v.items[0].text,undefined);
});

test('CLI prompt is an exact argument rather than a shell command', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-test-'));
  try {
    const prompt = '你好 "quotes"\n& echo injected > sentinel.txt; $(touch sentinel.txt)';
    const provider = new CliProvider({ aiExecutable: process.execPath,
      aiArgs: [path.join(__dirname, 'fixtures/echo-cli.cjs')], workspaceDir: cwd, timeout: 2000 });
    assert.deepEqual(JSON.parse(await call(provider, prompt)), { text: prompt });
    assert.equal(fs.existsSync(path.join(cwd, 'sentinel.txt')), false);
  } finally { fs.rmdirSync(cwd); }
});
test('CLI cancellation stops its own child before callback',async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'foreman-cancel-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const provider=new CliProvider({aiExecutable:process.execPath,aiArgs:['-e','setInterval(()=>{},1000)'],workspaceDir:cwd,timeout:3000});
  const controller=new AbortController();
  const pending=new Promise((resolve,reject)=>provider.call('test',(error,value)=>error?reject(error):resolve(value),{signal:controller.signal}));
  setTimeout(()=>controller.abort(),30);
  await assert.rejects(pending,{code:'E_TASK_CANCELLED'});
});

test('CLI reports an inaccessible workspace once without exposing its path', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-test-'));
  try {
    const file = path.join(cwd, 'ordinary-file');
    fs.writeFileSync(file, 'fixture');
    const workspace = path.join(file, 'child');
    const provider = new CliProvider({ aiExecutable: process.execPath, workspaceDir: workspace });
    let callbacks = 0;
    assert.doesNotThrow(() => provider.call('test', error => {
      callbacks++;
      assert.equal(error.code, 'E_AI_WORKSPACE');
      assert.match(error.message, /检查工厂端工作目录配置与写入权限/);
      assert.equal(error.message.includes(workspace), false);
      assert.equal(error.message.includes('ENOTDIR'), false);
    }));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(callbacks, 1);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('CLI failures do not expose arbitrary stderr to the phone', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-test-'));
  try {
    const provider = new CliProvider({ aiExecutable: process.execPath,
      aiArgs: [path.join(__dirname, 'fixtures/fail-cli.cjs')], workspaceDir: cwd, timeout: 2000 });
    await assert.rejects(call(provider, 'test'), error => error.code === 'E_AI_EXEC' && !error.message.includes('private-account'));
  } finally { fs.rmdirSync(cwd); }
});

test('CLI timeout reports one completion even after process close', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-test-'));
  try {
    let callbacks = 0;
    const provider = new CliProvider({ aiExecutable: process.execPath,
      aiArgs: [path.join(__dirname, 'fixtures/wait-cli.cjs')], workspaceDir: cwd, timeout: 100 });
    await new Promise(resolve => provider.call('test', error => {
      callbacks++;
      assert.equal(error.code, 'E_AI_TIMEOUT');
      setTimeout(resolve, 150);
    }));
    assert.equal(callbacks, 1);
  } finally { fs.rmdirSync(cwd); }
});

test('API treats non-2xx responses as failures without echoing the response body', async () => {
  const server = http.createServer((request, response) => {
    request.resume();
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end('{"error":"fixture-private-account-details"}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const provider = new ApiProvider({ llmBaseUrl: 'http://127.0.0.1:' + server.address().port,
      llmApiKey: 'test-key', timeout: 1000 });
    await assert.rejects(call(provider, 'test'), error => error.code === 'E_AI_HTTP' && !error.message.includes('private-account'));
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('API preserves multiline UTF-8 content and rejects invalid success payloads', async () => {
  let valid = true;
  const server = http.createServer((request, response) => {
    request.resume();
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(valid ? { choices: [{ message: { content: '第一行\n第二行' } }] } : { message: 'missing choices' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const provider = new ApiProvider({ llmBaseUrl: 'http://127.0.0.1:' + server.address().port, llmApiKey: 'test-key' });
    assert.equal(await call(provider, 'test'), '第一行\n第二行');
    valid = false;
    await assert.rejects(call(provider, 'test'), { code: 'E_AI_RESPONSE' });
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('CLI stdin mode preserves Unicode and multiline input without exposing it in arguments', async () => {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'foreman-stdin-'));
  try {
    const prompt='中文 😀\n"quoted" & $(fixture)\n尾行';
    const provider=new CliProvider({aiExecutable:process.execPath,aiArgs:[path.join(__dirname,'fixtures/stdin-cli.cjs')],aiInputMode:'stdin',workspaceDir:cwd,timeout:2000});
    assert.deepEqual(JSON.parse(await call(provider,prompt)),{text:prompt,args:['-']});
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
test('CLI stdin enforces UTF-8 byte limit before spawning', async () => {
  let spawned=0;const provider=new CliProvider({aiExecutable:process.execPath,aiInputMode:'stdin',spawnProcess(){spawned++;throw new Error('must not spawn');}});
  await assert.rejects(call(provider,'中'.repeat(45000)),{code:'E_AI_INPUT_LIMIT'});assert.equal(spawned,0);
  assert.throws(()=>new CliProvider({aiInputMode:'unknown'}),{code:'E_AI_INPUT_CONFIG'});
});
test('CLI stdin EPIPE is safe, reported once and stops the child', async () => {
  const {EventEmitter}=require('node:events');const {PassThrough,Writable}=require('node:stream');let child;
  const provider=new CliProvider({aiExecutable:process.execPath,aiInputMode:'stdin',workspaceDir:os.tmpdir(),timeout:1000,spawnProcess(){
    child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.killed=false;
    child.stdin=new Writable({write(_chunk,_encoding,callback){const err=new Error('private input');err.code='EPIPE';callback(err);}});
    child.kill=()=>{child.killed=true;setImmediate(()=>child.emit('close',1));};return child;
  }});
  let callbacks=0;await new Promise(resolve=>provider.call('secret fixture',error=>{callbacks++;assert.equal(error.code,'E_AI_INPUT');assert(!error.message.includes('private input'));setTimeout(resolve,30);}));
  assert.equal(callbacks,1);assert.equal(child.killed,true);
});
test('CLI stdin cannot report success before its input stream finishes', async () => {
  const {EventEmitter}=require('node:events');const {PassThrough,Writable}=require('node:stream');
  const provider=new CliProvider({aiExecutable:process.execPath,aiInputMode:'stdin',workspaceDir:os.tmpdir(),timeout:1000,spawnProcess(){
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
    child.stdin=new Writable({write(_chunk,_encoding,_callback){}});child.kill=()=>{};
    setImmediate(()=>{child.stdout.write('unexpected response');child.emit('close',0);});return child;
  }});
  await assert.rejects(call(provider,'test'),{code:'E_AI_INPUT'});
});
