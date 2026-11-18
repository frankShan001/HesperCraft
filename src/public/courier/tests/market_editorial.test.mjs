import test from 'node:test';
import assert from 'node:assert/strict';
import {developerOf, previewRow, projectContent, marketDate, otherDeveloperApps} from '../entry/src/main/ets/model/MarketEditorial.ts';
import {WorkspaceModel} from '../entry/src/main/ets/model/Workspace.ts';

test('developer identity comes from the source namespace, including installed source references',()=>{
  const d=developerOf({sourceRef:{id:'source',repository:'https://gitcode.com/harmony-practice-center/sample',commit:'a'.repeat(40),subPath:''}});
  assert.equal(d.id,'https://gitcode.com/harmony-practice-center');assert.equal(d.name,'鸿蒙开发实践中心');
  assert.equal(developerOf({repository:'https://evil.example/team/repo'}).id,'');
});
test('category preview only adds complete rows and does not invent applications',()=>{
  const rows=Array.from({length:8},(_,i)=>({id:String(i)}));
  assert.equal(previewRow(rows).length,6);assert.equal(previewRow(rows.slice(0,5)).length,3);
  assert.equal(previewRow(rows.slice(0,2)).length,2);assert.equal(rows.length,8);
});
test('switching developer invalidates a delayed page from the previous developer',()=>{
  const model=new WorkspaceModel();model.request('catalog.list',{developer:'https://gitcode.com/a'});
  const old=model.request('catalog.list',{developer:'https://gitcode.com/a',cursor:'old'});
  model.request('catalog.list',{developer:'https://gitcode.com/b'});
  assert.equal(model.accept({version:1,requestId:old,op:'catalog.list',ok:true}),false);
});
test('bad cached project content falls back without fabricating release dates',()=>{
  assert.equal(projectContent('{bad').title,'长庚开物');assert.equal(marketDate(undefined),'暂未提供');
});
test('more applications excludes the selected source but preserves another application in the same repository',()=>{
  const repository='https://gitcode.com/team/monorepo';
  const items=[{id:'a',repository,subPath:'app-a'},{id:'b',repository,subPath:'app-b'}];
  assert.deepEqual(otherDeveloperApps(items,{sourceRef:{id:'local',repository,commit:'a'.repeat(40),subPath:'app-a'}}).map(x=>x.id),['b']);
  assert.deepEqual(otherDeveloperApps(items,items[1]).map(x=>x.id),['a']);
});
