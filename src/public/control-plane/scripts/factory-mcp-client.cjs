'use strict';
// Runs inside the agent sandbox; only a conversation-scoped Unix socket is exposed.
const net=require('node:net'),crypto=require('node:crypto');
const lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
let tools=[
  {name:'harmony_project_prepare',description:'为鸿蒙应用准备完整原生工程、独立应用身份和无私钥的构建配置。仅制作鸿蒙应用时调用；已有目录保留源码。directory使用相对工作区目录，例如particle-demo。修改既有应用时传appId复用身份。',inputSchema:{type:'object',properties:{name:{type:'string'},directory:{type:'string'},appId:{type:'string'}},required:['name','directory'],additionalProperties:false}},
  {name:'harmony_project_install',description:'将本会话工程已构建的 unsigned HAP 交给可信工厂签名、核验并交付手机。需要先 prepare；安装状态未知时不得重复调用。',inputSchema:{type:'object',properties:{directory:{type:'string'},hap:{type:'string'}},required:['directory','hap'],additionalProperties:false}},
  {name:'factory_applications',description:'查看用户自己的应用和实际版本。只读，不创建制作操作。',inputSchema:{type:'object',properties:{},additionalProperties:false}},
];
const role=process.argv[2]||'legacy';
if(role==='coordinator')tools=[tools[2],
  {name:'studio_project_create',description:'为一个 App 或其他成果创建独立工程。目录由工作室分配。外部源码必须提供真实固定仓库、提交和工程子目录；不要自行把下载目录冒充已核验来源。',inputSchema:{type:'object',properties:{name:{type:'string'},source:{type:'object',properties:{kind:{const:'imported'},repository:{type:'string'},commit:{type:'string'},subPath:{type:'string'}},required:['kind','repository','commit','subPath'],additionalProperties:false}},required:['name'],additionalProperties:false}},
  {name:'studio_project_list',description:'分页只读列出用户工程及关联应用，nextCursor非空时继续读取；先确定目标，含糊的这个App需要向用户确认。',inputSchema:{type:'object',properties:{cursor:{type:'string'}},additionalProperties:false}},
  {name:'studio_project_run',description:'把明确的工程要求交给隔离执行上下文。同一会话可处理多个App，各自保留原生历史、目录与权限。默认顺序；并行由用户在会话面板开启且受资源限制。返回受理不代表制作或安装完成。',inputSchema:{type:'object',properties:{targets:{type:'array',minItems:1,maxItems:4,items:{type:'object',properties:{projectId:{type:'string'},text:{type:'string'},workspaceId:{type:'string'},dependencies:{type:'array',items:{type:'string'}}},required:['projectId','text'],additionalProperties:false}}},required:['targets'],additionalProperties:false}}
];
if(role==='worker')tools=[tools[0],tools[2],
  {name:'harmony_project_build',description:'从当前工程固定源码快照进行独立正式构建，无签名材料和AI登录配置。根据真实诊断修复后再构建，成功返回buildId。',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'harmony_project_install',description:'仅提交当前工程正式构建返回的buildId，由工作室签名、验签和交付。不接受自行指定HAP；等待下载不表示已经装机。',inputSchema:{type:'object',properties:{directory:{const:'project'},buildId:{type:'string'}},required:['directory','buildId'],additionalProperties:false}},
  {name:'studio_checkpoint',description:'为当前工程创建不可变源码检查点。',inputSchema:{type:'object',properties:{},additionalProperties:false}}
];
const respond=(id,result,error)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...(error?{error}:{result})})+'\n');
if(role==='coordinator')tools.push({name:'studio_project_update_source',description:'按用户要求将工程的外部源码更新到明确固定提交。保留原目录、原上下文及应用身份；新版本分配新目录，执行中拒绝更新。',inputSchema:{type:'object',properties:{projectId:{type:'string'},source:{type:'object',properties:{kind:{const:'imported'},repository:{type:'string'},commit:{type:'string'},subPath:{type:'string'}},required:['kind','repository','commit','subPath'],additionalProperties:false}},required:['projectId','source'],additionalProperties:false}});
async function call(name,args){
  return new Promise((resolve,reject)=>{
    const socket=net.createConnection('/bridge/factory.sock');let buffer='';
    const timer=setTimeout(()=>{socket.destroy();reject(Error('E_FACTORY_TIMEOUT'));},1200000);
    socket.on('connect',()=>socket.end(JSON.stringify({id:crypto.randomUUID(),name,args})+'\n'));
    socket.on('data',b=>{buffer+=b.toString('utf8');if(Buffer.byteLength(buffer)>2*1024*1024){socket.destroy();reject(Error('E_FACTORY_RESPONSE'));}});
    socket.on('error',()=>{clearTimeout(timer);reject(Error('E_FACTORY_CONNECTION'));});
    socket.on('end',()=>{clearTimeout(timer);try{resolve(JSON.parse(buffer));}catch{reject(Error('E_FACTORY_RESPONSE'));}});
  });
}
lines.on('line',async line=>{
  let m;try{if(Buffer.byteLength(line)>65536)throw Error();m=JSON.parse(line);}catch{return;}
  if(!Object.hasOwn(m,'id'))return;
  if(m.method==='initialize')return respond(m.id,{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'personal-factory',version:'1'}});
  if(m.method==='tools/list')return respond(m.id,{tools});
  if(m.method==='ping')return respond(m.id,{});
  if(m.method!=='tools/call'||!tools.some(t=>t.name===m.params?.name))return respond(m.id,null,{code:-32601,message:'Unknown tool'});
  try{const result=await call(m.params.name,m.params.arguments||{});respond(m.id,{content:[{type:'text',text:JSON.stringify(result)}],isError:result.ok===false});}
  catch(e){respond(m.id,{content:[{type:'text',text:e.message}],isError:true});}
});
