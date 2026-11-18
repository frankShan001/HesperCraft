'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRequest, parseWorkspace, encode, MAX_WIRE_BYTES } = require('../src/wire');
const base = {version:2,requestId:'req-1',text:'你好\n需求',kind:'chat',sessionId:'session-1',ownerId:'owner',deviceId:'device'};
test('requests require versioned identity and request id', () => {
  assert.deepEqual(parseRequest(JSON.stringify(base)),base);
  for (const value of ['plain text', '{bad', JSON.stringify({...base,requestId:''}), JSON.stringify({...base,deviceId:'../x'}), JSON.stringify({...base,kind:'install'}), JSON.stringify({...base,extra:true})]) assert.throws(() => parseRequest(value), {code:'E_REQUEST_FORMAT'});
});
test('encoded frames have a strict size limit', () => {
  assert(Buffer.byteLength(encode('TASK',{text:'你好'})+'\n') < MAX_WIRE_BYTES);
  assert.throws(() => encode('TASK',{text:'x'.repeat(MAX_WIRE_BYTES)}), {code:'E_WIRE_LIMIT'});
});
test('inbound requests are chat only and cannot carry a hidden application operation', () => {
  assert.throws(()=>parseRequest(JSON.stringify({...base,kind:'improve',baseTaskId:'previous-task'})),{code:'E_REQUEST_FORMAT'});
  assert.throws(()=>parseRequest(JSON.stringify({...base,kind:'create'})),{code:'E_REQUEST_FORMAT'});
  assert.throws(()=>parseRequest(JSON.stringify({...base,baseTaskId:'previous-task'})),{code:'E_REQUEST_FORMAT'});
  assert.throws(()=>parseRequest(JSON.stringify({...base,version:1})),{code:'E_REQUEST_FORMAT'});
});

test('application requirements accept the documented 4000 Chinese characters within bounded frames', () => {
  const request={version:1,requestId:'develop',ownerId:'owner',deviceId:'device',op:'apps.develop',
    args:{appId:'app-a',text:'界'.repeat(4000)}};
  assert.deepEqual(parseWorkspace(JSON.stringify(request)),request);
  assert(Buffer.byteLength(encode('WORKSPACE',request)+'\n') < MAX_WIRE_BYTES);
  assert.throws(()=>parseWorkspace(JSON.stringify({...request,op:'sessions.rename'})),{code:'E_REQUEST_FORMAT'});
  assert.throws(()=>parseWorkspace(JSON.stringify({...request,args:{text:'x'.repeat(22000)}})),{code:'E_REQUEST_FORMAT'});
});
