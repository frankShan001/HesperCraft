'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const fail=()=>Object.assign(Error('E_AGENT_WORKSPACE'),{code:'E_AGENT_WORKSPACE'});
function within(root,relative){
  if(typeof relative!=='string'||!relative||relative.length>512||relative.split('/').some(p=>!p||p==='.'||p==='..'||!/^[-A-Za-z0-9_.]+$/.test(p)))throw fail();
  let file=root;for(const part of relative.split('/')){file=path.join(file,part);if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw fail();}
  return file;
}
function seed(work,directory,files,uid,gid){
  const root=within(work,directory);if(!fs.existsSync(root)){fs.mkdirSync(root,{recursive:true,mode:0o700});}
  let cursor=work;for(const part of directory.split('/')){cursor=path.join(cursor,part);fs.chownSync(cursor,uid,gid);}
  let bytes=0;if(!Array.isArray(files)||files.length>256)throw fail();
  for(const f of files){
    if(typeof f.contentBase64!=='string')throw fail();const file=within(root,f.path),data=Buffer.from(f.contentBase64,'base64');bytes+=data.length;
    if(bytes>2*1024*1024||/\.(?:p12|p7b|pem|key|cer)$/i.test(f.path)||f.path==='build-profile.json5'&&/signingConfigs/.test(data.toString()))throw fail();
    if(fs.existsSync(file))continue;
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});let parent=path.dirname(file);
    while(parent!==root){fs.chownSync(parent,uid,gid);parent=path.dirname(parent);}
    fs.writeFileSync(file,data,{mode:0o600,flag:'wx'});fs.chownSync(file,uid,gid);
  }
  return root;
}
function exportHap(c,work,directory,hap,checkLauncher=false){
  const root=within(work,directory),file=within(root,hap),s=fs.lstatSync(file);
  if(!file.endsWith('-unsigned.hap')||!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1)throw fail();
  const source=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const actual=fs.realpathSync('/proc/self/fd/'+source),workspace=fs.realpathSync(work);
  if(!actual.startsWith(workspace+path.sep)){fs.closeSync(source);throw fail();}
  const taskFile=c.foremanTaskFile||path.join(c.repoRoot,fs.existsSync(path.join(c.repoRoot,'local/jobs-v2/tasks.json'))?'local/jobs-v2/tasks.json':'local/jobs/tasks.json');
  const parent=path.join(path.dirname(taskFile),'agent-artifacts');
  const foremanGid=c.foremanGid??fs.statSync(path.dirname(taskFile)).gid;
  if(!fs.existsSync(parent)){fs.mkdirSync(parent,{mode:0o700});fs.chownSync(parent,c.foremanUid,foremanGid);}
  const ps=fs.lstatSync(parent);if(!ps.isDirectory()||ps.isSymbolicLink()||ps.uid!==c.foremanUid)throw fail();
  const name=crypto.randomBytes(20).toString('hex')+'.hap',target=path.join(parent,name),dest=fs.openSync(target,'wx',0o600);
  let offset=0;const hash=crypto.createHash('sha256'),buf=Buffer.alloc(1024*1024);
  try{
    const before=fs.fstatSync(source);if(before.ino!==s.ino||before.dev!==s.dev)throw fail();
    for(;;){const n=fs.readSync(source,buf,0,buf.length,offset);if(!n)break;hash.update(buf.subarray(0,n));fs.writeSync(dest,buf,0,n);offset+=n;}
    const after=fs.fstatSync(source);if(offset!==s.size||after.size!==s.size||after.mtimeMs!==before.mtimeMs)throw fail();fs.fsyncSync(dest);fs.fchownSync(dest,c.foremanUid,foremanGid);
  }finally{fs.closeSync(source);fs.closeSync(dest);}
  let iconDataUri;
  if (checkLauncher) {
    const check=require('node:child_process').spawnSync('/usr/bin/python3',
      [path.join(__dirname,'../scripts/check-launcher-icon.py'),target],{timeout:15000,maxBuffer:3*1024*1024,encoding:'utf8'});
    if (check.status!==0) {
      fs.unlinkSync(target);
      throw Object.assign(Error('请设计与应用用途相符的专属图标，并替换 AppScope 和桌面入口的默认图标。'),{code:'E_APP_ICON_DESIGN'});
    }
    const [front,back]=JSON.parse(check.stdout);
    if(front) {
      const thumbnail=require('../../catalog/src/icon-thumbnail').thumbnailPng(Buffer.from(front,'base64'),back?Buffer.from(back,'base64'):undefined);
      if(thumbnail) iconDataUri='data:image/png;base64,'+thumbnail.toString('base64');
    }
  }
  return {...(iconDataUri?{iconDataUri}:{}),artifact:name,bytes:offset,sha256:hash.digest('hex')};
}
module.exports={within,seed,exportHap};
