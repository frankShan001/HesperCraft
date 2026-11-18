import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LibraryCache } from '../entry/src/main/ets/model/LibraryCache.ts';
import { stripTypeScriptTypes } from 'node:module';
const workspace=new URL('../entry/src/main/ets/model/Workspace.ts',import.meta.url).href;
const source=fs.readFileSync(new URL('../entry/src/main/ets/model/LibraryModel.ts',import.meta.url),'utf8').replaceAll("'./Workspace'",JSON.stringify(workspace));
const {libraryAction,libraryBadge,visibleLibrary,addedLabel,libraryRenderKey,installedLabel,installationActionLoading}=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(source)).toString('base64'));
test('market actions use confirmed installation, pending stage and chosen source version',()=>{
 const app={status:'ready',library:{installation:{state:'absent'},pending:false,canOpen:false}};
 assert.equal(libraryAction(app,1),'查看');assert.equal(libraryAction(app,2),'安装');
 app.library.canInstall=true;assert.equal(libraryAction(app,1),'安装');delete app.library.canInstall;
 app.library.canOpen=true;app.library.installation.state='installed';app.library.sourceCommit='old';app.commit='new';
 assert.equal(libraryAction(app,1),'打开');assert.equal(libraryAction(app,2),'更新');
 app.library.pending=true;app.library.stage='building';assert.equal(libraryAction(app,2),'构建中');
 app.library.updateAvailable=true;app.library.updateKind='source';assert.equal(libraryBadge(app),'新源码');
});
test('replaced RPC state invalidates ArkUI cells while equivalent data retains identity',()=>{
 const before={appId:'app-one',status:'ready',library:{installation:{state:'installed'},canOpen:false,pending:false}};
 const copy=structuredClone(before);assert.equal(libraryRenderKey(before,0),libraryRenderKey(copy,0));
 copy.library.canOpen=true;assert.notEqual(libraryRenderKey(before,0),libraryRenderKey(copy,0));
 const checked=structuredClone(before);checked.library.installation.checkedAt='2026-11-09T13:00:00Z';
 assert.equal(libraryRenderKey(before,0),libraryRenderKey(checked,3));
});
test('my apps includes collected projects and confirmed local installs; dates never invented',()=>{
 const absent={status:'ready',library:{installation:{state:'absent'},pending:false,canOpen:false}};
 const pending={status:'draft',library:{installation:{state:'absent'},pending:true,canOpen:false}};
 const installed={library:{installation:{state:'installed'},pending:false,canOpen:true}};
 const collected={projectId:'repo/subproject',itemType:'project',isCollected:true,library:{installation:{state:'unknown'},canOpen:false}};
 assert.deepEqual(visibleLibrary([absent,pending,installed,collected],1),[installed,collected]);
 assert.deepEqual(visibleLibrary([installed,collected],1,'installed'),[installed]);
 assert.deepEqual(visibleLibrary([installed,collected],1,'collected'),[collected]);
 const unknown={appId:'known',lastKnownInstalled:true,library:{installation:{state:'unknown'},pending:false,canOpen:false}};
 assert.deepEqual(visibleLibrary([unknown],1),[unknown]);assert.deepEqual(visibleLibrary([unknown],1,'installed'),[]);
 assert.equal(libraryAction(unknown,1),'重试');
 assert.equal(libraryAction(collected,1),'重试');
 collected.library.canOpen=true; assert.equal(libraryAction(collected,2),'重试');
 const confirmedAbsent={...collected,library:{installation:{state:'absent'},canOpen:false}};
 assert.equal(libraryAction(confirmedAbsent,1),'安装');
 const other={...collected,projectId:'repo/other'}; assert.notEqual(libraryRenderKey(collected,0),libraryRenderKey(other,0));
 assert.equal(visibleLibrary([absent,pending],2).length,2);
 assert.equal(addedLabel({}),'添加时间未记录');assert.match(addedLabel({addedAt:'2026-11-08T03:12:00Z'}),/2026\/11\/08/);
});

test('inventory loading preserves confirmed content while unknown states wait and real task progress stays visible',()=>{
 const cached={isCollected:true,library:{installation:{state:'unknown'},pending:false,canOpen:false}};
 assert.equal(installationActionLoading(cached,true),true);
 assert.equal(installedLabel(cached,true),'已收藏');
 assert.equal(installationActionLoading(cached,false),false);
 assert.equal(libraryAction(cached,1),'重试');
 assert.equal(installedLabel(cached,false),'已收藏');
 const installed={library:{installation:{state:'installed',versionName:'1.2.0'},pending:false,canOpen:true}};
 assert.equal(installedLabel(installed,true),'已安装 · 1.2.0');
 assert.equal(installedLabel(installed,false),'已安装 · 1.2.0');
 assert.equal(libraryAction(installed,1),'打开');
 const building={...cached,library:{...cached.library,pending:true,stage:'building'}};
 assert.equal(installationActionLoading(building,true),false);
 assert.equal(installedLabel(building,true),'构建中');
 assert.equal(libraryAction(building,1),'构建中');
});


test('wire thumbnail references resolve from shared content after cache restoration',()=>{
 const cache=new LibraryCache();cache.setScope('wire-icons');
 const iconKey='a'.repeat(64),iconDataUri='data:image/png;base64,AAAA';
 cache.put('catalog.list',[{repository:'https://example.com/a',commit:'a'.repeat(40),iconKey,iconDataUri}], '');
 const restored=new LibraryCache();restored.setScope('wire-icons');restored.restore(cache.serialize());
 assert.deepEqual(restored.knownIconKeys(),[iconKey]);
 const result=restored.hydrate([{repository:'https://example.com/b',commit:'b'.repeat(40),iconKey}]);
 assert.equal(result[0].iconDataUri,iconDataUri);
 assert.equal(restored.hydrate([{repository:'https://example.com/c',commit:'c'.repeat(40),iconKey:'c'.repeat(64)}])[0].iconDataUri,undefined);
 restored.setScope('other-device');assert.deepEqual(restored.knownIconKeys(),[]);
});


test('all My Apps views prioritize installed updates without mutating cache or sorting unrelated pages',()=>{
  const normal={appId:'normal',isCollected:true,library:{installation:{state:'installed'},updateAvailable:false}};
  const absent={appId:'absent',isCollected:true,library:{installation:{state:'absent'},updateAvailable:true}};
  const unknown={appId:'unknown',isCollected:true,library:{installation:{state:'unknown'},updateAvailable:true}};
  const update={appId:'update',isCollected:true,library:{installation:{state:'installed'},updateAvailable:true,updateKind:'source'}};
  const second={...update,appId:'second',library:{...update.library,updateKind:'package'}};
  const items=[normal,absent,unknown,update,second];const original=items.slice();
  for(const filter of ['all','collected','installed'])assert.deepEqual(visibleLibrary(items,1,filter).slice(0,2),[update,second]);
  assert.deepEqual(visibleLibrary(items,1),[update,second,normal,absent,unknown]);
  assert.equal(visibleLibrary(items,2),items);assert.deepEqual(items,original);
});
