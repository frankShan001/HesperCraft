'use strict';
const store=require('../../src/remote_artifacts');
let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>input+=x);
process.stdin.on('end',async()=>{try{const request=JSON.parse(input);await store.stream(process.env.TEST_ARTIFACT_ROOT,request.artifactId,value=>new Promise((resolve,reject)=>process.stdout.write(JSON.stringify(value)+'\n',e=>e?reject(e):resolve())));}catch(e){process.stdout.write(JSON.stringify({type:'error',code:e.code||'E_SANDBOX_REMOTE'})+'\n');}});
