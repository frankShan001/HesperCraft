'use strict';
// Runs inside the restricted container. This bridge grants no destination by
// itself: the host Unix-socket proxy validates every target and DNS address.
const net=require('node:net'),fs=require('node:fs'),{spawn}=require('node:child_process');
function pair(client,target){client.on('error',()=>target.destroy());target.on('error',()=>client.destroy());client.on('close',()=>target.destroy());target.on('close',()=>client.destroy());client.pipe(target);target.pipe(client);}
const proxy=net.createServer(client=>pair(client,net.connect('/io/egress.sock')));
proxy.listen(19537,'127.0.0.1',()=>{
  const role=process.argv[2],command=process.argv[3],args=process.argv.slice(4);if(!command?.startsWith('/'))process.exit(1);
  let ingress;
  if(role==='codearts'){
    const file='/io/codearts.sock';if(fs.existsSync(file))fs.unlinkSync(file);
    ingress=net.createServer(client=>pair(client,net.connect({host:'127.0.0.1',port:4096})));ingress.listen(file,()=>fs.chmodSync(file,0o600));
  }
  const child=spawn(command,args,{stdio:'inherit',env:{...process.env,HTTP_PROXY:'http://127.0.0.1:19537',HTTPS_PROXY:'http://127.0.0.1:19537',http_proxy:'http://127.0.0.1:19537',https_proxy:'http://127.0.0.1:19537',NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost',NODE_USE_ENV_PROXY:'1'}});
  for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
  child.on('error',()=>process.exit(1));child.on('close',code=>{proxy.close();ingress?.close();process.exit(code||0);});
});
