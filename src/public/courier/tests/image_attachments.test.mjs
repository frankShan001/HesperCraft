import test from 'node:test';
import assert from 'node:assert/strict';
import './ts-module-loader.mjs';
const {RequestOutbox}=await import('../entry/src/main/ets/model/RequestOutbox.ts');
const {ImageDrafts}=await import('../entry/src/main/ets/model/ImageDrafts.ts');
const image={id:'a'.repeat(32),mimeType:'image/jpeg',bytes:500,sha256:'b'.repeat(64)};
const draft={localId:'c'.repeat(32),uri:'file:///private/courier-chat-image-'+ 'c'.repeat(32)+'.jpg',mimeType:'image/jpeg',bytes:500,sha256:'b'.repeat(64)};
test('unconfirmed image requests retain the exact attachment identity across restart',()=>{
  const outbox=new RequestOutbox();outbox.create('request','分析图片','','','session','chat','',[image]);
  const restored=new RequestOutbox();restored.restore(outbox.serialize());assert.deepEqual(restored.pending.attachments,[image]);
  restored.restore(JSON.stringify({...outbox.pending,attachments:[{...image,bytes:99999999}]}));assert.equal(restored.pending,undefined);
});
test('image drafts stay in their own session and failed restore preserves prior drafts',()=>{
  const drafts=new ImageDrafts();drafts.set('a',[draft]);drafts.set('b',[]);assert.deepEqual(drafts.get('b'),[]);
  const restored=new ImageDrafts();assert(restored.restore(drafts.serialize()));assert.deepEqual(restored.get('a'),[draft]);
  assert.equal(restored.restore('{bad'),false);assert.deepEqual(restored.get('a'),[draft]);
});
