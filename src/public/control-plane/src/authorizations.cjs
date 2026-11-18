'use strict';
const crypto=require('node:crypto');
const {parseAuthUrl}=require('./auth-codebuddy.cjs');

const PENDING=new Set(['starting','waiting']);
const TERMINAL=new Set(['authorized','expired','cancelled','failed','unsupported']);
const fail=code=>Object.assign(new Error(code),{code});
const pending=s=>PENDING.has(s.state);

class Authorizations {
  constructor(store,executor){
    this.store=store;this.execute=executor;this.active=null;this.operations=new Map();
    store.data.authorizations||=[];
    if(!Array.isArray(store.data.authorizations))throw Error('Invalid authorization state');
    // The helper receives the control-plane ID, so it remains usable after a
    // control-plane restart even if the start response was not committed yet.
    let repaired=false;
    for(const s of store.data.authorizations){
      if(pending(s)&&!s.rootId&&typeof s.id==='string'){
        s.rootId=s.id;repaired=true;
      }
    }
    if(repaired)store.save();
  }
  public(s){
    const next={authorized:'官方账号已授权；接下来验证模型可用性。',
      expired:'授权已过期，请重新启动官方授权。',
      cancelled:'授权已取消；需要时可重新启动。',
      failed:'授权失败，请按错误提示重新启动。',
      unsupported:'当前版本不支持此授权方式。'}[s.state]||'请在官方页面完成授权，返回后会继续检查。';
    return {id:s.id,toolId:s.toolId,state:s.state,expiresAt:s.expiresAt,
      ...(s.authorizationUrl?{authorizationUrl:s.authorizationUrl}:{}),
      ...(s.profileId?{profileId:s.profileId}:{}),
      ...(s.error?{error:s.error}:{}),next};
  }
  busy(){
    // The helper's container has a 330-second hard timeout, slightly beyond
    // the 300-second account flow. Keep profile changes out of that overlap.
    return !!this.active||this.store.data.authorizations.some(s=>pending(s)&&Date.parse(s.expiresAt)+60_000>Date.now());
  }
  accept(s,value){
    if(!value||value.id!==s.rootId||value.toolId!==s.toolId||
        ![...PENDING,...TERMINAL].includes(value.state))throw fail('E_AUTH_PROTOCOL');
    // A late helper response must never resurrect a completed session.
    if(TERMINAL.has(s.state))return s;
    if(s.state==='waiting'&&value.state==='starting')return s;
    s.state=value.state;
    if(value.authorizationUrl&&value.state==='waiting')s.authorizationUrl=parseAuthUrl(value.authorizationUrl);
    else delete s.authorizationUrl;
    if(value.error?.code)s.error={code:/^E_[A-Z0-9_]+$/.test(value.error.code)?value.error.code:'E_AUTH_FAILED',next:'请重新启动官方授权。'};
    else delete s.error;
    this.store.save();return s;
  }
  enqueue(id,action){
    const prior=this.operations.get(id)||Promise.resolve();
    const next=prior.catch(()=>{}).then(action);
    this.operations.set(id,next);
    next.finally(()=>{if(this.operations.get(id)===next)this.operations.delete(id);}).catch(()=>{});
    return next;
  }
  start(toolId){
    if(toolId!=='codebuddy')throw fail('E_AUTH_UNSUPPORTED');
    if(typeof this.execute!=='function')throw fail('E_EXECUTOR_UNAVAILABLE');
    const existing=this.store.data.authorizations.find(s=>s.toolId===toolId&&pending(s)&&Date.parse(s.expiresAt)>Date.now());
    if(existing)return this.public(existing);
    if(this.active)throw fail('E_NODE_BUSY');
    const id=crypto.randomUUID();
    const s={id,rootId:id,toolId,state:'starting',expiresAt:new Date(Date.now()+300000).toISOString()};
    this.store.data.authorizations=this.store.data.authorizations.slice(-31);
    this.store.data.authorizations.push(s);
    this.store.audit('authorization.started',{toolId});this.store.save();this.active=id;
    this.enqueue(id,async()=>{
      try{this.accept(s,await this.execute('start',{toolId,id}));}
      catch(e){if(pending(s)){s.state='failed';s.error={code:/^E_[A-Z0-9_]+$/.test(e.code||'')?e.code:'E_AUTH_START',next:'授权未启动成功，请检查工作室状态。'};delete s.authorizationUrl;this.store.save();}}
      finally{if(this.active===id)this.active=null;}
    }).catch(()=>{});
    return this.public(s);
  }
  find(id){const s=this.store.data.authorizations.find(s=>s.id===id);if(!s)throw Object.assign(Error(),{code:'E_AUTH_NOT_FOUND',status:404});return s;}
  async status(id){
    const s=this.find(id);
    if(!pending(s))return this.public(s);
    if(Date.parse(s.expiresAt)<=Date.now()){s.state='expired';delete s.authorizationUrl;this.store.save();return this.public(s);}
    // The helper may not have created its root-owned state yet.
    if(this.active===id&&s.state==='starting')return this.public(s);
    return this.enqueue(id,async()=>{
      if(!pending(s))return this.public(s);
      try{this.accept(s,await this.execute('status',{id:s.rootId}));}
      catch(e){if(!(s.state==='starting'&&e.code==='E_AUTH_NOT_FOUND'))throw e;}
      return this.public(s);
    });
  }
  async cancel(id){
    const s=this.find(id);
    return this.enqueue(id,async()=>{
      if(s.state==='authorized')throw fail('E_AUTH_ALREADY_COMPLETE');
      if(!pending(s))return this.public(s);
      this.accept(s,await this.execute('cancel',{id:s.rootId}));
      return this.public(s);
    });
  }
}
module.exports={Authorizations};
