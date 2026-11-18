'use strict';
// Foreman consumes this adapter over stdin. Credentials and CLI argv remain in
// the independent root-owned helper, never in the Foreman environment.
const {spawn}=require('node:child_process');
const {readExecutorConfig}=require('../src/executor.cjs');
const toolNames={codearts:'华为云码道 / CodeArts'};

async function main(){
  const command=readExecutorConfig('/etc/harmony-node/control-executor.json');
  const capabilities=process.argv[2]==='--capabilities',availability=process.argv[2]==='--availability';
  const chunks=[];let size=0;
  for await(const chunk of process.stdin){size+=chunk.length;if(size>128*1024)throw Error('E_AI_INPUT');chunks.push(chunk);}
  const text=Buffer.concat(chunks).toString('utf8');
  if(!capabilities && !text.trim())throw Error('E_AI_INPUT');
  const child=spawn(command[0],command.slice(1),{shell:false,stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}});
  child.stdout.setEncoding('utf8');
  let output='',bytes=0;
  const result=await new Promise((resolve,reject)=>{
    const abort=()=>child.kill('SIGTERM');
    for(const signal of ['SIGTERM','SIGINT'])process.once(signal,abort);
    const timer=setTimeout(()=>{child.kill('SIGTERM');reject(Error('E_AI_TIMEOUT'));},240000);
    child.stdout.on('data',chunk=>{bytes+=Buffer.byteLength(chunk);if(bytes>256*1024){child.kill('SIGTERM');reject(Error('E_AI_OUTPUT_LIMIT'));}else output+=chunk;});
    child.on('error',()=>{clearTimeout(timer);for(const signal of ['SIGTERM','SIGINT'])process.removeListener(signal,abort);reject(Error('E_AI_EXECUTABLE'));});
    child.on('close',code=>{clearTimeout(timer);for(const signal of ['SIGTERM','SIGINT'])process.removeListener(signal,abort);try{const r=JSON.parse(output);if(code!==0||r.ok!==true)throw Error(r.error?.code||'E_AI_EXEC');if(availability){resolve(JSON.stringify(r.data));}else if(capabilities){if(!Array.isArray(r.data?.choices))throw Error('E_AI_EXEC');const tools=[];for(const choice of r.data.choices){let tool=tools.find(t=>t.toolId===choice.toolId);if(!tool){tool={toolId:choice.toolId,name:toolNames[choice.toolId]||choice.toolId,available:true,models:[]};tools.push(tool);}tool.models.push({model:choice.model,name:choice.name||choice.model,profileId:choice.profileId,snapshotSha256:choice.snapshotSha256,images:choice.images===true,default:choice.default===true});}const priority=['codearts','dsh','codebuddy'];tools.sort((a,b)=>(priority.indexOf(a.toolId)<0?99:priority.indexOf(a.toolId))-(priority.indexOf(b.toolId)<0?99:priority.indexOf(b.toolId)));resolve(JSON.stringify({tools,defaultSelection:r.data.defaultSelection}));}else{if(typeof r.data?.text!=='string')throw Error('E_AI_EXEC');resolve(r.data.text);}}catch(e){reject(e);}});
    let selection;if(process.env.HARMONY_AI_SELECTION)selection=JSON.parse(process.env.HARMONY_AI_SELECTION);
    let images;if(process.env.HARMONY_AI_IMAGES_JSON)images=JSON.parse(process.env.HARMONY_AI_IMAGES_JSON);
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(availability?{op:'agent.availability',items:JSON.parse(text).items}:capabilities?{op:'ai.capabilities'}:{op:'ai.run',text,...(selection?{selection}:{}),...(images?{images}:{})}));
  });
  process.stdout.write(result);
}
if(require.main===module)main().catch(e=>{process.stderr.write(/^E_[A-Z0-9_]+$/.test(e.message)?e.message:'E_AI_EXEC');process.exitCode=1;});
