'use strict';
const checking=()=>({state:'checking',label:'正在检查 AI 工具',reason:'暂未取得当前工具状态，可稍后重新检查。',action:'recheck',canSend:false});
class SessionAvailability {
 constructor(provider){this.provider=provider;this.cache=new Map();}
 async get(sessions,{force=false}={}){
  if(typeof this.provider?.sessionAvailability!=='function')return sessions.map(s=>({sessionId:s.sessionId,availability:{state:'ready',label:'可继续交流',reason:'',action:'none',canSend:true}}));
  const now=Date.now(),key=s=>JSON.stringify([s.ownerId,s.deviceId,s.sessionId,s.seq,s.selection,s.nativeSessionEstablished,s.nativeContextRole]);
  const missing=sessions.filter(s=>force||!this.cache.has(key(s))||now-this.cache.get(key(s)).time>10000);
  if(missing.length)try{
   const result=await this.provider.sessionAvailability(missing);
   for(const s of missing){const v=result.items?.find(x=>x.sessionId===s.sessionId)?.availability;
    if(v&&typeof v.canSend==='boolean'&&typeof v.state==='string'&&typeof v.reason==='string')this.cache.set(key(s),{time:now,value:v});}
  }catch{for(const s of missing)this.cache.delete(key(s));}
  if(this.cache.size>256){const keep=new Map();for(const s of sessions){const k=key(s);if(this.cache.has(k))keep.set(k,this.cache.get(k));}this.cache=keep;}
  return sessions.map(s=>({sessionId:s.sessionId,availability:this.cache.get(key(s))?.value||checking()}));
 }
 async one(session,options){return (await this.get([session],options))[0].availability;}
}
module.exports={SessionAvailability};
