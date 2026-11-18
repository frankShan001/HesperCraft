import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDescriptorReference,parseNodeDescriptor,canImportFirstNode} from '../entry/src/main/ets/model/NodeDescriptor.ts';
const hash='a'.repeat(64);
const descriptor={version:1,kind:'harmony-node',nodeId:'12345678-1234-1234-1234-123456789abc',name:'我的节点',
  apiBase:'https://node.example/console/api/v1',consoleUrl:'https://node.example:9443/console/',
  relay:{host:'node.example',port:9100,serverName:'node.example',caPem:'-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n',certSha256:hash}};
test('reference requires an HTTPS descriptor and pinned raw-byte digest',()=>{
  const url='https://node.example/console/descriptor.json';
  const reference=`harmony-factory://connect?descriptor=${encodeURIComponent(url)}&sha256=${hash}`;
  assert.deepEqual(parseDescriptorReference(reference),{url,sha256:hash});
  for(const bad of [reference+'&x=1',reference.replace('https%3A','http%3A'),reference.replace(hash,'a'.repeat(63)),
    reference.replace('node.example','evil.example%40node.example')]) assert.throws(()=>parseDescriptorReference(bad));
});
test('existing credentials, history, drafts and pending work block changing nodes',()=>{
  const empty={credential:'',grant:'',history:'[]',drafts:'{"version":1,"entries":[]}',outbox:'null',appOutbox:'null',cursor:0,sessionId:'default',draft:''};
  assert.equal(canImportFirstNode(empty),true);
  for(const patch of [{credential:'old'}, {grant:'old'}, {history:'[{"text":"saved"}]'},
    {drafts:'{"version":1,"entries":[{"text":"draft"}]}'},{cursor:1},{outbox:'{}'},
    {appOutbox:'{}'},{sessionId:'old-session'},{draft:'unsaved'},{history:'broken'}])
    assert.equal(canImportFirstNode({...empty,...patch}),false);
});
test('descriptor validates exact scope, pin, identity, URLs and relay material',()=>{
  assert.deepEqual(parseNodeDescriptor(JSON.stringify(descriptor)),descriptor);
  for(const bad of [{...descriptor,nodeId:'not-a-node'}, {...descriptor,unexpected:1},
    {...descriptor,apiBase:'https://node.example/console/api/v1/../other'},
    {...descriptor,relay:{...descriptor.relay,certSha256:'bad'}},
    {...descriptor,relay:{...descriptor.relay,host:'example.com/path'}}])
    assert.throws(()=>parseNodeDescriptor(JSON.stringify(bad)));
});
