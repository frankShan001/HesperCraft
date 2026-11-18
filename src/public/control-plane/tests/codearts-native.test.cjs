const {test}=require('node:test');
const assert=require('node:assert/strict');
const native=require('../scripts/codearts-native.cjs');

test('CodeArts plan requires the fixed official archive digest',()=>{
  assert.equal(native.plan({},'codearts'),null);
  assert.equal(native.plan({},'codex'),null);
  assert.throws(()=>native.plan({codeartsOfflineSha256:'0'.repeat(64)},'codearts'),{code:'E_OFFLINE_HASH'});
  assert.throws(()=>native.plan({},'codearts','26.10.17'),{code:'E_OFFLINE_UNAVAILABLE'});
});

test('CodeArts isolated validation runs only its native ELF with no network',t=>{
  t.mock.method(require('../src/workload-budget.cjs'),'containerResources',()=>['--memory=512m','--memory-swap=640m']);
  let invoked=false;
  const config={aiImage:'sha256:'+'a'.repeat(64),aiUid:1201,aiGid:1201,installRoot:'/var/lib/harmony-node-tools'};
  native.validateSandbox(config,'26.11.1',(command,args,options)=>{
    invoked=true;assert.equal(command,'/usr/bin/podman');assert.equal(options.shell,false);
    assert(args.includes('--network=none'));assert(args.includes('--read-only'));assert(args.includes('--cap-drop=ALL'));
    assert(args.includes('--security-opt=no-new-privileges'));
    assert(args.includes('--pids-limit=128'));
    assert(args.includes('--memory=512m'));
    assert(args.includes('JSC_numberOfGCMarkers=1'));
    assert(args.includes('/tmp:rw,nosuid,nodev,size=64m,mode=1777'));
    assert.equal(args[args.indexOf('--entrypoint')+1],'/tools/codearts/versions/26.11.1/bin/codearts');
    assert.equal(args.at(-1),'--version');
    assert(!args.some(value=>String(value).includes('NODE_TLS_REJECT_UNAUTHORIZED')));
    return {status:0,stdout:'26.11.1\n'};
  });
  assert(invoked);
  assert.throws(()=>native.validateSandbox(config,'26.11.1',()=>({status:0,stdout:'26.10.17\n'})),{code:'E_LOCAL_VALIDATION_REQUIRED'});
});

test('CodeArts installed probe rejects missing ELF before starting a container',()=>{
  let invoked=false;
  assert.throws(()=>native.verifyInstalled({installRoot:'/nonexistent'},'26.11.1',()=>{invoked=true;return {status:0,stdout:'26.11.1\n'};}),
    {code:'E_LOCAL_VALIDATION_REQUIRED'});
  assert.equal(invoked,false);
});

test('CodeArts accepts an existing bare image digest but never a mutable image tag',t=>{
  t.mock.method(require('../src/workload-budget.cjs'),'containerResources',()=>['--memory=512m','--memory-swap=640m']);
  const config={aiImage:'a'.repeat(64),aiUid:1201,aiGid:1201,installRoot:'/var/lib/harmony-node-tools'};
  native.validateSandbox(config,'26.11.1',(_command,args)=>{assert.equal(args.at(-2),'sha256:'+config.aiImage);return {status:0,stdout:'26.11.1\n'};});
  assert.throws(()=>native.validateSandbox({...config,aiImage:'node:latest'},'26.11.1'),{code:'E_LOCAL_VALIDATION_REQUIRED'});
});
