import test from 'node:test';
import assert from 'node:assert/strict';
import {PreviewGeometry} from '../entry/src/main/ets/model/MarketEditorial.ts';
import {ExperienceMetrics} from '../entry/src/main/ets/model/ExperienceMetrics.ts';
import {AgentConversation} from '../entry/src/main/ets/model/AgentConversation.ts';
test('preview geometry shares exact proportions and retains a bounded cache across reopening',()=>{
 const a=new PreviewGeometry();assert(a.learn('https://example.com/a.png',1200,400));assert.deepEqual(a.box('https://example.com/a.png'),{width:280,height:280/3});
 assert.equal(a.learn('bad',0,0),false);const b=new PreviewGeometry();b.restore(a.serialize());assert.deepEqual(b.box('https://example.com/a.png'),a.box('https://example.com/a.png'));
 for(let i=0;i<200;i++)a.learn('image-'+i,900,1800);assert.equal(JSON.parse(a.serialize()).length,128);
});
test('phase percentiles retain bounded anonymous samples and separate failures',()=>{
 const m=new ExperienceMetrics();for(let i=1;i<=100;i++)m.record('apps.library','roundtrip',i);m.record('apps.library','roundtrip',500,false);
 assert(m.summary()[0].includes('P50/P95/P99 50/95/99 ms'));assert(m.summary()[0].includes('失败 1'));
 m.record('secret/identifier','roundtrip',1);assert.equal(m.summary().length,1);
 for(let i=0;i<1000;i++)m.record('apps.library','roundtrip',1);assert(m.summary()[0].includes('n=512'));
});
test('long streaming replies split without discarding text and inactive sessions remain bounded',()=>{
 const m=new AgentConversation();m.apply({sessionId:'stream',nextSeq:20,running:false,events:Array.from({length:20},(_,i)=>({seq:i+1,type:'message',requestId:'same',text:'x'.repeat(4000),at:''}))});
 const items=m.session('stream').items;assert(items.length>1);assert(items.every(x=>x.text.length<=16000));assert.equal(items.map(x=>x.text).join('').length,80000);
 for(let i=0;i<100;i++)m.apply({sessionId:'s'+i,nextSeq:50,running:false,events:Array.from({length:50},(_,n)=>({seq:n+1,type:'user',requestId:'r'+n,text:'x'.repeat(4000),at:''}))});
 assert(m.sessions.length<=64);assert(m.sessions.reduce((n,s)=>n+s.items.reduce((v,i)=>v+i.text.length,0),0)<=2*1024*1024);
 assert.equal(m.session('s99').cursor,50);assert(m.session('s99').firstSeq>=1);
});
