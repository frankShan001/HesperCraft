const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const MAX_STATE=8*1024*1024;
function secureDir(dir) {
  const absolute=path.resolve(dir), root=path.parse(absolute).root; let current=root;
  for(const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current=path.join(current,part);
    try {const s=fs.lstatSync(current);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe directory');}
    catch(e) {if(e.code!=='ENOENT')throw e;try {fs.mkdirSync(current,{mode:0o700});}catch(x){if(x.code!=='EEXIST')throw x;}const s=fs.lstatSync(current);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe directory');}
  }
  const s=fs.lstatSync(absolute);
  if(process.platform!=='win32' && ((s.mode&0o077)!==0 || (process.geteuid && s.uid!==process.geteuid()))) throw Error('Private directory must be owned by service user and inaccessible to group and others');
}
function checkFile(file,allowMissing=false,max=MAX_STATE) {
  try {const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>=max)throw Error('Unsafe or oversized private file');if(process.platform!=='win32' && ((s.mode&0o077)!==0 || (process.geteuid&&s.uid!==process.geteuid())))throw Error('Unsafe private file permissions');return s;}
  catch(e){if(allowMissing && e.code==='ENOENT')return null;throw e;}
}
function readPrivate(file,max=MAX_STATE){secureDir(path.dirname(file));const checked=checkFile(file,false,max);const flags=fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0);const fd=fs.openSync(file,flags);try {const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>=max||s.dev!==checked.dev||s.ino!==checked.ino||(process.platform!=='win32'&&((s.mode&0o077)!==0||(process.geteuid&&s.uid!==process.geteuid()))))throw Error('Unsafe or oversized private file');return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}}
function writePrivate(file,data) {
  if(Buffer.byteLength(data)>=MAX_STATE)throw Error('Private file exceeds size limit');secureDir(path.dirname(file));checkFile(file,true);
  const temp=`${file}.${crypto.randomUUID()}.tmp`;let fd;
  try {fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;checkFile(file,true);fs.renameSync(temp,file);
    if(process.platform!=='win32'){let d;try{d=fs.openSync(path.dirname(file),'r');fs.fsyncSync(d);}finally{if(d!==undefined)fs.closeSync(d);}}
  } finally {if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch{}}
}
function readJson(file,fallback){try{return JSON.parse(readPrivate(file));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
class Store {
 constructor(dir){this.dir=path.resolve(dir);secureDir(this.dir);this.file=path.join(this.dir,'state.json');this.data=readJson(this.file,{schema:1,nodeId:crypto.randomUUID(),jobs:[],profiles:[],grants:[],audit:[],deviceRequests:[]});
  if(this.data.schema!==1||!Array.isArray(this.data.jobs)||!Array.isArray(this.data.profiles)||!Array.isArray(this.data.grants)||!Array.isArray(this.data.audit))throw Error('Invalid control-plane state');
  this.data.nodeId ||= crypto.randomUUID();this.data.deviceRequests ||= [];if(!Array.isArray(this.data.deviceRequests))throw Error('Invalid control-plane state');
  for(const job of this.data.jobs)if(['queued','running'].includes(job.state)){job.state='interrupted';job.updatedAt=new Date().toISOString();job.error={code:'E_INTERRUPTED',next:'核对实际状态后重新制定计划；不会自动重试。'};}
  this.save();
 }
 save(){writePrivate(this.file,JSON.stringify(this.data,null,2)+'\n');}
 audit(action,detail={}){this.data.audit.push({at:new Date().toISOString(),action,...detail});this.data.audit=this.data.audit.slice(-1000);}
}
module.exports={Store,secureDir,writePrivate,readJson,readPrivate,checkFile,MAX_STATE};
