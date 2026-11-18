import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
const sdk={};globalThis.sourceDownloadSdk=sdk;
registerHooks({resolve(name,c,next){if(name.startsWith('@kit.'))return {url:'source-sdk:'+name,shortCircuit:true};return next(name,c);},load(url,c,next){
 if(url.startsWith('source-sdk:'))return {format:'module',source:'const s=globalThis.sourceDownloadSdk;export const common={};export const systemShare={};export const fileUri={};export const fileIo=s.fileIo;export const picker=s.picker;export const util=s.util;export const cryptoFramework=s.cryptoFramework;export const hash=s.hash;export const request=s.request;export const BusinessError={};export const url={URL:{parseURL:v=>new URL(v)}};',shortCircuit:true};
 if(url.endsWith('/SourceDownload.ets'))return {format:'module',source:stripTypeScriptTypes(fs.readFileSync(new URL(url),'utf8'),{mode:'transform'}),shortCircuit:true};return next(url,c);
}});
const disk=new Map(),handles=new Map();let serial=0;
sdk.fileIo={OpenMode:{READ_WRITE:1,CREATE:2,TRUNC:4,READ_ONLY:8,WRITE_ONLY:16},open:async(path)=>{const fd=++serial;if(!disk.has(path))disk.set(path,[]);handles.set(fd,path);return {fd};},write:async(fd,b)=>{assert(handles.has(fd));disk.get(handles.get(fd)).push(Buffer.from(b));return b.byteLength;},fsync:async()=>{},close:async file=>handles.delete(file.fd),unlink:async path=>disk.delete(path)};
sdk.util={Base64Helper:class{decodeSync(s){return new Uint8Array(Buffer.from(s,'base64'));}}};
sdk.cryptoFramework={createMd:()=>{const hash=crypto.createHash('sha256');return {update:async({data})=>hash.update(data),digest:async()=>({data:new Uint8Array(hash.digest())})};}};
sdk.picker={DocumentViewPicker:class{async save(){return [];}}};
sdk.hash={hash:async path=>crypto.createHash('sha256').update(Buffer.concat(disk.get(path)||[])).digest('hex')};
sdk.fileIo.accessSync=path=>disk.has(path);sdk.fileIo.listFileSync=folder=>[...disk.keys()].filter(p=>p.startsWith(folder+'/')).map(p=>p.slice(folder.length+1));
sdk.fileIo.lstatSync=path=>({isFile:()=>disk.has(path),isSymbolicLink:()=>false,size:Buffer.concat(disk.get(path)||[]).length});
let networkData=Buffer.alloc(1),pendingCreate,removed=[];
sdk.request={agent:{Action:{DOWNLOAD:0},Mode:{FOREGROUND:0},Network:{ANY:0},remove:async tid=>{removed.push(tid);},create:async(context,config)=>{
 const listeners={},task={tid:'http-task',on:(name,fn)=>{listeners[name]=fn;},start:async()=>{disk.set(config.saveas,[networkData]);queueMicrotask(()=>{listeners.progress?.({processed:networkData.length});listeners.completed?.({});});}};
 if(pendingCreate)await pendingCreate;return task;
}}};
const {SourceDownload}=await import('../entry/src/main/ets/service/SourceDownload.ets');
const context={cacheDir:'/cache'};
function info(data){return {fileName:'harmony-source.zip',sha256:crypto.createHash('sha256').update(data).digest('hex'),downloadToken:'a'.repeat(64),totalBytes:data.length};}
function chunk(data,i,offset,size=9216){const nextOffset=Math.min(data.length,offset+size);return {...i,offset,nextOffset,hasMore:nextOffset<data.length,contentBase64:data.subarray(offset,nextOffset).toString('base64')};}
test('10 MiB transfer validates every offset and digest, and cancelling the native save removes its only temporary file',async()=>{
 disk.clear();handles.clear();const data=Buffer.alloc(10*1024*1024,37),i=info(data),s=new SourceDownload();await s.begin(context,i);
 for(let offset=0;offset<data.length;offset+=9216)assert.equal(await s.append(chunk(data,i,offset)),offset+9216>=data.length);
 assert.equal(handles.size,0);assert.equal(disk.size,1);assert(Buffer.concat([...disk.values()][0]).equals(data));assert.equal(await s.save(context),false);assert.equal(disk.size,0);assert.equal(s.getToken(),'');
});
test('out-of-order chunks and a wrong final digest cannot become a saved export; cancellation closes and deletes partial bytes',async()=>{
 const data=Buffer.alloc(20000,31),i=info(data),s=new SourceDownload();await s.begin(context,i);
 await assert.rejects(s.append(chunk(data,i,9216)),{message:'E_EXPORT_CHUNK'});await s.append(chunk(data,i,0));assert.equal(s.getOffset(),9216);await s.cancel();assert.equal(handles.size,0);assert.equal(disk.size,0);
 const wrong={...i,sha256:'0'.repeat(64)};await s.begin(context,wrong);await s.append(chunk(data,wrong,0));await s.append(chunk(data,wrong,9216));await assert.rejects(s.append(chunk(data,wrong,18432)),{message:'E_EXPORT_HASH'});await s.cancel();assert.equal(disk.size,0);assert.equal(handles.size,0);
});

test('HTTPS transfer checks same node, final size/digest and removes its system task before saving',async()=>{
 disk.clear();removed=[];networkData=crypto.randomBytes(2*1024*1024);const s=new SourceDownload(),i=info(networkData);await s.begin(context,i);
 await assert.rejects(s.receiveHttp(context,'https://other.example/console/api/v1/packages/source/'+i.downloadToken+'/content',i.downloadToken,'https://node.example',()=>{}),{message:'E_EXPORT_ORIGIN'});
 let received=0;await s.receiveHttp(context,'https://node.example/console/api/v1/packages/source/'+i.downloadToken+'/content',i.downloadToken,'https://node.example',(n)=>{received=n;});
 assert.equal(s.getOffset(),networkData.length);assert.equal(received,networkData.length);assert.deepEqual(removed,['http-task']);assert.equal(disk.size,1);
 assert.equal(await s.save(context),false);assert.equal(disk.size,0);
});
test('cancelling while the native HTTPS task is being created never starts a late writer',async()=>{
 const s=new SourceDownload(),i=info(Buffer.alloc(100));await s.begin(context,i);let unblock;
 pendingCreate=new Promise(r=>{unblock=r;});const receiving=s.receiveHttp(context,'https://node.example/console/api/v1/packages/source/'+i.downloadToken+'/content',i.downloadToken,'https://node.example',()=>{});
 await new Promise(r=>setImmediate(r));await s.cancel();unblock();pendingCreate=undefined;
 await assert.rejects(receiving,{message:'E_EXPORT_CANCELLED'});assert.equal(disk.size,0);assert.equal(handles.size,0);
});
test('a modified HTTPS body cannot reach the picker and cancellation removes it',async()=>{
 const s=new SourceDownload(),i=info(Buffer.alloc(100,7));networkData=Buffer.alloc(100,9);await s.begin(context,i);
 await assert.rejects(s.receiveHttp(context,'https://node.example/console/api/v1/packages/source/'+i.downloadToken+'/content',i.downloadToken,'https://node.example',()=>{}),{message:'E_EXPORT_HASH'});
 await assert.rejects(s.save(context),{message:'E_EXPORT_INCOMPLETE'});await s.cancel();assert.equal(disk.size,0);
});

test('failed temporary unlink is reported and retained for retry rather than declared cleaned',async()=>{
 const s=new SourceDownload();await s.begin(context,info(Buffer.alloc(10)));const unlink=sdk.fileIo.unlink;
 sdk.fileIo.unlink=async()=>{throw Error('storage busy');};
 try{await assert.rejects(s.cancel(),{message:'E_EXPORT_CLEANUP'});assert.equal(disk.size,1);assert.match(s.cacheSummary(context),/1 份/);}
 finally{sdk.fileIo.unlink=unlink;}
 await s.cancel();assert.equal(disk.size,0);assert.match(s.cacheSummary(context),/0 份/);
});

test('native save copies the full verified file and never reports success after a mid-copy cancellation',async()=>{
 const data=crypto.randomBytes(100000),s=new SourceDownload(),i=info(data),pickerBefore=sdk.picker.DocumentViewPicker;
 const openBefore=sdk.fileIo.open,writeBefore=sdk.fileIo.write,readBefore=sdk.fileIo.read;
 const positions=new Map();let cancelDuringWrite=false;
 sdk.picker.DocumentViewPicker=class{async save(){return ['/documents/export.zip'];}};
 sdk.fileIo.open=async(path,mode)=>{if(mode&sdk.fileIo.OpenMode.TRUNC)disk.set(path,[]);return openBefore(path,mode);};
 sdk.fileIo.read=async(fd,buffer)=>{const bytes=Buffer.concat(disk.get(handles.get(fd))||[]),at=positions.get(fd)||0,count=Math.min(buffer.byteLength,bytes.length-at);new Uint8Array(buffer).set(bytes.subarray(at,at+count));positions.set(fd,at+count);return count;};
 sdk.fileIo.write=async(fd,buffer)=>{const count=await writeBefore(fd,buffer);if(cancelDuringWrite&&handles.get(fd)==='/documents/export.zip'){cancelDuringWrite=false;await s.cancel();}return count;};
 try{
  await s.begin(context,i);for(let offset=0;offset<data.length;offset+=9216)await s.append(chunk(data,i,offset));
  assert.equal(await s.save(context),true);assert(Buffer.concat(disk.get('/documents/export.zip')).equals(data));assert.equal(handles.size,0);disk.clear();positions.clear();
  await s.begin(context,i);for(let offset=0;offset<data.length;offset+=9216)await s.append(chunk(data,i,offset));
  cancelDuringWrite=true;await assert.rejects(s.save(context),{message:'E_EXPORT_CANCELLED'});assert.equal(handles.size,0);
  // The provider's partially written document is not deleted as if we knew it was newly created.
  assert(Buffer.concat(disk.get('/documents/export.zip')).length<data.length);
 }finally{sdk.picker.DocumentViewPicker=pickerBefore;sdk.fileIo.open=openBefore;sdk.fileIo.write=writeBefore;sdk.fileIo.read=readBefore;disk.clear();}
});
