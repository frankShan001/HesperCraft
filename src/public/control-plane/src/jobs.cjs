const crypto=require('node:crypto');
class Jobs {
  constructor(store, runner) { this.store=store; this.runner=runner; this.active=false; }
  submit(key, plan, planId=null) {
    if(typeof key!=='string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) throw Object.assign(new Error('Invalid idempotency key'),{code:'E_IDEMPOTENCY'});
    const fingerprint=crypto.createHash('sha256').update(JSON.stringify({toolId:plan.toolId,version:plan.version})).digest('hex');
    const existing=this.store.data.jobs.find(j=>j.key===key);
    if(existing) { if(existing.fingerprint!==fingerprint) throw Object.assign(new Error('Key already used for another request'),{code:'E_IDEMPOTENCY_CONFLICT'}); return existing; }
    if(this.store.data.jobs.length>=1000)throw Object.assign(new Error('Job limit'),{code:'E_JOB_LIMIT'});
    const now=new Date().toISOString();
    const job={id:crypto.randomUUID(),key,fingerprint,...(planId?{planId}:{}),kind:'tool.install',state:'queued',toolId:plan.toolId,version:plan.version,createdAt:now,updatedAt:now};
    this.store.data.jobs.push(job); this.store.audit('job.accepted',{jobId:job.id,kind:job.kind}); this.store.save();
    setImmediate(()=>this.run(job,plan)); return job;
  }
  async run(job,plan) {
    if(this.active) { setTimeout(()=>this.run(job,plan),100); return; }
    this.active=true; job.state='running'; job.updatedAt=new Date().toISOString(); this.store.audit('job.started',{jobId:job.id}); this.store.save();
    try { const result=await this.runner(plan); job.state='succeeded'; job.result=result; }
    catch(e) { job.state=['E_EXECUTOR_TIMEOUT','E_EXECUTOR_OUTPUT','E_TOOL_TIMEOUT','E_TOOL_CANCELLED','E_TOOL_OUTPUT_LIMIT'].includes(e.code)?'interrupted':'failed'; job.error={code:typeof e.code==='string' && /^E_[A-Z0-9_]{1,60}$/.test(e.code)?e.code:'E_INSTALL_FAILED',next:job.state==='interrupted'?'安装结果待核对；请先在工作室检查版本及残留进程，勿直接重复安装。':'检查工作室环境和安装计划，再明确发起新作业。'}; }
    finally { job.updatedAt=new Date().toISOString(); this.store.audit('job.finished',{jobId:job.id,state:job.state}); this.store.save(); this.active=false; }
  }
}
module.exports={Jobs};
