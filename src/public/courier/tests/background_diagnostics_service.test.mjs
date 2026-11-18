import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
registerHooks({resolve(name,c,next){if(name.startsWith('@kit.'))return {url:'diagnostic-sdk:'+name,shortCircuit:true};return next(name,c);},load(url,c,next){
 if(url.startsWith('diagnostic-sdk:'))return {format:'module',source:'export const backgroundTaskManager={};export const common={};export const preferences={};',shortCircuit:true};
 if(url.endsWith('/BackgroundDiagnostics.ets'))return {format:'module',source:stripTypeScriptTypes(fs.readFileSync(new URL(url),'utf8'),{mode:'transform'}),shortCircuit:true};return next(url,c);
}});
const {BackgroundDiagnostics}=await import('../entry/src/main/ets/service/BackgroundDiagnostics.ets');
test('idle reads do not format times, serialize history or allocate a replacement array',()=>{
 const diagnostics=new BackgroundDiagnostics(),original=Date.prototype.toLocaleTimeString;
 let formats=0;Date.prototype.toLocaleTimeString=function(...args){formats++;return original.apply(this,args);};
 try{
  diagnostics.record('abilityForeground');const first=diagnostics.getRecent(),revision=diagnostics.getRevision(),bytes=diagnostics.getPayloadBytes();
  assert.equal(formats,1);
  for(let n=0;n<100;n++){assert.strictEqual(diagnostics.getRecent(),first);assert.equal(diagnostics.getPayloadBytes(),bytes);assert.equal(diagnostics.getRevision(),revision);}
  assert.equal(formats,1);
  diagnostics.record('taskSuspended',7);assert(diagnostics.getRevision()>revision);assert.notStrictEqual(diagnostics.getRecent(),first);assert.equal(formats,3);
  assert.match(diagnostics.getStatus(),/暂停/);
 }finally{Date.prototype.toLocaleTimeString=original;}
});
