'use strict';
const {spawn}=require('node:child_process');
const failure=()=>Object.assign(new Error('模型列表暂不可用。'),{code:'E_AI_MODELS'});
function normalize(value) {
  const list=value?.models?.availableModels;
  if(!Array.isArray(list)||list.length>100)throw failure();
  const models=[];
  for(const item of list) {
    if(!item||typeof item.modelId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(item.modelId)||models.some(x=>x.model===item.modelId))continue;
    const name=typeof item.name==='string'?item.name.replace(/[\x00-\x1f\x7f]/g,'').slice(0,100):item.modelId;
    models.push({model:item.modelId,name:name||item.modelId,images:item._meta?.supportsImages===true});
  }
  if(!models.length)throw failure();
  return {models,currentModelId:models.some(x=>x.model===value.models.currentModelId)?value.models.currentModelId:null};
}
function discover({command,args,spawnProcess=spawn,timeoutMs=15000}) {
  return new Promise((resolve,reject)=>{
    const child=spawnProcess(command,args,{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let buffer='',bytes=0,done=false;
    const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);child.stdin.end();child.kill('SIGTERM');error?reject(error):resolve(value);};
    const send=(id,method,params)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    const timer=setTimeout(()=>finish(failure()),timeoutMs);
    child.stderr.resume();child.stdin.on('error',()=>finish(failure()));child.on('error',()=>finish(failure()));child.on('close',()=>{if(!done)finish(failure());});
    child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{
      bytes+=Buffer.byteLength(chunk);if(bytes>256*1024)return finish(failure());buffer+=chunk;
      while(buffer.includes('\n')) {
        const i=buffer.indexOf('\n'),line=buffer.slice(0,i);buffer=buffer.slice(i+1);let message;
        try{message=JSON.parse(line);}catch{return finish(failure());}
        if(message.id===1){if(message.error)return finish(failure());send(2,'session/new',{cwd:'/tmp',mcpServers:[]});}
        if(message.id===2){try{if(message.error)throw failure();finish(null,normalize(message.result));}catch{finish(failure());}}
        if(message.method&&message.id)child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Unsupported client operation'}})+'\n');
      }
    });
    send(1,'initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'hespercraft-model-catalog',version:'1'}});
  });
}
module.exports={normalize,discover};
