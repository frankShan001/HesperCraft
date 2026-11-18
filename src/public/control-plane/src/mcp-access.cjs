'use strict';
const crypto=require('node:crypto'),path=require('node:path');
const {readJson,writePrivate}=require('./store.cjs');
const error=(code,status=400)=>Object.assign(Error(code),{code,status});
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const publicClient=({hash,...client})=>client;
class McpAccess {
  constructor(dir){
    this.file=path.join(dir,'mcp-clients.json');
    this.data=readJson(this.file,{version:1,clients:[],audit:[]});
    if(this.data.version!==1||!Array.isArray(this.data.clients)||!Array.isArray(this.data.audit)||this.data.clients.length>128||this.data.audit.length>200||this.data.clients.some(c=>!c||typeof c.id!=='string'||!/^[a-f0-9]{64}$/.test(c.hash||'')||!['read','manage'].includes(c.permission)||!(c.expiresAt===null||Number.isFinite(Date.parse(c.expiresAt)))))throw error('E_MCP_STATE',503);
  }
  save(){writePrivate(this.file,JSON.stringify(this.data)+'\n');}
  list(){return this.data.clients.map(publicClient);}
  create(v){
    if(!v||Object.keys(v).some(k=>!['name','permission','days'].includes(k))||typeof v.name!=='string'||!v.name.trim()||v.name.trim().length>64||/[\x00-\x1f]/.test(v.name)||!['read','manage'].includes(v.permission)||![0,7,30,90].includes(v.days))throw error('E_MCP_CLIENT');
    if(this.data.clients.filter(c=>!c.revoked&&(!c.expiresAt||Date.parse(c.expiresAt)>Date.now())).length>=32)throw error('E_MCP_CLIENT_LIMIT',429);
    const token='hc_mcp_'+crypto.randomBytes(32).toString('base64url'),client={id:crypto.randomUUID(),name:v.name.trim(),permission:v.permission,createdAt:new Date().toISOString(),expiresAt:v.days?new Date(Date.now()+v.days*86400000).toISOString():null,revoked:false,lastUsedAt:null,hash:digest(token)};
    // Retire inactive history first; never evict a still-authorized long-lived PC.
    if(this.data.clients.length>=128){const inactive=this.data.clients.findIndex(c=>c.revoked||(c.expiresAt&&Date.parse(c.expiresAt)<=Date.now()));if(inactive<0)throw error('E_MCP_CLIENT_LIMIT',429);this.data.clients.splice(inactive,1);}
    this.data.clients.push(client);this.record(client.id,'connection.created','ok');return {client:publicClient(client),token};
  }
  authenticate(req){
    const match=/^Bearer (hc_mcp_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization||'');if(!match)return null;
    const hash=digest(match[1]),now=Date.now(),client=this.data.clients.find(c=>!c.revoked&&(!c.expiresAt||Date.parse(c.expiresAt)>now)&&crypto.timingSafeEqual(Buffer.from(c.hash,'hex'),Buffer.from(hash,'hex')));
    if(client&&(!client.lastUsedAt||now-Date.parse(client.lastUsedAt)>60000)){client.lastUsedAt=new Date(now).toISOString();this.save();}
    return client||null;
  }
  revoke(id){const client=this.data.clients.find(c=>c.id===id);if(!client)throw error('E_NOT_FOUND',404);client.revoked=true;this.record(id,'connection.revoked','ok');return {revoked:true};}
  record(clientId,tool,status){this.data.audit.push({at:new Date().toISOString(),clientId,tool,status});this.data.audit=this.data.audit.slice(-200);this.save();}
}
module.exports={McpAccess};
