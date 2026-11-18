import test from 'node:test';
import assert from 'node:assert/strict';
import {compatibleCourierVersion,courierUpdateMessage,validInstallIdentity,validStoredPackage,canInstallPackage,rememberRemovedPackage,skipRemovedPackage,installPackageRenderKey,retainExistingDownload,savedFileTime,selectClientUpdate,newestPackages,packageVersionStatus,oldInstalledPackages,downloadedPackageBytes} from '../entry/src/main/ets/model/InstallPackage.ts';

const descriptor={packageId:'a'.repeat(64),taskId:'d63198e6-8454-49c8-a7a8-8d8931b4718a',appId:'app-1',name:'示例应用',
  bundleName:'com.example.app',versionName:'1.0.1',versionCode:1000001,url:'https://node.example/console/api/v1/packages/x/content',
  sha256:'b'.repeat(64),bytes:1234,token:'c'.repeat(64),expiresAt:2000000000000};

test('package history shows recent downloads first and preserves the stored order',()=>{
 const older={fileSavedAt:10},latest={downloadedAt:30,createdAt:1},active={createdAt:25},undated={};
 const stored=[undated,older,latest,active];
 assert.deepEqual(newestPackages(stored),[latest,active,older,undated]);
 assert.deepEqual(stored,[undated,older,latest,active]);
});

test('a changed release cannot leave an older cached update selected',()=>{
 const old={...descriptor,purpose:'courier-update',versionCode:12,state:'verified'};
 const next={...old,versionCode:13,sha256:'d'.repeat(64)};
 assert.equal(selectClientUpdate([old],descriptor.bundleName,11,13,next.sha256),undefined);
 assert.equal(selectClientUpdate([old,next],descriptor.bundleName,11,13,next.sha256),next);
 assert.equal(selectClientUpdate([next],descriptor.bundleName,11,13,'e'.repeat(64)),undefined);
 assert.equal(selectClientUpdate([old,next],descriptor.bundleName,11),next);
});

test('download identity rejects invalid digests, versions and size',()=>{
  assert.equal(validInstallIdentity(descriptor),true);
  assert.equal(validInstallIdentity({...descriptor,purpose:'courier-update'}),true);
  assert.equal(validInstallIdentity({...descriptor,purpose:'unknown'}),false);
  for(const invalid of [{...descriptor,packageId:'../bad'}, {...descriptor,token:'bad'},
    {...descriptor,bytes:0},{...descriptor,versionCode:1.5},{...descriptor,taskId:'bad'}])
    assert.equal(validInstallIdentity(invalid),false);
});

test('package rows refresh for progress and result, while polling never retries failure',()=>{
  const item={...descriptor,nodeOrigin:'https://node.example',requestId:'123',received:0,state:'failed',errorCode:'E_DOWNLOAD_FAILED',relativePath:'install-packages/'+descriptor.packageId+'.hap'};
  const completed={...item,state:'verified',received:item.bytes,errorCode:''};
  assert.notEqual(installPackageRenderKey(item),installPackageRenderKey(completed));
  assert.notEqual(installPackageRenderKey(completed),installPackageRenderKey({...completed,installed:true}));
  assert.notEqual(installPackageRenderKey(completed),installPackageRenderKey({...completed,downloadedAt:1700000000123}));
  assert.notEqual(installPackageRenderKey(completed),installPackageRenderKey({...completed,fileSavedAt:1700000000000}));
  assert.equal(retainExistingDownload(item,false,Date.now()),true);
  assert.equal(retainExistingDownload(item,true,Date.now()),false);
  const active={...item,state:'downloading',expiresAt:100};
  assert.equal(retainExistingDownload(active,false,200),true);
  assert.equal(retainExistingDownload(active,true,200),false);
  assert.equal(retainExistingDownload({...active,expiresAt:300},true,200),true);
});

test('deleted package IDs suppress automatic retries but allow explicit downloads',()=>{
  const ids=Array.from({length:1000},(_,i)=>i.toString(16).padStart(64,'0'));
  const remembered=rememberRemovedPackage(ids,'f'.repeat(64));
  assert.equal(remembered.length,1000);assert.equal(remembered.includes(ids[0]),false);
  assert.equal(skipRemovedPackage(remembered,'f'.repeat(64),false),true);
  assert.equal(skipRemovedPackage(remembered,'f'.repeat(64),true),false);
  assert.equal(rememberRemovedPackage(remembered,'f'.repeat(64)).length,1000);
});

test('persisted package metadata is bounded and does not need token or URL',()=>{
  const {token,url,...data}=descriptor;
  const item={...data,nodeOrigin:'https://node.example',requestId:'123',received:12,state:'downloading',
    errorCode:'',relativePath:'install-packages/'+descriptor.packageId+'.hap'};
  assert.equal(validStoredPackage(item),true);
  assert.equal(validStoredPackage({...item,purpose:'courier-update'}),true);
  assert.equal(validStoredPackage({...item,purpose:'unknown'}),false);
  assert.equal(validStoredPackage({...item,relativePath:'../other.hap'}),false);
  assert.equal(validStoredPackage({...item,received:9999}),false);
  assert.equal(validStoredPackage({...item,errorCode:'secret text'}),false);
  assert.equal(validStoredPackage({...item,installed:'yes'}),false);
  assert.equal(validStoredPackage({...item,installed:true}),true);
  assert.equal(validStoredPackage({...item,createdAt:1700000000000,downloadedAt:1700000000123,fileSavedAt:1700000000000}),true);
  for(const value of [null,0,-1,1.5,'1700000000000'])assert.equal(validStoredPackage({...item,downloadedAt:value}),false);
  assert.equal(canInstallPackage({...item,state:'verified'}),true);
  assert.equal(canInstallPackage({...item,state:'verified',installed:true}),false);
  assert.equal(canInstallPackage({...item,state:'failed',installed:false}),false);
});

test('file mtime in seconds is converted to milliseconds without inventing a time',()=>{
  assert.equal(savedFileTime(1700000000),1700000000000);
  assert.equal(savedFileTime(0),undefined);
  assert.equal(savedFileTime(Number.NaN),undefined);
});


test('cleanup keeps current Courier, two installed versions, and incomplete/uninstalled downloads',()=>{
 const rows=[1,2,3,4].map(versionCode=>({...descriptor,packageId:String(versionCode),bundleName:'com.courier',versionCode,installed:true,state:'verified',received:1234}));
 const pending={...rows[0],packageId:'pending',installed:false},active={...rows[0],packageId:'active',state:'downloading'};
 const all=[...rows,pending,active];
 assert.deepEqual(oldInstalledPackages(all,'com.courier',1).map(x=>x.packageId),['2']);
 assert.equal(packageVersionStatus(rows[0],'com.courier',1),'当前使用');
 assert.equal(packageVersionStatus(rows[0],'com.courier',4),'曾安装 · 已有新版本');
 assert.equal(packageVersionStatus(rows[0],'other',4),'曾安装');
 assert.equal(downloadedPackageBytes([{received:2000,bytes:1234},{received:1,bytes:1234}]),1235);
});

test('Courier version policy rolls patch and minor at eleven',async()=>{
 const {createRequire}=await import('node:module'),require=createRequire(import.meta.url);
 const {validVersionName,nextVersionName}=require('../scripts/package-gate.cjs');
 assert(validVersionName('2.1.0'));assert(!validVersionName('2.12.0'));assert(!validVersionName('2.1.12'));
 assert.equal(nextVersionName('2.1.10'),'2.1.11');assert.equal(nextVersionName('2.1.11'),'2.2.0');
 assert.equal(nextVersionName('2.11.11'),'3.0.0');
});

test('obsolete verified Courier downloads cannot be installed; other applications remain independent',()=>{
 const item={...descriptor,purpose:'courier-update',state:'verified',installed:false};
 assert.equal(canInstallPackage(item,item.bundleName,item.versionCode+1),false);
 assert.equal(canInstallPackage(item,item.bundleName,item.versionCode),false);
 assert.equal(canInstallPackage(item,item.bundleName,item.versionCode-1),true);
 assert.equal(canInstallPackage({...item,purpose:'application'},item.bundleName,item.versionCode+1),true);
});

test('install admission and acknowledgements belong to the same user request',async()=>{
 const {readFileSync}=await import('node:fs');
 const {stripTypeScriptTypes}=await import('node:module');
 const src=readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
 const method=(start,end)=>src.slice(src.indexOf(start),src.indexOf(end,src.indexOf(start)+start.length));
 const fragment=method('  private async packageAction(','  private openTaskPackage(')+
   method('  private finishPackageInstall(','  private async receivePackage(')+
   'accept(channel,result){'+method("    if (channel === 'package-install')","    if (channel === 'packages' || channel === 'packages-manual')")+'}';
 const Screen=Function('return ('+stripTypeScriptTypes('class Screen {'+fragment+'}')+')')();
 const screen=new Screen();
 const calls=[],errors=[];let release;
 const gate=new Promise(resolve=>{release=resolve;});
 Object.assign(screen,{packageInstallGeneration:0,packageAckTimer:-1,foremanReady:true,toast:m=>errors.push(m),
   installPackages:{verifyForInstall:async id=>{await gate;return {...descriptor,packageId:id};}},
   requestWorkspace:(op,args)=>{calls.push([op,args.packageId]);return 'req-'+calls.length;},
   workspace:{parse:JSON.parse}});
 const accept=(op,requestId,data,ok=true)=>screen.accept('package-install',{op,requestId,ok,data:JSON.stringify(data)});
 const first=screen.packageAction('install','first');
 await screen.packageAction('install','second');assert.equal(screen.packageInstallPending,'first');
 release();await first;
 accept('packages.ready','old',{ready:true,packageId:'first'});assert.equal(calls.length,1);
 accept('packages.ready','req-1',{ready:true,packageId:'first',taskId:'task'});
 assert.deepEqual(calls,[['packages.ready','first'],['packages.install','first']]);
 accept('packages.install','old',{},false);assert.equal(screen.packageInstallPending,'first');
 accept('packages.install','req-2',{});assert.equal(screen.packageInstallPending,'');
 await screen.packageAction('install','second');
 accept('packages.ready','req-3',{ready:true,packageId:'first',taskId:'task'});
 assert.equal(screen.packageInstallPending,'');assert.equal(calls.length,3);
 screen.installPackages.verifyForInstall=async()=>{throw Error('verify');};
 await screen.packageAction('install','bad');assert.equal(screen.packageInstallPending,'');
});

test('fork packages preserve the lineage policy even when the official build code is larger',()=>{
 assert.equal(compatibleCourierVersion('2.3.0.99','2.3.1'),false);
 assert.equal(compatibleCourierVersion('2.3.0.99','2.3.1.1'),true);
 assert.equal(compatibleCourierVersion('2.3.0.10','2.3.0.9'),false);
 assert.equal(compatibleCourierVersion('3.0.0','2.3.1.1'),true);

});

test('the update page describes the action available on this phone',()=>{
 const message=(official,workspace,target='',installed='2.2.5')=>
   courierUpdateMessage(installed,official,'2.3.1',workspace,target);
 assert.equal(message('unpublished','verified'),'暂无可安装的更新');
 assert.equal(message('newer','available','2.3.1'),'可更新到 2.3.1');
 assert.match(message('newer','verified'),/安装包尚未就绪/);
 assert.match(message('newer','verified','','2.3.0.9'),/保留你的定制/);
 assert.match(message('unpublished','unavailable'),/重试/);
 assert.match(message('unavailable','available'),/检查失败/);
 assert.match(message('current','failed'),/失败/);
 assert.match(message('current','dispatched'),/确认安装结果/);
});
