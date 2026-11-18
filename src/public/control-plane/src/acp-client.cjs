'use strict';
const {EventEmitter} = require('node:events');
const {StringDecoder} = require('node:string_decoder');
const fail = code => Object.assign(new Error(code), {code});

// ACP v1 transport. It does not reinterpret user requests or expose private reasoning.
class AcpClient extends EventEmitter {
  constructor(child, {timeoutMs = 30000, classifyError} = {}) {
    super(); this.child=child; this.timeoutMs=timeoutMs; this.nextId=1;
    this.pending=new Map(); this.permissions=new Map(); this.buffer=''; this.closed=false;
    this.classifyError=classifyError;
    const decoder=new StringDecoder('utf8');
    child.stdout.on('data',chunk=>{
      this.buffer+=typeof chunk==='string'?chunk:decoder.write(chunk);
      if(Buffer.byteLength(this.buffer)>2*1024*1024)return this.close('E_AGENT_FRAME');
      while(this.buffer.includes('\n')) {
        const at=this.buffer.indexOf('\n'),line=this.buffer.slice(0,at);this.buffer=this.buffer.slice(at+1);
        if(!line.trim())continue;
        try {this.receive(JSON.parse(line));}catch {this.close('E_AGENT_PROTOCOL');return;}
      }
    });
    child.stdin.on('error',()=>this.close('E_AGENT_CONNECTION'));
    child.stderr?.resume();
    child.on('error',()=>this.close('E_AGENT_EXECUTABLE'));
    child.on('close',()=>this.close('E_AGENT_CONNECTION'));
  }
  write(value) {if(this.closed)throw fail('E_AGENT_CONNECTION');this.child.stdin.write(JSON.stringify(value)+'\n');}
  request(method,params,timeout=this.timeoutMs) {
    if(this.closed)return Promise.reject(fail('E_AGENT_CONNECTION'));
    const id=this.nextId++;
    return new Promise((resolve,reject)=>{
      const timer=timeout?setTimeout(()=>{this.pending.delete(id);reject(fail('E_AGENT_TIMEOUT'));},timeout):null;
      this.pending.set(id,{resolve,reject,timer});
      try{this.write({jsonrpc:'2.0',id,method,params});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);}
    });
  }
  notify(method,params){this.write({jsonrpc:'2.0',method,params});}
  receive(message) {
    if(message.jsonrpc!=='2.0')throw fail('E_AGENT_PROTOCOL');
    if(!message.method&&Object.hasOwn(message,'id')) {
      const pending=this.pending.get(message.id);if(!pending)return;
      clearTimeout(pending.timer);this.pending.delete(message.id);
      if(message.error){const classified=this.classifyError?.(message.error);pending.reject(fail(classified==='E_AI_UNAUTHORIZED'?classified:message.error.code===-32000?'E_AGENT_REQUEST':'E_AGENT_PROTOCOL'));}else pending.resolve(message.result);
      return;
    }
    if(message.method==='session/update') {this.emit('update',message.params);return;}
    if(message.method==='session/request_permission'&&Object.hasOwn(message,'id')) {
      const key=String(message.id);if(this.permissions.has(key))throw fail('E_AGENT_PROTOCOL');
      this.permissions.set(key,message);
      this.emit('permission',{...message.params,permissionId:key});return;
    }
    if(Object.hasOwn(message,'id'))this.write({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Client capability not advertised'}});
  }
  permission(permissionId,optionId) {
    const message=this.permissions.get(permissionId);if(!message)throw fail('E_AGENT_PERMISSION');
    if(optionId!==null&&!message.params.options?.some(x=>x.optionId===optionId))throw fail('E_AGENT_PERMISSION');
    this.write({jsonrpc:'2.0',id:message.id,result:{outcome:optionId===null?{outcome:'cancelled'}:{outcome:'selected',optionId}}});
    this.permissions.delete(permissionId);
  }
  close(code='E_AGENT_CONNECTION') {
    if(this.closed)return;this.closed=true;
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(fail(code));}
    this.pending.clear();this.permissions.clear();this.emit('closed',code);
  }
}
module.exports={AcpClient};
