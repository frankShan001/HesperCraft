'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {budget,containerResources}=require('../src/workload-budget.cjs');
test('small hosts reserve service RAM and bound aggregate container swap',()=>{
 const b=budget(1817884*1024);assert(b.max<=1775-512);assert(b.high<b.max);assert.equal(b.agent,768);assert.equal(b.build,1024);assert(b.swap<=256);
 const calls=[],args=containerResources('build',{totalBytes:1817884*1024,runner:(cmd,args)=>{calls.push({cmd,args});return {status:0};}});
 assert(args.includes('--cgroup-parent=harmony-workloads.slice'));assert(args.includes('--memory=1024m'));assert(args.includes('--memory-swap=1152m'));
 assert(calls[0].args.includes('MemorySwapMax=256M'));assert.deepEqual(calls[1].args,['start','harmony-workloads.slice']);
});
test('capacity scales with host RAM and resource enforcement fails closed',()=>{
 assert.equal(budget(8*1024**3).max,4096);assert.equal(budget(8*1024**3).build,1536);
 assert.throws(()=>budget(1024**3),{code:'E_WORKLOAD_RESOURCE_LIMIT'});
 let calls=0;assert.throws(()=>containerResources('agent',{runner:()=>{calls++;return {status:1};}}),{code:'E_WORKLOAD_RESOURCE_LIMIT'});assert.equal(calls,1);
});
