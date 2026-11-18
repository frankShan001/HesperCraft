import test from 'node:test';
import assert from 'node:assert/strict';
import {HistoryPartitions} from '../entry/src/main/ets/model/HistoryPartitions.ts';

test('a native reply serializes only its dirty partition and unchanged content is not written again',()=>{
 const store=new HistoryPartitions(),read=[];
 for(let i=0;i<100;i++){store.mark(['agentConversationsV1']);const values=store.capture(key=>{read.push(key);return 'latest';});store.committed(values);}
 assert.equal(store.serialized,100);assert.equal(store.written,1);assert.equal(store.flushes,1);assert.deepEqual(new Set(read),new Set(['agentConversationsV1']));
});
test('a failed flush preserves intent and captures newer pending messages on retry',()=>{
 const store=new HistoryPartitions();store.mark(['requestOutbox']);const first=store.capture(()=>'{"pending":1}');store.mark(['sessionDraftsV1']);store.failed(first);
 const retry=store.capture(key=>key==='requestOutbox'?'{"pending":2}':'draft');assert.equal(retry.length,2);assert.equal(retry.find(x=>x.key==='requestOutbox').value,'{"pending":2}');store.committed(retry);assert.equal(store.hasDirty(),false);assert.equal(store.flushes,1);
});
test('serializer failures and edits during an in-flight flush remain dirty until a subsequent commit',()=>{
 const store=new HistoryPartitions();store.mark(['chatHistory']);assert.throws(()=>store.capture(()=>{throw Error('full');}));assert(store.hasDirty());
 const before=store.capture(()=> 'old');store.mark(['chatHistory']);store.committed(before);assert(store.hasDirty());const next=store.capture(()=> 'new');assert.equal(next.length,1);store.committed(next);assert.equal(store.characters,6);
});
