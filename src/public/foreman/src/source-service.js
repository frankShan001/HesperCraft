'use strict';
const fs=require('node:fs/promises'),constants=require('node:fs').constants,path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {TextDecoder}=require('node:util');
const JSON5=require('node:module').createRequire(require.resolve('../../catalog/src/source-review'))('json5');
const storage=require('./source-export-storage');
const {validSourceRef}=require('./tasks');
const MANAGED=/^(?:entry\/src\/main\/ets\/pages\/[A-Za-z][A-Za-z0-9_]*\.ets|entry\/src\/main\/resources\/base\/element\/(?:string|color)\.json|entry\/src\/main\/resources\/rawfile\/launcher_design\.json)$/;
const TEMPLATE=path.resolve(__dirname,'../templates/personal-tool');
const EXPORTER=path.resolve(__dirname,'../../delivery/harmony_delivery/export_source.py');
const {designPath,mediaPaths,renderIcon}=require('./launcher-icon');
const TEMPLATE_FILES=['hvigorfile.ts','hvigor/hvigor-config.json5','oh-package.json5','entry/hvigorfile.ts','entry/oh-package.json5','entry/obfuscation-rules.txt','entry/build-profile.json5','entry/src/main/module.json5','entry/src/main/ets/entryability/EntryAbility.ets','entry/src/main/resources/base/profile/main_pages.json','entry/src/main/resources/base/media/app_icon.png','AppScope/resources/base/media/app_icon.png','AppScope/resources/base/element/string.json','build-profile.json5'];
const SECRET=/(?:-----BEGIN (?:[A-Z ]*PRIVATE KEY|CERTIFICATE)-----|\b(?:sk-proj-|sk-)[A-Za-z0-9_-]{16,}|\b(?:password|passwd|secret|token|api[_-]?key|private[_-]?key)["']?\s*[:=]\s*["'][^"'\r\n]{8,}["']|\bBearer\s+[A-Za-z0-9._~+\/-]{16,})/i;
function fail(code,message){return Object.assign(new Error(message),{code});}
function validId(v){return typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);}
function sha(v){return crypto.createHash('sha256').update(v).digest('hex');}
function positive(v,max,allowZero=false){return Number.isSafeInteger(v)&&v>=(allowZero?0:1)&&v<=max;}
function image(bytes){return bytes.length>=12&&(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff||['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii'))||bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP');}
const HOST_PATH=/(?:[A-Za-z]:\\+|\/(?:home|root|opt|Users)\/)/;
function containsHostPath(bytes,text){
  if(text||!bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return HOST_PATH.test(bytes.toString('utf8'));
  // PNG image streams contain arbitrary compressed bytes, not filesystem paths.
  // Continue checking metadata and trailing bytes; precise credential patterns
  // are independently checked against every byte, including image streams.
  let at=8;
  while(at+12<=bytes.length){
    const size=bytes.readUInt32BE(at),end=at+12+size;
    if(end>bytes.length)return HOST_PATH.test(bytes.subarray(at).toString('utf8'));
    const type=bytes.subarray(at+4,at+8).toString('ascii');
    if(!['IHDR','IDAT','fdAT','IEND'].includes(type)&&HOST_PATH.test(bytes.subarray(at+8,end-4).toString('utf8')))return true;
    at=end;
  }
  return HOST_PATH.test(bytes.subarray(at).toString('utf8'));
}
function safeProfile(bytes){let value;try{value=JSON5.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!value||typeof value!=='object'||Array.isArray(value))throw Error();}catch{throw fail('E_SOURCE_ENCODING','工程构建配置无效。');}const clean=(v,depth=0)=>{if(depth>64)throw fail('E_SOURCE_LIMIT','工程配置层级过深。');if(Array.isArray(v)){for(const item of v)clean(item,depth+1);}else if(v&&typeof v==='object'){for(const key of Object.keys(v)){if(['signingConfigs','signingConfig'].includes(key))delete v[key];else if(/^(?:storeFile|certpath|keyAlias|storePassword|keyPassword)$/i.test(key))throw fail('E_SOURCE_SECRET','工程配置包含签名材料。');else clean(v[key],depth+1);}}};clean(value);return Buffer.from(JSON.stringify(value,null,2)+'\n');}
async function fixedFiles(root){const files=[];let total=0,visited=0;const excluded=new Set(['.git','build','oh_modules','node_modules','.hvigor','.idea','.gradle','dist','coverage']);
  async function walk(dir,prefix='',depth=0){if(depth>64)throw fail('E_SOURCE_LIMIT','源码目录层级超限。');const names=await fs.readdir(dir,{withFileTypes:true});for(const item of names.sort((a,b)=>a.name.localeCompare(b.name,'en'))){if(++visited>20000)throw fail('E_SOURCE_LIMIT','源码项目范围超限。');const rel=prefix?prefix+'/'+item.name:item.name,lower=item.name.toLowerCase();if(excluded.has(lower))continue;if(rel.length>1024||!/^[A-Za-z0-9_./-]+$/.test(rel)||item.name==='.'||item.name==='..')throw fail('E_SOURCE_PATH','源码文件路径不支持安全导出。');if(['.ssh','.config','.aws','.gnupg','.npmrc','.netrc','.gitconfig','.env'].includes(lower)||lower.startsWith('.env.')||/\.(p12|p7b|pem|key|pfx|jks|keystore|cer)$/i.test(lower))throw fail('E_SOURCE_SECRET','源码包含凭据或签名材料，请移除后再导出。');const target=path.join(dir,item.name),st=await fs.lstat(target);if(st.isSymbolicLink())throw fail('E_SOURCE_PATH','源码包含链接。');if(st.isDirectory()){await walk(target,rel,depth+1);continue;}if(!st.isFile()||st.nlink!==1)throw fail('E_SOURCE_PATH','源码包含不支持的文件。');if(files.length>=500)throw fail('E_SOURCE_LIMIT','源码文件数量超限。');let bytes=await safeFile(root,rel);if(lower==='build-profile.json5')bytes=safeProfile(bytes);const decoded=bytes.toString('utf8');if(SECRET.test(decoded))throw fail('E_SOURCE_SECRET','源码可能包含私密材料，请移除后再导出。');let text=true;try{if(bytes.includes(0))throw Error();new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{if(!image(bytes))throw fail('E_SOURCE_ENCODING','源码包含不支持的二进制文件。');text=false;}if(containsHostPath(bytes,text))throw fail('E_SOURCE_SECRET','源码可能包含私密路径，请移除后再导出。');total+=bytes.length;if(total>8*1024*1024)throw fail('E_SOURCE_LIMIT','源码总大小超出允许范围。');files.push({path:rel,sha256:sha(bytes),bytes,text});}}
  await walk(root);if(!files.length)throw fail('E_SOURCE_BASELINE','固定源码为空。');return files;}
async function noLinks(target){const absolute=path.resolve(target), parsed=path.parse(absolute);let part=parsed.root;for(const name of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)){part=path.join(part,name);const stat=await fs.lstat(part);if(stat.isSymbolicLink())throw fail('E_SOURCE_PATH','源码路径包含链接。');}return absolute;}
async function safeFile(base,rel,max=2*1024*1024){const pieces=rel.split('/');if(pieces.some(x=>!x||x==='.'||x==='..'))throw fail('E_SOURCE_PATH','源码路径无效。');let cursor=base;for(const piece of pieces){cursor=path.join(cursor,piece);const stat=await fs.lstat(cursor);if(stat.isSymbolicLink())throw fail('E_SOURCE_PATH','源码路径包含链接。');}const before=await fs.lstat(cursor);if(!before.isFile()||before.nlink!==1||before.size>max)throw fail('E_SOURCE_PATH','源码文件不可用。');const fh=await fs.open(cursor,constants.O_RDONLY|(constants.O_NOFOLLOW||0));try{const stat=await fh.stat();if(!stat.isFile()||stat.nlink!==1||stat.size>max||stat.dev!==before.dev||stat.ino!==before.ino)throw fail('E_SOURCE_PATH','源码文件已变化。');return await fh.readFile();}finally{await fh.close();}}
function execute(python,args,input){return new Promise((resolve,reject)=>{const child=spawn(python,args,{shell:false,windowsHide:true,stdio:['pipe','ignore','ignore']});let done=false,timedOut=false,launchError=false,grace;const finish=e=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(grace);e?reject(e):resolve();};const timer=setTimeout(()=>{timedOut=true;child.kill();grace=setTimeout(()=>finish(Object.assign(fail('E_EXPORT_TOOL','导出工具退出状态不明，门禁需人工检查。'),{childClosed:false})),5000);},30000);child.on('error',()=>{launchError=true;});child.on('close',code=>finish(timedOut?Object.assign(fail('E_EXPORT_TOOL','导出工具超时。'),{childClosed:true}):launchError||code!==0?Object.assign(fail('E_EXPORT_TOOL','导出工具未完成。'),{childClosed:true}):null));child.stdin.on('error',()=>{});child.stdin.end(input);});}
class SourceService {
  constructor({store,directory,workspaceRoot,python,command,getAppName,sourceReader,nativeSourceReader,httpExports}={}){if(!store||!directory||!workspaceRoot)throw fail('E_SOURCE_CONFIG','源码服务配置不完整。');this.store=store;this.directory=path.resolve(directory);this.workspaceRoot=path.resolve(workspaceRoot);this.python=python||process.env.PYTHON||(process.platform==='win32'?'py':'python3');this.command=command||execute;this.getAppName=getAppName;this.sourceReader=sourceReader;this.nativeSourceReader=nativeSourceReader;this.pythonArgs=!python&&process.platform==='win32'?['-3']:[];this.downloadBuffers=new Map();this.httpExports=httpExports?new (require('./source-http-exports').SourceHttpExports)(httpExports):null;}
  async workspace(req){const a=req.args;if(!validId(a.appId)||(a.taskId!==undefined&&!validId(a.taskId)))throw fail('E_SOURCE_INPUT','应用或任务标识无效。');let tasks;try{tasks=this.store.list(req.ownerId,req.deviceId,0);}catch{throw fail('E_SOURCE_TASK','无法读取任务记录。');}const matching=tasks.filter(t=>t.ownerId===req.ownerId&&t.deviceId===req.deviceId&&t.state==='succeeded'&&t.artifact?.appId===a.appId&&(!a.taskId||t.taskId===a.taskId));matching.sort((x,y)=>(y.artifact?.versionCode||0)-(x.artifact?.versionCode||0)||y.seq-x.seq);let task=matching[0],artifact=task?.artifact;
    if(!task||!artifact||!Number.isSafeInteger(artifact.versionCode)||artifact.versionCode<1||typeof artifact.versionName!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(artifact.versionName)||typeof artifact.bundleName!=='string'||!/^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(artifact.bundleName))throw fail('E_SOURCE_TASK','没有可验证的成功源码版本。');
    if(task.kind==='workspace_install'&&artifact.nativeSourceRef){
      if(typeof this.nativeSourceReader!=='function'||task.appId!==a.appId||task.result?.appId!==a.appId||task.result.bundleName!==artifact.bundleName||task.result.versionCode!==artifact.versionCode||task.result.versionName!==artifact.versionName)throw fail('E_SOURCE_TASK','固定源码与安装记录不一致。');
      const files=await this.nativeSourceReader(task,{ownerId:req.ownerId,deviceId:req.deviceId},async root=>{await noLinks(root);return fixedFiles(root);});
      return {task,artifact,files,fixedSource:true};
    }
    if(task.kind==='workspace_install'){
      if(!task.sourceRef&&!task.baseTaskId)throw fail('E_SOURCE_TASK','此旧安装记录未保存固定源码基线。已有应用和工程保留，请在原工程正式构建新版本后再导出。');
      const seen=new Set();
      while(task.kind==='workspace_install'&&!task.sourceRef){
        if(seen.has(task.taskId)||seen.size>=32||!validId(task.baseTaskId)||task.appId!==a.appId||task.result?.appId!==a.appId||task.result.bundleName!==artifact.bundleName||task.result.versionCode!==artifact.versionCode||task.result.versionName!==artifact.versionName)throw fail('E_SOURCE_TASK','安装记录与原始源码版本不一致。');
        seen.add(task.taskId);
        const base=tasks.find(t=>t.taskId===task.baseTaskId&&t.ownerId===req.ownerId&&t.deviceId===req.deviceId&&t.state==='succeeded'&&t.artifact?.appId===a.appId);
        const files=v=>Array.isArray(v)?JSON.stringify(v.map(f=>[f?.path,f?.sha256]).sort((x,y)=>String(x[0]).localeCompare(String(y[0])))):null;
        if(!base||base.artifact.bundleName!==artifact.bundleName||base.artifact.versionCode!==artifact.versionCode||base.artifact.versionName!==artifact.versionName||!files(artifact.sourceFiles)||files(base.artifact.sourceFiles)!==files(artifact.sourceFiles))throw fail('E_SOURCE_TASK','安装记录与原始源码版本不一致。');
        task=base;artifact=base.artifact;
      }
    }
    if(task.kind==='external_install'||task.kind==='workspace_install'){
      if(typeof this.sourceReader!=='function'||!validSourceRef(task.sourceRef)||task.appId!==a.appId||task.result?.appId!==a.appId||task.result.bundleName!==artifact.bundleName||task.result.versionCode!==artifact.versionCode||task.result.versionName!==artifact.versionName)throw fail('E_SOURCE_TASK','固定源码与安装记录不一致。');
      const files=await this.sourceReader(task,{ownerId:req.ownerId,deviceId:req.deviceId},async current=>{await noLinks(current);return fixedFiles(current);});
      return {task,artifact,files,fixedSource:true};
    }
    if(!Array.isArray(artifact.sourceFiles)||artifact.sourceFiles.length<1||artifact.sourceFiles.length>32)throw fail('E_SOURCE_TASK','没有可验证的成功源码版本。');
    const workspace=path.resolve(task.workspace||'');if(path.dirname(workspace)!==this.workspaceRoot||!path.basename(workspace).startsWith(task.taskId+'-'))throw fail('E_SOURCE_PATH','源码工作区无效。');try{await noLinks(this.workspaceRoot);await noLinks(workspace);if(!(await fs.lstat(this.workspaceRoot)).isDirectory()||!(await fs.lstat(workspace)).isDirectory()||path.dirname(await fs.realpath(workspace))!==await fs.realpath(this.workspaceRoot))throw Error();}catch(e){if(e.code==='E_SOURCE_PATH')throw e;throw fail('E_SOURCE_PATH','源码工作区不可用。');}
    const files=[],seen=new Set();let totalBytes=0;for(const item of artifact.sourceFiles){if(!item||typeof item.path!=='string'||!MANAGED.test(item.path)||!/^[a-f0-9]{64}$/.test(item.sha256||'')||seen.has(item.path))throw fail('E_SOURCE_BASELINE','源码基线无效。');seen.add(item.path);let bytes;try{bytes=await safeFile(workspace,item.path,64*1024);}catch(e){if(e.code==='E_SOURCE_PATH')throw e;throw fail('E_SOURCE_BASELINE','源码文件不可读取。');}totalBytes+=bytes.length;if(totalBytes>128*1024)throw fail('E_SOURCE_LIMIT','源码总大小超出允许范围。');if(sha(bytes)!==item.sha256)throw fail('E_SOURCE_CHANGED','源码与成功版本不一致。');try{new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw fail('E_SOURCE_ENCODING','源码不是有效 UTF-8。');}files.push({path:item.path,sha256:item.sha256,bytes});}
    if(!seen.has('entry/src/main/ets/pages/Index.ets'))throw fail('E_SOURCE_BASELINE','缺少应用主页面。');return {task,artifact,files};
  }
  async handle(req){if(!req||!validId(req.ownerId)||!validId(req.deviceId)||!validId(req.requestId)||!req.args||typeof req.args!=='object'||Array.isArray(req.args))throw fail('E_SOURCE_INPUT','请求无效。');const a=req.args;if(req.op==='source.download')return this.download(req);if(!['source.list','source.read','source.export','source.share'].includes(req.op))throw fail('E_SOURCE_OP','不支持该源码操作。');const source=await this.workspace(req);
    if(req.op==='source.list'){
      const raw=a.cursor===undefined?0:a.cursor, cursor=typeof raw==='string'&&/^(?:0|[1-9]\d*)$/.test(raw)?Number(raw):raw,limit=a.limit===undefined?20:a.limit;
      if(!Number.isSafeInteger(cursor)||cursor<0||cursor>source.files.length||!Number.isSafeInteger(limit)||limit<1||limit>30)throw fail('E_SOURCE_INPUT','源码列表分页参数无效。');
      const items=[];let next=cursor;
      while(next<source.files.length&&items.length<limit){const f=source.files[next],item={path:f.path,sha256:f.sha256,bytes:f.bytes.length},candidate=[...items,item];if(Buffer.byteLength(JSON.stringify({items:candidate,hasMore:true,nextCursor:next+1}),'utf8')>=16*1024){if(!items.length)throw fail('E_SOURCE_LIMIT','源码列表条目超出传输限制。');break;}items.push(item);next++;}
      return {items,hasMore:next<source.files.length,nextCursor:next<source.files.length?next:null};
    }
    if(req.op==='source.read'){const file=source.files.find(f=>f.path===a.path);if(!file)throw fail('E_SOURCE_PATH','该文件不在可查看源码范围。');if(file.text===false)throw fail('E_SOURCE_ENCODING','二进制资源不能按文本查看。');const offset=a.offset===undefined?0:a.offset,limit=a.limit===undefined?8192:a.limit;if(!positive(offset,file.bytes.length,true)||!positive(limit,8192)||offset<file.bytes.length&&(file.bytes[offset]&0xc0)===0x80)throw fail('E_SOURCE_OFFSET','源码读取位置无效。');let end=Math.min(offset+limit,file.bytes.length);while(end<file.bytes.length&&(file.bytes[end]&0xc0)===0x80)end--;if(end===offset&&end<file.bytes.length)throw fail('E_SOURCE_OFFSET','分块长度不足以容纳一个字符。');return {path:file.path,content:file.bytes.subarray(offset,end).toString('utf8'),sha256:file.sha256,nextOffset:end,hasMore:end<file.bytes.length};}
    return this.export(req,source,req.op==='source.share');
  }
  async initDirectory(){try{await fs.mkdir(this.directory,{recursive:true,mode:0o700});await noLinks(this.directory);const stat=await fs.lstat(this.directory);if(!stat.isDirectory()||(process.platform!=='win32'&&(stat.mode&0o077)!==0))throw Error();}catch{throw fail('E_EXPORT_STORAGE','源码导出目录不可用。');}}
  async exportFiles(req,source){if(source.fixedSource)return source.files.map(f=>{if(SECRET.test(f.bytes.toString('utf8')))throw fail('E_SOURCE_SECRET','源码可能包含私密材料，请移除后再导出。');return {path:f.path,base64:f.bytes.toString('base64')};});for(const required of ['entry/src/main/resources/base/element/string.json','entry/src/main/resources/base/element/color.json'])if(!source.files.some(f=>f.path===required))throw fail('E_EXPORT_TEMPLATE','可导出的工程缺少已验证资源。');const files=[];for(const f of source.files){if(SECRET.test(f.bytes.toString('utf8')))throw fail('E_SOURCE_SECRET','源码可能包含私密材料，请移除后再导出。');files.push({path:f.path,base64:f.bytes.toString('base64')});}
    try{await noLinks(TEMPLATE);for(const rel of TEMPLATE_FILES){let bytes=await safeFile(TEMPLATE,rel);if(mediaPaths.includes(rel)){
      const design=source.files.find(f=>f.path===designPath);
      if(design) bytes=renderIcon(design.bytes.toString('utf8'));
    }if(rel!=='build-profile.json5'){const actual=await safeFile(source.task.workspace,rel);if(!actual.equals(bytes)){
      if(rel!=='AppScope/resources/base/element/string.json'||typeof this.getAppName!=='function')throw fail('E_EXPORT_TEMPLATE','当前工程与可导出的公开模板不一致。');
      let name;try{name=await this.getAppName(source.artifact.appId,{ownerId:req.ownerId,deviceId:req.deviceId});}catch{throw fail('E_EXPORT_TEMPLATE','无法核验应用名称。');}
      if(typeof name!=='string'||!name.trim()||name!==name.trim()||name.length>60||/[\u0000-\u001f]/.test(name)||SECRET.test(name))throw fail('E_EXPORT_TEMPLATE','应用名称不符合导出要求。');
      let expected;try{const template=JSON.parse(bytes.toString('utf8'));if(!template||!Array.isArray(template.string)||template.string.filter(x=>x?.name==='app_name').length!==1)throw Error();template.string.find(x=>x.name==='app_name').value=name;expected=Buffer.from(JSON.stringify(template,null,2)+'\n');}catch{throw fail('E_EXPORT_TEMPLATE','公开应用名称模板无效。');}
      if(!actual.equals(expected))throw fail('E_EXPORT_TEMPLATE','应用名称资源与已登记应用不一致。');bytes=actual;
    }}if(!rel.endsWith('.png')&&SECRET.test(bytes.toString('utf8')))throw fail('E_SOURCE_SECRET','工程模板可能包含私密材料。');files.push({path:rel,base64:bytes.toString('base64')});}const template=JSON.parse((await safeFile(TEMPLATE,'AppScope/app.json5')).toString('utf8'));template.app.bundleName=source.artifact.bundleName;template.app.versionCode=source.artifact.versionCode;template.app.versionName=source.artifact.versionName;files.push({path:'AppScope/app.json5',base64:Buffer.from(JSON.stringify(template,null,2)+'\n').toString('base64')});}catch(e){if(e.code?.startsWith('E_'))throw e;throw fail('E_EXPORT_TEMPLATE','公开工程模板不可用。');}
    return files;
  }
  async export(req,source,sharing){await this.initDirectory();const files=await this.exportFiles(req,source);
    if(files.length>500)throw fail('E_EXPORT_LIMIT','导出文件数量超限。');const token=crypto.randomBytes(32).toString('hex'),key=sha(token),zip=path.join(this.directory,key+'.zip'),meta=path.join(this.directory,key+'.json');const lock=await storage.acquire(this.directory);let uncertain=false,created=false,commandComplete=false;try{await storage.inspect(this.directory,lock);created=true;await this.command(this.python,[...this.pythonArgs,EXPORTER,zip],JSON.stringify({files}));commandComplete=true;const checked=await storage.regular(zip,storage.ZIP_MAX);await fs.chmod(zip,0o600);const data=checked.bytes;const info={version:1,ownerId:req.ownerId,deviceId:req.deviceId,expires:Date.now()+86400000,sha256:sha(data),totalBytes:data.length,fileName:'harmony-source.zip',appId:source.artifact.appId,taskId:source.task.taskId,bundleName:source.artifact.bundleName,versionCode:source.artifact.versionCode,versionName:source.artifact.versionName};const h=await fs.open(meta,'wx',0o600);try{await h.writeFile(JSON.stringify(info));await h.sync();}finally{await h.close();}const result={downloadToken:token,sha256:info.sha256,totalBytes:info.totalBytes,fileName:info.fileName,expiresAt:info.expires};if(this.httpExports)result.http=await this.httpExports.publish({token,bytes:data,info,clientDeviceId:require('./device-context').current()||req.deviceId});if(sharing)result.manifest={appId:info.appId,taskId:info.taskId,bundleName:info.bundleName,versionCode:info.versionCode,versionName:info.versionName,files:source.files.map(f=>({path:f.path,sha256:f.sha256,bytes:f.bytes.length}))};return result;}catch(e){uncertain=created&&!commandComplete&&e.childClosed!==true;if(created&&!uncertain){await storage.removeOwn(zip);await storage.removeOwn(meta);}if(e.code?.startsWith('E_'))throw e;throw fail('E_EXPORT_FAILED','源码导出未完成。');}finally{if(!uncertain)await storage.release(lock);}}
  async downloadBytes(key,zip,info) {
    const stat=await fs.lstat(zip);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==info.totalBytes)throw Error('changed export');
    const stamp=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs,stat.mode].join(':');
    let entry=this.downloadBuffers.get(key);
    if(entry&&entry.stamp===stamp&&entry.sha256===info.sha256&&entry.expires===info.expires)return entry.data||await entry.promise;
    entry={stamp,sha256:info.sha256,expires:info.expires};this.downloadBuffers.set(key,entry);
    entry.promise=(async()=>{
      const checked=await storage.regular(zip,storage.ZIP_MAX),bytes=checked.bytes;
      if(bytes.length!==info.totalBytes||sha(bytes)!==info.sha256)throw Error('export digest');
      entry.data=bytes;
      let total=0;for(const [id,value]of [...this.downloadBuffers].reverse()){
        if(value.expires<=Date.now()||value.data&&(total+=value.data.length)>12*1024*1024)this.downloadBuffers.delete(id);
      }
      return bytes;
    })();
    try{return await entry.promise;}catch(error){if(this.downloadBuffers.get(key)===entry)this.downloadBuffers.delete(key);throw error;}finally{delete entry.promise;}
  }
  async download(req){await this.initDirectory();const a=req.args;if(typeof a.downloadToken!=='string'||!/^[a-f0-9]{64}$/.test(a.downloadToken))throw fail('E_DOWNLOAD_TOKEN','下载令牌无效。');const key=sha(a.downloadToken),meta=path.join(this.directory,key+'.json'),zip=path.join(this.directory,key+'.zip');let info,bytes;try{info=JSON.parse((await safeFile(this.directory,key+'.json',8192)).toString('utf8'));if(info.version!==1||info.ownerId!==req.ownerId||info.deviceId!==req.deviceId||!Number.isSafeInteger(info.expires)||info.expires<=Date.now()||!/^[a-f0-9]{64}$/.test(info.sha256||'')||!positive(info.totalBytes,10*1024*1024)||info.fileName!=='harmony-source.zip')throw Error();bytes=await this.downloadBytes(key,zip,info);}catch{throw fail('E_DOWNLOAD_TOKEN','下载令牌已失效或导出文件不可用。');}const offset=a.offset===undefined?0:a.offset;if(!positive(offset,bytes.length,true))throw fail('E_SOURCE_OFFSET','下载位置无效。');const end=Math.min(offset+9*1024,bytes.length);return {contentBase64:bytes.subarray(offset,end).toString('base64'),offset,nextOffset:end,hasMore:end<bytes.length,sha256:info.sha256,fileName:info.fileName,totalBytes:info.totalBytes};}
}
module.exports={SourceService};
