'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const zlib=require('node:zlib');
const {spawnSync}=require('node:child_process');
const packageScript=path.resolve(__dirname,'../scripts/package-node.cjs');
const bootstrap=path.resolve(__dirname,'../scripts/bootstrap-node.py');

test('Linux bootstrap verifies archive before any installation', {skip:process.platform!=='linux'},()=>{
  const probe=spawnSync('python3',['--version'],{encoding:'utf8'});
  if(probe.status!==0)return;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'harmony-node-bootstrap-'));
  try{
    const made=spawnSync(process.execPath,[packageScript,'--output-directory',dir],{encoding:'utf8'});
    assert.equal(made.status,0,made.stderr);
    const info=JSON.parse(made.stdout);
    const code='import runpy,sys; runpy.run_path(sys.argv[1])["validate_archive"](sys.argv[2],sys.argv[3])';
    const good=spawnSync('python3',['-c',code,bootstrap,info.archive,info.sha256],{encoding:'utf8'});
    assert.equal(good.status,0,good.stderr);
    const bytes=fs.readFileSync(info.archive);bytes[bytes.length-20]^=1;
    const bad=path.join(dir,path.basename(info.archive)+'.bad');fs.writeFileSync(bad,bytes);
    const tampered=spawnSync('python3',['-c',code,bootstrap,bad,info.sha256],{encoding:'utf8'});
    assert.notEqual(tampered.status,0);
    assert.match(tampered.stderr,/SHA-256 mismatch/);
    const tar=zlib.gunzipSync(fs.readFileSync(info.archive));
    const size=parseInt(tar.toString('ascii',124,136),8);
    assert.ok(size>0);
    tar[512]^=1;
    const altered=zlib.gzipSync(tar),alteredPath=path.join(dir,path.basename(info.archive));
    fs.writeFileSync(alteredPath,altered);
    const alteredSha=crypto.createHash('sha256').update(altered).digest('hex');
    const invalidFile=spawnSync('python3',['-c',code,bootstrap,alteredPath,alteredSha],{encoding:'utf8'});
    assert.notEqual(invalidFile.status,0);
    assert.match(invalidFile.stderr,/Manifest file mismatch/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
