'use strict';
// Read-only presentation material from a pinned public repository. No checkout,
// build hooks, generated description, credentials or arbitrary network fetches.
const path = require('node:path').posix;
const JSON5 = require('json5');
const {repository,requestJson} = require('./discovery');
const {thumbnailPng,MAX_ICON_BYTES} = require('./icon-thumbnail');
const fail = code => Object.assign(new Error(code),{code});
function mediaUrl(value) {
  try {
    const u=new URL(value);
    const host=u.hostname;
    if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash||value.length>1200) return '';
    const allowed=['raw.githubusercontent.com','raw.gitcode.com','gitcode.com','gitee.com'].includes(host) ||
      host==='github.com'&&u.pathname.startsWith('/user-attachments/assets/') ||
      /^[a-z0-9-]+\.obs\.[a-z0-9-]+\.myhuaweicloud\.com$/.test(host);
    if(!allowed || !(/\.(?:png|jpe?g|gif|webp|mp4|webm)$/i.test(u.pathname)||host==='github.com'&&/^\/user-attachments\/assets\/[a-f0-9-]+$/i.test(u.pathname)))return '';
    return u.href;
  }catch{return '';}
}
function plain(value) {
  return value.replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
    .replace(/<[^>]*>/g,'').replace(/[`*]/g,'').replace(/(^|\s)_([^_]+)_(?=\s|$)/g,'$1$2').replace(/[\u0000-\u001f]/g,' ')
    .replace(/(?:bearer\s+\S+|(?:token|api[_-]?key|secret|password)\s*[:=]\s*\S+)/ig,'[已隐藏]').replace(/\s+/g,' ').trim();
}
function description(readme) {
  const intro=readme.replace(/```[\s\S]*?```/g,'').split(/^##\s/m)[0];
  const blocks=intro.split(/\n\s*\n/);
  return (blocks.filter(b=>!/^\s*(?:#|\||!\[|<img|<!--|\d+[.)]|[-*+]\s|>)/i.test(b))
    .map(plain).find(b=>b.length>=20&&!/^(?:https?:|版权|Copyright|©)/i.test(b)) ||
    plain(/^#\s+(.+)$/m.exec(readme)?.[1]||'')).slice(0,1000);
}
// Only expose user-facing sections. Build instructions and raw README commands
// remain in the source repository and are never executed or rendered as advice.
function introduction(readme) {
  const sections=readme.replace(/```[\s\S]*?```/g,'').split(/(?=^#{1,6}\s)/m);
  const collect=pattern=>{
    const values=[];
    for(const section of sections) {
      const [heading,...lines]=section.split('\n');
      if(!pattern.test(heading))continue;
      for(const line of lines) {
        if(!/^\s*(?:\d+[.)、]|[-*+])\s+/.test(line))continue;
        const value=plain(line.replace(/^\s*(?:\d+[.)、]|[-*+])\s+/,''));
        if(value.length>=8&&value.length<=300&&!values.includes(value))values.push(value);
      }
      if(values.length)break;
    }
    return values;
  };
  const technologies=[];
  for(const section of sections) {
    const [heading,...lines]=section.split('\n');
    if(!/技术(?:栈|方案|能力|架构)|技术选型/i.test(heading))continue;
    for(const line of lines) {
      if(!/^\s*\|/.test(line))continue;
      const cells=line.split('|').slice(1,-1).map(plain);
      if(cells.length<2||cells.some(v=>/^[-: ]+$/.test(v))||/层级|技术名称|模块.*技术/.test(cells[0]))continue;
      const value=cells.filter(Boolean).join('：');
      if(value.length>=8&&value.length<=300)technologies.push(value);
    }
    if(technologies.length)break;
  }
  return {description:description(readme),
    features:collect(/核心功能|主要功能|功能特点|功能特性|功能介绍|应用功能|特色功能/i).slice(0,8),
    technologies:technologies.slice(0,8),
    notes:collect(/边界说明|使用限制|注意事项|运行条件|使用说明/i).filter(v=>!/(?:bundleType|installationFree|构建产物|源码中|工程目录)/i.test(v)).slice(0,4)};
}
function relativeFile(base,value) {
  if(typeof value!=='string'||value.length>600||/[\\\u0000-\u001f?#]/.test(value)||value.startsWith('/')||/^[a-z]+:/i.test(value))return '';
  const resolved=path.normalize(path.join(base,value));
  return resolved==='..'||resolved.startsWith('../')?'':resolved;
}
function rawUrl(repo,commit,file) {
  const parts=file.split('/').map(encodeURIComponent).join('/');
  // GitCode /blobs/ takes the file blob SHA, not the repository commit.
  // Only its pinned contents API can supply the correct download URL.
  if(repo.host==='gitcode.com')return '';
  return repo.host==='github.com'?`https://raw.githubusercontent.com/${repo.owner}/${repo.name}/${commit}/${parts}`:
      `https://gitee.com/${repo.owner}/${repo.name}/raw/${commit}/${parts}`;
}
function readmeImages(readme) {
  const values=[];
  for(const match of readme.matchAll(/!\[([^\]]{0,120})\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^)]*["'])?\s*\)/g))
    values.push({caption:plain(match[1]),source:match[2]||match[3]});
  for(const match of readme.matchAll(/<img\b[^>]{0,1500}>/gi)) {
    const source=/\bsrc=["']([^"']+)["']/i.exec(match[0])?.[1];
    if(source)values.push({caption:plain(/\balt=["']([^"']*)["']/i.exec(match[0])?.[1]||'仓库预览'),source});
  }
  for(const match of readme.matchAll(/<(?:video|source)\b[^>]{0,1500}>/gi)) {const source=/\bsrc=["']([^"']+)["']/i.exec(match[0])?.[1];if(source)values.push({caption:'视频预览',source});}
  for(const match of readme.matchAll(/(?<!!)\[([^\]]{0,120})\]\((https:\/\/[^\s)]+\.(?:mp4|webm))\)/gi))values.push({caption:plain(match[1])||'视频预览',source:match[2]});
  return values.filter(v=>!/badge|shields\.io|license|build status|二维码|公众号/i.test(v.caption+' '+v.source)).slice(0,12);
}
// Header-only dimensions: no decoding, extra downloads or unbounded allocation.
function imageDimensions(bytes) {
  if(!Buffer.isBuffer(bytes))return {};
  let width=0,height=0;
  if(bytes.length>=24&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) {
    width=bytes.readUInt32BE(16);height=bytes.readUInt32BE(20);
  }else if(bytes.length>=10&&/^GIF8[79]a$/.test(bytes.toString('ascii',0,6))) {
    width=bytes.readUInt16LE(6);height=bytes.readUInt16LE(8);
  }else if(bytes.length>=12&&bytes[0]===255&&bytes[1]===216) {
    let offset=2;
    while(offset+4<=Math.min(bytes.length,65536)) {
      if(bytes[offset++]!==255)break;
      while(bytes[offset]===255)offset++;
      const marker=bytes[offset++];if(marker===217||marker===218)break;
      if(marker===1||marker>=208&&marker<=215)continue;
      if(offset+2>bytes.length)break;
      const size=bytes.readUInt16BE(offset);if(size<2||offset+size>bytes.length)break;
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&size>=7) {
        height=bytes.readUInt16BE(offset+3);width=bytes.readUInt16BE(offset+5);break;
      }
      offset+=size;
    }
  }else if(bytes.length>=30&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&bytes.toString('ascii',12,16)==='VP8X') {
    width=1+bytes.readUIntLE(24,3);height=1+bytes.readUIntLE(27,3);
  }
  return width>0&&height>0&&width<=32768&&height<=32768?{width,height}:{};
}
function iconType(file) {
  const b=file?.bytes;
  if(!b||b.length>MAX_ICON_BYTES)return '';
  const type=b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'png':
    b[0]===255&&b[1]===216&&b[2]===255?'jpeg':
    b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'?'webp':'';
  return type;
}
function iconData(file) {
  const type=iconType(file);
  if(type==='png') {const thumbnail=thumbnailPng(file.bytes,file.background);if(thumbnail)return 'data:image/png;base64,'+thumbnail.toString('base64');}
  return type&&file.bytes.length<=12000?'data:image/'+type+';base64,'+file.bytes.toString('base64'):'';
}
class SourcePresentationReader {
  constructor({fetchJson=requestJson,now=()=>new Date()}={}) {Object.assign(this,{fetchJson,now});}
  async read(project,{signal,includeIcon=true}={}) {
    const repo=repository(project.repository),commit=project.commit;
    if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit||''))throw fail('E_PROJECT_INPUT');
    const budget=AbortSignal.timeout(18000),active=signal?AbortSignal.any([signal,budget]):budget;
    const file=async(name,metadataOnly=false)=>{
      if(active.aborted)return null;
      const api=repo.host==='github.com'?'https://api.github.com':repo.host==='gitcode.com'?'https://api.gitcode.com/api/v5':'https://gitee.com/api/v5';
      try {
        const value=await this.fetchJson(`${api}/repos/${repo.owner}/${repo.name}/contents/${name.split('/').map(encodeURIComponent).join('/')}?ref=${commit}`,{signal:active});
        if(metadataOnly)return {bytes:Buffer.alloc(0),text:'',path:name,url:mediaUrl(value.download_url)||mediaUrl(rawUrl(repo,commit,name))};
        if(value.encoding!=='base64'||typeof value.content!=='string'||value.content.length>MAX_ICON_BYTES*2) return null;
        const bytes=Buffer.from(value.content,'base64');
        if(bytes.length>MAX_ICON_BYTES)return null;
        return {bytes,text:bytes.toString('utf8'),path:name,url:mediaUrl(value.download_url)||mediaUrl(rawUrl(repo,commit,name))};
      }catch{return null;}
    };
    const base=project.subPath||'';
    let readme=null;
    for(const name of [...new Set([path.join(base,'README.md'),'README.md',path.join(base,'README.zh-CN.md')])]) {
      readme=await file(name);if(readme)break;
    }
    let icon=null,iconPath='',iconRole='application';
    for(const root of includeIcon?[path.join(base,'AppScope'),path.join(base,'ohos/AppScope')]:[]) {
      const manifest=await file(root+'/app.json5');
      if(!manifest)continue;
      try {
        const name=/^\$media:([A-Za-z0-9_-]+)$/.exec(JSON5.parse(manifest.text).app?.icon||'')?.[1];
        if(name)for(const ext of ['png','jpg','webp']) {
          const candidate=await file(root+'/resources/base/media/'+name+'.'+ext);
          if(iconType(candidate)){icon=candidate;iconPath=candidate.path;break;}
        }
        if(name&&!icon) {
          for(const folder of [root+'/resources/base/media',path.join(base,'entry/src/main/resources/base/media')]) {
            const layer=await file(folder+'/'+name+'.json');
            if(!layer)continue;
            const foreground=/^\$media:([A-Za-z0-9_-]+)$/.exec(JSON5.parse(layer.text)['layered-image']?.foreground||'')?.[1];
            if(foreground) {
              const candidate=await file(folder+'/'+foreground+'.png');
              if(iconType(candidate)) {
                icon=candidate;iconPath=candidate.path;iconRole='foreground';
                const background=/^\$media:([A-Za-z0-9_-]+)$/.exec(JSON5.parse(layer.text)['layered-image']?.background||'')?.[1];
                if(background) {
                  const bg=await file(folder+'/'+background+'.png');
                  if(iconType(bg)==='png'){icon.background=bg.bytes;iconRole='layered';}
                }
                break;
              }
            }
          }
        }
      }catch{}
      if(icon)break;
    }
    if(!icon&&includeIcon) {
      const manifest=await file(path.join(base,'web/manifest.json'));
      try {
        const item=JSON.parse(manifest?.text||'{}').icons?.find(x=>x.type==='image/png'&&typeof x.src==='string');
        const name=item&&relativeFile(path.join(base,'web'),item.src);
        if(name){const candidate=await file(name);if(iconType(candidate)){icon=candidate;iconPath=name;}}
      }catch{}
    }
    const previews=[];
    for(const image of readmeImages(readme?.text||'')) {
      const relative=relativeFile(path.dirname(readme?.path||'README.md'),image.source);
      const resolved=relative&&repo.host==='gitcode.com'?await file(relative,/\.(mp4|webm)$/i.test(relative)):null;
      const url=mediaUrl(relative?(repo.host==='gitcode.com'?resolved?.url:rawUrl(repo,commit,relative)):image.source);
      if(!url||previews.some(x=>x.url===url)||previews.length>=6)continue;
      previews.push({url,caption:image.caption.slice(0,100)||'仓库预览',kind:/\.(mp4|webm)$/i.test(url)?'video':/\.gif$/i.test(url)?'animation':'image',external:!relative,...imageDimensions(resolved?.bytes)});
    }
    if(signal?.aborted)throw fail('E_TASK_CANCELLED');
    const result={version:1,repository:project.repository,commit,checkedAt:this.now().toISOString(),
      status:readme||icon?'available':'unavailable',...(!readme&&!icon?{code:budget.aborted?'E_SOURCE_PRESENTATION_TIMEOUT':'E_SOURCE_PRESENTATION_UNAVAILABLE'}:{}),
      summary:description(readme?.text||''),detailSchema:1,...introduction(readme?.text||''),readmePath:readme?.path||'',
      iconDataUri:iconData(icon),iconUrl:icon?.url||'',iconPath,iconRole,previews,
      ...(budget.aborted?{partial:true}:{})};
    if(Buffer.byteLength(JSON.stringify(result))>12000)result.iconDataUri='';
    while(Buffer.byteLength(JSON.stringify(result))>12000&&result.features.length)result.features.pop();
    while(Buffer.byteLength(JSON.stringify(result))>12000&&result.technologies.length)result.technologies.pop();
    while(Buffer.byteLength(JSON.stringify(result))>12000&&result.previews.length)result.previews.pop();
    return result;
  }
}
module.exports={SourcePresentationReader,mediaUrl,description,introduction,readmeImages,imageDimensions};
