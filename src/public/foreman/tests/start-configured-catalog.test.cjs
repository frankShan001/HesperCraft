'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const repo=path.resolve(__dirname,'../../../..'), script=path.join(repo,'src/public/foreman/scripts/start-configured.ps1');
const windowsTest=(name,body)=>test(name,{skip:process.platform!=='win32'&&'Windows PowerShell launcher'},body);
async function fixture(t){
 const relative='local/foreman-config-test-'+crypto.randomBytes(8).toString('hex'),dir=path.join(repo,relative);await fs.mkdir(dir,{recursive:true});
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 for(const n of ['pairing.json','pipeline.json'])await fs.writeFile(path.join(dir,n),'{}');
 for(const n of ['factory.env','delivery.env'])await fs.writeFile(path.join(dir,n),'');
 const rows=[`FACTORY_PAIRING_FILE=${relative}/pairing.json`,`FACTORY_TASK_DIR=${relative}`,`PIPELINE_CONFIG_FILE=${relative}/pipeline.json`,`FACTORY_RUNTIME_DIR=${relative}`,`FACTORY_ENV_FILE=${relative}/factory.env`,`FACTORY_DELIVERY_ENV_FILE=${relative}/delivery.env`,'HARMONY_SANDBOX_TRANSPORT=ssh'];
 async function run(extra=[],base=rows){const file=path.join(dir,'runtime.env');await fs.writeFile(file,[...base,...extra].join('\n'));return spawnSync('pwsh',['-NoProfile','-File',script,'-ConfigFile',relative+'/runtime.env','-ValidateOnly'],{cwd:repo,encoding:'utf8',timeout:15000});}
 return {run,rows,dir};
}
windowsTest('optional public catalog URLs validate without starting a supervisor',async t=>{
 const {run,dir}=await fixture(t);const r=await run(['FACTORY_CATALOG_URL=https://119.3.238.58/catalog.json','FACTORY_CATALOG_SUBMIT_URL=https://119.3.238.58/submissions']);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/^validated/);assert.deepEqual((await fs.readdir(dir)).sort(),['delivery.env','factory.env','pairing.json','pipeline.json','runtime.env']);
});
windowsTest('invalid catalog endpoints are rejected for either key',async t=>{
 const {run}=await fixture(t);for(const key of ['FACTORY_CATALOG_URL','FACTORY_CATALOG_SUBMIT_URL'])for(const url of ['http://119.3.238.58/catalog.json','https://10.0.0.1/catalog.json','https://192.0.2.1/catalog.json','https://user:pass@example.com/catalog.json']){const r=await run([`${key}=${url}`]);assert.equal(r.status,1);assert.match(r.stderr,/E_FOREMAN_CONFIG_URL/)}
});
windowsTest('optional URLs absent preserve mandatory config validation',async t=>{
 const {run,rows}=await fixture(t);assert.equal((await run()).status,0);for(const row of rows){const r=await run([],rows.filter(value=>value!==row));assert.equal(r.status,1,row);assert.match(r.stderr,/E_FOREMAN_CONFIG_FORMAT/)}
});
windowsTest('external install switch accepts only 0/1 and requires SSH when enabled',async t=>{
 const {run,rows}=await fixture(t);
 assert.equal((await run(['HARMONY_EXTERNAL_INSTALL_ENABLED=0'])).status,0);
 assert.equal((await run(['HARMONY_EXTERNAL_INSTALL_ENABLED=1'])).status,0);
 for(const value of ['true','2']){
  const result=await run([`HARMONY_EXTERNAL_INSTALL_ENABLED=${value}`]);
  assert.equal(result.status,1);
  assert.match(result.stderr,/E_FOREMAN_CONFIG_EXTERNAL_INSTALL/);
 }
 const localRows=rows.map(row=>row==='HARMONY_SANDBOX_TRANSPORT=ssh'?'HARMONY_SANDBOX_TRANSPORT=local':row);
 const disabled=await run(['HARMONY_EXTERNAL_INSTALL_ENABLED=0'],localRows);
 assert.equal(disabled.status,0,disabled.stderr);
 const enabled=await run(['HARMONY_EXTERNAL_INSTALL_ENABLED=1'],localRows);
 assert.equal(enabled.status,1);
 assert.match(enabled.stderr,/E_FOREMAN_CONFIG_EXTERNAL_INSTALL/);
});
