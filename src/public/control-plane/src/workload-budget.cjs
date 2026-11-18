'use strict';
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const SLICE='harmony-workloads.slice';
const fail=()=>Object.assign(Error('E_WORKLOAD_RESOURCE_LIMIT'),{code:'E_WORKLOAD_RESOURCE_LIMIT'});

// Containers otherwise leave their launching service's cgroup. A per-container
// limit alone cannot reserve RAM for Relay, Control, Foreman and SSH together.
function budget(totalBytes=os.totalmem()){
  const total=Math.floor(totalBytes/1048576);
  if(!Number.isSafeInteger(total)||total<1280)throw fail();
  const reserve=Math.max(512,Math.ceil(total/4));
  const max=Math.min(4096,total-reserve);
  return {max,high:Math.floor(max*0.9),swap:Math.min(256,Math.floor(max/4)),
    agent:Math.min(total<3072?768:1536,max),build:Math.min(total<3072?1024:1536,max)};
}
function containerResources(kind,{runner=spawnSync,totalBytes}={}){
  if(!['agent','build','probe'].includes(kind))throw fail();
  const b=budget(totalBytes),options={encoding:'utf8',timeout:10000,maxBuffer:65536,shell:false};
  const properties=['MemoryAccounting=yes','MemoryHigh='+b.high+'M','MemoryMax='+b.max+'M',
    'MemorySwapMax='+b.swap+'M','CPUWeight=20','IOWeight=20','TasksMax=768'];
  for(const args of [['set-property','--runtime',SLICE,...properties],['start',SLICE]]){
    const r=runner('/usr/bin/systemctl',args,options);if(r.error||r.status!==0)throw fail();
  }
  const memory=kind==='probe'?Math.min(512,b.max):b[kind];
  return ['--cgroup-parent='+SLICE,'--memory='+memory+'m','--memory-swap='+(memory+Math.min(128,b.swap))+'m'];
}
module.exports={budget,containerResources,SLICE};
