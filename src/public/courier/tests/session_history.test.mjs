import test from 'node:test';
import assert from 'node:assert/strict';
import './ts-module-loader.mjs';
const { SessionHistory } = await import('../entry/src/main/ets/model/SessionHistory.ts');

function item(n, session='a') {
  return {taskId:'task-'+n,requestId:'request-'+n,seq:n,serverSeq:n,state:'succeeded',stage:'succeeded',
    createdAt:'2026-11-05T00:00:00Z',user:{role:'user',content:'user-'+n},
    assistant:{role:'assistant',preview:'reply-'+n,summaryTruncated:false}};
}
function live(n, role='user') {
  return {id:'id-'+n+'-'+role,requestId:'request-'+n,role,text:'live-'+n,time:'08:00',status:'sent',revision:0,sessionId:'a'};
}

test('older pages remain visible beyond the 60-message live cache',()=>{
  const h=new SessionHistory();
  const recent=Array.from({length:60},(_,i)=>live(100-i));
  const generation=h.reset('a',recent);
  assert.equal(h.accept('a',generation,[item(100),item(99)],99,true,false),true);
  assert.equal(h.accept('a',generation,[item(98),item(97)],97,true,true),true);
  assert.equal(h.accept('a',generation,[item(96),item(95)],95,false,true),true);
  const rows=h.render([],[]);
  assert.deepEqual(rows.filter(x=>x.role==='user').map(x=>x.text),['user-95','user-96','user-97','user-98','user-99','user-100']);
});

test('four real pages render eighty turns independently of a trimmed live cache',()=>{
  const h=new SessionHistory();
  const recent=Array.from({length:60},(_,i)=>live(80-i));
  const generation=h.reset('a',recent);
  for(let page=0;page<4;page++) {
    const batch=Array.from({length:20},(_,index)=>item(80-page*20-index));
    assert.equal(h.accept('a',generation,batch,batch.at(-1).seq,page<3,page>0),true);
  }
  const rows=h.render(recent,[]);
  assert.equal(rows.length,160);
  assert.equal(rows[0].requestId,'request-1');
  assert.equal(rows.at(-1).requestId,'request-80');
  assert.equal(new Set(rows.map(row=>row.requestId+':'+row.role)).size,160);
});

test('delayed page from a former selection cannot replace the current session',()=>{
  const h=new SessionHistory(); const old=h.reset('a',[]); h.reset('b',[]); const current=h.reset('a',[]);
  assert.equal(h.accept('a',old,[item(1)],1,false,false),false);
  assert.equal(h.accept('b',current,[item(1)],1,false,false),false);
  assert.equal(h.accept('a',current,[item(1)],1,false,false),true);
  assert.equal(h.accept('a',current,[item(2)],2,true,true),false);
});

test('live rows replace matching history by role without duplicating the turn',()=>{
  const h=new SessionHistory(), generation=h.reset('a',[live(2)]);
  assert.equal(h.accept('a',generation,[item(2),item(1)],1,false,false),true);
  const reply={...live(2,'assistant'),serverSeq:2,status:'received'};
  const rows=h.render([live(2),reply,live(3)],[]);
  assert.equal(rows.filter(x=>x.requestId==='request-2').length,2);
  assert.equal(rows.find(x=>x.requestId==='request-2'&&x.role==='user').text,'live-2');
  assert.equal(rows.at(-1).requestId,'request-3');
});

test('full user and reply content update only a known task in the active window',()=>{
  const h=new SessionHistory(), generation=h.reset('a',[]);
  const entry=item(1); entry.user.contentTruncated=true; entry.assistant.summaryTruncated=true;
  h.accept('a',generation,[entry],1,false,false);
  assert.equal(h.applyFull('other','user','bad'),false);
  assert.equal(h.applyFull('task-1','user','complete request'),true);
  assert.equal(h.applyFull('task-1','assistant','complete reply'),true);
  assert.deepEqual(h.render([],[]).map(x=>x.text),['complete request','complete reply']);
  h.reset('b',[]);
  assert.equal(h.applyFull('task-1','user','stale'),false);
});

test('old cached application tasks do not turn into conversation rows',()=>{
  const h=new SessionHistory(),generation=h.reset('a',[]);
  h.accept('a',generation,[item(1)],1,false,false);
  const business={...live(2),kind:'create'};
  assert.equal(h.render([business],[]).some(row=>row.requestId==='request-2'),false);
  h.reset('a',[business]);
  assert.equal(h.render([business],[]).length,0);
});

test('history window bounds rendered pages while continuing toward older turns',()=>{
  const h=new SessionHistory(),generation=h.reset('a',[]);
  for(let page=0;page<6;page++) {
    const batch=Array.from({length:20},(_,index)=>item(120-page*20-index));
    assert.equal(h.accept('a',generation,batch,batch.at(-1).seq,page<5,page>0),true);
  }
  const rows=h.render([],[]);
  assert.equal(h.windowShifted,true);
  assert.equal(rows.length,200);
  assert.equal(rows[0].requestId,'request-1');
  assert.equal(rows.at(-1).requestId,'request-100');
});
