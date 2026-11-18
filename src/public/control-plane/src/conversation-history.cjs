'use strict';
const fs=require('node:fs'),path=require('node:path');
const failure=()=>Object.assign(Error(),{code:'E_CONSOLE_STATE'});
function readEvents(file,{metadataOnly=false}={}){
 let fd;try{const parent=fs.lstatSync(path.dirname(file));if(parent.isSymbolicLink()||!parent.isDirectory())throw failure();fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>64*1024*1024)throw failure();let raw;if(metadataOnly){const bytes=Buffer.alloc(Math.min(st.size,16384));fs.readSync(fd,bytes,0,bytes.length,0);raw=bytes.toString('utf8');}else raw=fs.readFileSync(fd,'utf8');const complete=raw.slice(0,raw.lastIndexOf('\n')+1);return complete.trim()?complete.trim().split('\n').map(line=>JSON.parse(line)):[];}catch(e){if(e.code==='ENOENT')return [];throw failure();}finally{if(fd!==undefined)fs.closeSync(fd);}
}
function projectEvents(events,redact){
 const rows=[];let previous=null,toolRows=new Map();
 for(const e of events){
  if(e.type==='user'||e.type==='complete'){previous=null;toolRows=new Map();}
  if(!['user','message','tool','plan','failure','interrupted','delivery'].includes(e.type))continue;
  if(!Number.isSafeInteger(e.seq)||e.seq<1)continue;
  if(e.type==='message'&&e.requestId&&previous?.type==='message'&&previous.requestId===e.requestId){previous.chunks.push(e.text||'');previous.lastSeq=e.seq;continue;}
  const row={type:e.type,seq:e.seq,lastSeq:e.seq,at:e.at,title:redact(e.title||''),status:e.status||'',requestId:e.requestId,chunks:[e.text||e.code||'']};
  if(e.type==='tool'&&e.toolCallId){const key=String(e.requestId||'')+':'+e.toolCallId,old=toolRows.get(key);if(old){Object.assign(old,{title:row.title||old.title,status:row.status,lastSeq:e.seq,chunks:row.chunks});previous=null;continue;}toolRows.set(key,row);}
  rows.push(row);previous=row;
 }
 return rows.map(({chunks,requestId,...row})=>({...row,text:redact(chunks.join(''))}));
}
module.exports={readEvents,projectEvents};
