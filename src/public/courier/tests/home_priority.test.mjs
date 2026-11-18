import test from 'node:test';
import assert from 'node:assert/strict';
import { LibraryCache } from '../entry/src/main/ets/model/LibraryCache.ts';
test('restoring an older discovery snapshot discards the retired recent opens',()=>{
 const cache=new LibraryCache();cache.setScope('one');
 cache.restore(JSON.stringify({version:7,scope:'one',recent:[{appId:'old',at:Date.now()}],entries:[]}));
 assert.equal(Object.hasOwn(JSON.parse(cache.serialize()),'recent'),false);
});
