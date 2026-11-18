import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source=fs.readFileSync(new URL('../entry/src/main/ets/model/LibraryCache.ts',import.meta.url),'utf8');
const {LibraryCache}=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(source)).toString('base64'));
test('paged icon bodies are remembered before a list commits, independently of entity metadata',()=>{
 const c=new LibraryCache();c.setScope('node');const key='a'.repeat(64),icon='data:image/png;base64,NEW';
 assert.equal(c.learnIcons([{name:'Artwork-only row',iconKey:key,iconDataUri:icon}]),true);
 assert.equal(c.learnIcons([{name:'Artwork-only row',iconKey:key,iconDataUri:icon}]),false);
 assert.deepEqual(c.knownIconKeys(),[key]);assert.equal(c.get('apps.library'),undefined);
 assert.equal(c.hydrate([{id:'next-page',iconKey:key}])[0].iconDataUri,icon);
 const raw=c.serialize();assert.equal(raw.split(icon).length-1,1);
 const restored=new LibraryCache();restored.setScope('node');restored.restore(raw);
 assert.deepEqual(restored.knownIconKeys(),[key]);assert.equal(restored.hydrate([{iconKey:key}])[0].iconDataUri,icon);
 restored.setScope('another-node');assert.deepEqual(restored.knownIconKeys(),[]);
});
test('new list artwork replaces an old cached icon without losing detailed content or installation scope',()=>{
 const c=new LibraryCache();c.setScope('node');const a={appId:'app',iconKey:'a'.repeat(64),iconDataUri:'data:image/png;base64,OLD',details:{description:'retained'},library:{canOpen:true,installation:{state:'installed'}}};
 c.put('apps.library',[a],'');const b={appId:'app',iconKey:'b'.repeat(64),iconDataUri:'data:image/png;base64,NEW',library:{canOpen:false,installation:{state:'absent'}}};
 const row=c.hydrate([b])[0];assert.equal(row.iconKey,b.iconKey);assert.equal(row.iconDataUri,b.iconDataUri);assert.equal(row.library.canOpen,false);assert.deepEqual(row.details,a.details);
 c.put('apps.library',[row],'');const saved=c.get('apps.library').items[0];assert.equal(saved.iconKey,b.iconKey);assert.equal(saved.iconDataUri,b.iconDataUri);
 const restored=new LibraryCache();restored.setScope('node');restored.restore(c.serialize());assert.equal(restored.get('apps.library').items[0].iconDataUri,b.iconDataUri);
});
test('legacy icon/key pairings are displayed but revalidated once rather than advertised as trusted wire hits',()=>{
 const c=new LibraryCache();c.setScope('node');const item={appId:'app',iconKey:'a'.repeat(64),iconDataUri:'courier-icon:0'};
 c.restore(JSON.stringify({version:6,scope:'node',entries:[{op:'apps.library',items:[item],cursor:'',at:Date.now()}],content:[item],icons:[{id:'courier-icon:0',value:'data:image/png;base64,OLD'}]}));
 assert.deepEqual(c.knownIconKeys(),[]);assert.equal(c.get('apps.library').items[0].iconDataUri,'data:image/png;base64,OLD');
 c.hydrate([{appId:'app',iconKey:'b'.repeat(64),iconDataUri:'data:image/png;base64,NEW'}]);assert.deepEqual(c.knownIconKeys(),['b'.repeat(64)]);
});
test('the independent icon table stays within budget and never serializes a shared body twice',()=>{
 const c=new LibraryCache();c.setScope('node');const body='data:image/png;base64,'+'X'.repeat(40000);
 for(let n=0;n<100;n++)c.learnIcons([{iconKey:n.toString(16).padStart(64,'0'),iconDataUri:body+n}]);
 assert(c.knownIconKeys().length<48);const saved=JSON.parse(c.serialize());assert(saved.icons.reduce((n,i)=>n+i.value.length,0)<=1024*1024);
 assert.equal(new Set(saved.icons.map(i=>i.value)).size,saved.icons.length);
});
test('detail artwork is shared by source version across all views and restart, never installation authority',()=>{
 const cache=new LibraryCache();cache.setScope('owner-node');
 const base={id:'center',repository:'https://gitcode.com/team/repo.git',commit:'a'.repeat(40),subPath:'app',name:'App',library:{canOpen:false,installation:{state:'absent'}}};
 for(const op of ['catalog.list','catalog.home','apps.library'])cache.put(op,[base],'','games');
 cache.mergeDetails({...base,id:'different-local-id',presentation:{repository:base.repository,commit:base.commit,iconDataUri:'new-icon',features:['verified']},library:{canOpen:true,installation:{state:'installed'}}});
 for(const op of ['catalog.list','catalog.home','apps.library']){const item=cache.get(op,'games').items[0];assert.equal(item.iconDataUri,'new-icon');assert.equal(item.library.installation.state,'absent');assert.equal(item.library.canOpen,false);}
 cache.put('catalog.home',[base],'','games');assert.equal(cache.get('catalog.home','games').items[0].iconDataUri,'new-icon');
 assert.equal(cache.hydrate([{...base,commit:'b'.repeat(40)}])[0].iconDataUri,undefined);
 assert.equal(cache.hydrate([{...base,subPath:'other'}])[0].iconDataUri,undefined);
 const restored=new LibraryCache();restored.setScope('owner-node');restored.restore(cache.serialize());assert.equal(restored.get('catalog.home','games').items[0].iconDataUri,'new-icon');restored.setScope('another-owner');assert.equal(restored.hydrate([base])[0].iconDataUri,undefined);
});
test('legacy detail snapshots hydrate home cards immediately after upgrade',()=>{
 const c=new LibraryCache();c.setScope('owner');const item={id:'app',repository:'https://gitcode.com/team/repo',commit:'a'.repeat(40),subPath:''};
 c.put('catalog.home',[item],'','games');c.put('catalog.get',[{...item,presentation:{iconDataUri:'existing-detail-icon'}}],'','app|'+item.commit);
 const saved={version:3,scope:'owner',entries:[{op:'catalog.home',key:'games',items:[item],cursor:'',at:Date.now()},
  {op:'catalog.get',key:'app|'+item.commit,items:[{...item,presentation:{iconDataUri:'existing-detail-icon'}}],cursor:'',at:Date.now()}]};
 const restored=new LibraryCache();restored.setScope('owner');restored.restore(JSON.stringify(saved));assert.equal(restored.get('catalog.home','games').items[0].iconDataUri,'existing-detail-icon');
});

test('one icon body and one fixed-version detail survive many views, revisions and restart',()=>{
 const c=new LibraryCache();c.setScope('owner-phone');
 const icon='data:image/png;base64,'+'ABCDEFGH'.repeat(2000),details={description:'LONG_DESCRIPTION_'+ 'x'.repeat(3000)};
 const a={id:'a',repository:'https://gitcode.com/team/a',commit:'a'.repeat(40),iconDataUri:icon,presentation:{iconDataUri:icon},details};
 const b={...a,id:'b',repository:'https://gitcode.com/team/b'};
 for(const op of ['catalog.list','catalog.home','apps.library','catalog.get'])c.put(op,[a,b],'','view');
 const raw=c.serialize(),saved=JSON.parse(raw);
 assert.equal(saved.version,7);assert.equal(saved.icons.length,1);assert.equal(raw.split(icon).length-1,1);
 assert.equal(raw.split('LONG_DESCRIPTION_').length-1,2);
 const restored=new LibraryCache();restored.setScope('owner-phone');restored.restore(raw);
 for(const op of ['catalog.list','catalog.home','apps.library','catalog.get']){
  const items=restored.get(op,'view').items;assert.equal(items[0].iconDataUri,icon);assert.equal(items[1].iconDataUri,icon);assert.deepEqual(items[0].details,details);
 }
 assert.equal(restored.get('catalog.list','view').at,c.get('catalog.list','view').at);
});

test('fresh installation facts update other views of this device, reject older replies and lose authority after restart',()=>{
 const c=new LibraryCache();c.setScope('owner-device');const now=Date.now();
 const base={appId:'app',library:{appId:'app',installation:{state:'unknown'},canOpen:false,pending:false}};
 c.put('apps.library',[base],'');c.put('catalog.list',[base],'');
 c.mergeDetails({...base,library:{...base.library,installation:{state:'installed',checkedAt:new Date(now).toISOString()},canOpen:true}});
 assert.equal(c.get('catalog.list').items[0].library.installation.state,'installed');
 c.mergeDetails({...base,library:{...base.library,installation:{state:'absent',checkedAt:new Date(now-1000).toISOString()}}});
 assert.equal(c.get('apps.library').items[0].library.canOpen,true);
 c.put('catalog.home',[{...base,library:{...base.library,pending:true}}],'');assert.equal(c.get('catalog.home').items[0].library.canOpen,false);
 const restored=new LibraryCache();restored.setScope('owner-device');restored.restore(c.serialize());assert.equal(restored.get('apps.library').items[0].library.canOpen,false);
 c.setScope('owner-other-device');assert.equal(c.hydrate([base])[0].library.installation.state,'unknown');
});
test('cached lists survive restart, stay separate across pages, and never cross owner/node scopes',()=>{
 const first=new LibraryCache();first.setScope('node-one:owner:phone');
 first.put('apps.installed',[{name:'Installed'}],'');first.put('projects.list',[{name:'Saved'}],'next');first.put('catalog.list',[],'');
 const restored=new LibraryCache();restored.setScope('node-one:owner:phone');restored.restore(first.serialize());
 assert.equal(restored.get('apps.installed').items[0].name,'Installed');assert.equal(restored.get('projects.list').cursor,'next');
 assert.deepEqual(restored.get('catalog.list').items,[]);
 restored.setScope('different-owner');assert.equal(restored.get('projects.list'),undefined);
 restored.restore(first.serialize());assert.equal(restored.get('projects.list'),undefined);
});
test('unreadable cache is optional and cannot replace active in-memory lists',()=>{
 const cache=new LibraryCache();cache.setScope('node');cache.put('projects.list',[{name:'Kept'}],'');
 cache.restore('broken');assert.equal(cache.get('projects.list').items[0].name,'Kept');
 cache.restore(JSON.stringify({version:5,scope:'node',content:[],entries:[{op:'projects.list',items:[{name:'Bad',library:{}}],cursor:'',at:Date.now()}]}));
 assert.equal(cache.get('projects.list').items[0].name,'Kept');
 cache.put('sessions.list',[{name:'Private chat'}],'');assert.equal(cache.get('sessions.list'),undefined);
});

test('the combined library has its own snapshot rather than reusing the old installed-only cache',()=>{
 const cache=new LibraryCache();cache.setScope('node');
 cache.put('apps.installed',[{name:'Old install'}],'');
 cache.put('apps.library',[{name:'Favorite',itemType:'project',isCollected:true}],'20');
 const restored=new LibraryCache();restored.setScope('node');restored.restore(cache.serialize());
 assert.equal(restored.get('apps.library').items[0].isCollected,true);
 assert.equal(restored.get('apps.library').cursor,'20');
 assert.equal(restored.get('apps.installed').items[0].name,'Old install');
});

test('category, search and developer snapshots stay independent and expire without confusing installation facts',()=>{
 const c=new LibraryCache();c.setScope('node-owner-phone');
 const installed={id:'a',name:'Game',library:{installation:{state:'installed'},canOpen:true,pending:false,updateAvailable:false}};
 c.put('catalog.list',[installed],'20','games');c.put('catalog.list',[{id:'b'}],'','search:calendar');
 c.put('catalog.home',[installed],'','games');assert.equal(c.fresh('catalog.list','games'),true);
 const copy=c.get('catalog.list','games');copy.items[0].name='changed';assert.equal(c.get('catalog.list','games').items[0].name,'Game');
 const restored=new LibraryCache();restored.setScope('node-owner-phone');restored.restore(c.serialize());
 assert.equal(restored.get('catalog.list','games').items[0].library.canOpen,false);
 assert.equal(restored.get('catalog.list','games').items[0].library.installation.state,'unknown');
 assert.equal(restored.get('catalog.list','games').items[0].lastKnownInstalled,true);
 assert.equal(restored.fresh('catalog.list','games'),false);assert.equal(restored.get('catalog.list','search:calendar').items[0].id,'b');
 c.invalidate('catalog.list');assert.equal(c.fresh('catalog.list','games'),false);assert.equal(c.fresh('catalog.home','games'),true);
 assert.equal(c.get('catalog.list','games').readAt,copy.readAt);
 assert.equal(restored.get('catalog.list','games').readAt,copy.readAt);
 const data=JSON.parse(c.serialize());data.entries.forEach(e=>e.at=Date.now()-8*86400000);
 restored.restore(JSON.stringify(data));assert.equal(restored.get('catalog.list','games'),undefined);
});
