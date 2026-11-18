import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';

const sdk={};globalThis.cleanupSdk=sdk;
registerHooks({resolve(name,context,next){
 if(name.startsWith('@kit.'))return {url:'cleanup-sdk:'+name,shortCircuit:true};
 return next(name,context);
},load(url,context,next){
 if(url.startsWith('cleanup-sdk:'))return {format:'module',source:'export const BusinessError=Error; export const common={}; export const request=globalThis.cleanupSdk.request; export const fileIo=globalThis.cleanupSdk.fileIo; export const hash={}; export const preferences=globalThis.cleanupSdk.preferences; export const url={URL:{parseURL:v=>new URL(v)}};',shortCircuit:true};
 if(url.endsWith('/InstallPackageService.ets'))return {format:'module',source:stripTypeScriptTypes(fs.readFileSync(new URL(url),'utf8'),{mode:'transform'}),shortCircuit:true};
 return next(url,context);
}});
const disk=new Map(),store=new Map();let removes=0,flushes=0,failFlush=0;
const folder='/sandbox/install-packages';
sdk.fileIo={accessSync:p=>p===folder||disk.has(p),lstatSync:p=>({isDirectory:()=>p===folder,isFile:()=>disk.has(p),isSymbolicLink:()=>disk.get(p)?.link===true,size:disk.get(p)?.bytes||0}),unlinkSync:p=>disk.delete(p),mkdirSync:()=>{}};
sdk.request={agent:{State:{INITIALIZED:0},remove:async()=>{removes++;throw {code:13400003};},getTask:async()=>{throw {code:13400003};}}};
sdk.preferences={getPreferences:async()=>({get:async(k,fallback)=>store.get(k)??fallback,put:async(k,v)=>store.set(k,v),flush:async()=>{flushes++;if(flushes===failFlush)throw Error('disk full');}})};
const {InstallPackageService}=await import('../entry/src/main/ets/service/InstallPackageService.ets');
const item=(n,state='verified')=>({packageId:String(n).padStart(64,'a'),taskId:'d63198e6-8454-49c8-a7a8-8d8931b4718a',appId:'a',name:'App',bundleName:'com.example.app',versionName:'1.0.1',versionCode:n,sha256:'b'.repeat(64),bytes:1234,nodeOrigin:'https://node.example',requestId:'task'+n,expiresAt:2000000000000,received:1234,state,errorCode:'',relativePath:'install-packages/'+String(n).padStart(64,'a')+'.hap',installed:true});
async function setup(items){disk.clear();store.clear();removes=0;flushes=0;failFlush=0;for(const v of items)disk.set('/sandbox/'+v.relativePath,{bytes:v.bytes});store.set('itemsV1',JSON.stringify(items));const service=new InstallPackageService();await service.initialize({filesDir:'/sandbox'},'https://node.example');return service;}

test('completed artifacts clean locally when OS task history service is unavailable',async()=>{
 const v=item(1),s=await setup([v]);const bytes=await s.remove(v.packageId);
 assert.equal(bytes,1234);assert.equal(removes,0);assert.equal(disk.size,0);assert.equal(s.list().length,0);assert(JSON.parse(store.get('removedV1')).includes(v.packageId));
});
test('an active task is preserved if the system cannot confirm it stopped',async()=>{
 const v=item(2,'downloading'),s=await setup([v]);await assert.rejects(s.remove(v.packageId),{message:'E_DOWNLOAD_TASK_SERVICE'});
 assert.equal(removes,1);assert.equal(disk.size,1);assert.equal(s.list().length,1);assert.deepEqual(JSON.parse(store.get('removedV1')),[]);
});
test('concurrent callers serialize removal and cannot resurrect earlier snapshots',async()=>{
 const items=[item(3),item(4),item(5)],s=await setup(items);assert.deepEqual(await Promise.all(items.map(v=>s.remove(v.packageId))),[1234,1234,1234]);
 assert.equal(disk.size,0);assert.deepEqual(JSON.parse(store.get('itemsV1')),[]);assert.equal(new Set(JSON.parse(store.get('removedV1'))).size,3);
});
test('a durable deletion intent repairs metadata after unlink and a failed final flush',async()=>{
 const v=item(6),s=await setup([v]);failFlush=flushes+2;await assert.rejects(s.remove(v.packageId),{message:'E_DOWNLOAD_STATE'});assert.equal(disk.size,0);
 // Emulate old metadata surviving the flush; the deletion tombstone was already committed.
 store.set('itemsV1',JSON.stringify([v]));failFlush=0;const restarted=new InstallPackageService();await restarted.initialize({filesDir:'/sandbox'},'https://node.example');assert.equal(restarted.list().length,0);
});
test('failure before deleting bytes and unexpected links preserve the artifact',async()=>{
 const v=item(7),s=await setup([v]);failFlush=flushes+1;await assert.rejects(s.remove(v.packageId),{message:'E_DOWNLOAD_STATE'});assert.equal(disk.size,1);
 failFlush=0;disk.get('/sandbox/'+v.relativePath).link=true;await assert.rejects(s.remove(v.packageId),{message:'E_DOWNLOAD_PATH'});assert.equal(disk.size,1);
});
test('queued removal cannot cross a node switch',async()=>{
 const v=item(8),s=await setup([v]);const pending=s.remove(v.packageId);s.setNodeApiBase('https://another.example');await assert.rejects(pending,{message:'E_DOWNLOAD_ORIGIN'});assert.equal(disk.size,1);
});
