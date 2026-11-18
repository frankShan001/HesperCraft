#!/usr/bin/env python3
"""Fetch a pinned Docker Official Node manifest and produce a verified OCI archive on a developer PC."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tarfile
import tempfile
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler

class SafeRedirect(HTTPRedirectHandler):
 def redirect_request(self, req, fp, code, msg, headers, newurl):
  if urlsplit(newurl).scheme!='https':raise ValueError('E_OCI_REDIRECT')
  redirected=super().redirect_request(req,fp,code,msg,headers,newurl)
  if redirected and urlsplit(req.full_url).netloc.lower()!=urlsplit(newurl).netloc.lower():
   redirected.remove_header('Authorization');redirected.remove_header('authorization')
  return redirected
class Response:
 def __init__(self,stream):self.stream=stream;self._content=None
 def __enter__(self):return self
 def __exit__(self,*args):self.stream.close()
 def raise_for_status(self):pass
 @property
 def content(self):
  if self._content is None:
   self._content=self.stream.read(1024*1024+1);self.stream.close()
   if len(self._content)>1024*1024:raise ValueError('E_OCI_SIZE')
  return self._content
 def json(self):return json.loads(self.content)
 def iter_content(self,chunk_size):
  while True:
   chunk=self.stream.read(chunk_size)
   if not chunk:return
   yield chunk
class Session:
 def __init__(self):self.opener=build_opener(SafeRedirect())
 def get(self,url,params=None,headers=None,timeout=None,**_):
  if params:url+='?'+urlencode(params)
  seconds=max(timeout) if isinstance(timeout,tuple) else timeout
  return Response(self.opener.open(Request(url,headers=headers or {}),timeout=seconds))

REGISTRY='https://registry-1.docker.io/v2/library/node/'
AUTH='https://auth.docker.io/token'
DIGEST=re.compile(r'^sha256:[a-f0-9]{64}$')
MAX_BLOB=2*1024**3
MANIFEST_TYPES=('application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json')
LAYER_TYPES=('application/vnd.oci.image.layer.v1.tar+gzip','application/vnd.docker.image.rootfs.diff.tar.gzip',
             'application/vnd.oci.image.layer.v1.tar','application/vnd.docker.image.rootfs.diff.tar')
def fail(code):raise ValueError(code)
def checked_descriptor(value,allowed):
 if not isinstance(value,dict) or not DIGEST.fullmatch(value.get('digest','')) or type(value.get('size'))!=int or not 0<value['size']<=MAX_BLOB or value.get('mediaType') not in allowed:fail('E_OCI_DESCRIPTOR')
 return value

def hash_file(file):
 h=hashlib.sha256()
 with open(file,'rb') as f:
  for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
 return h.hexdigest()

def fetch(digest,arch,output,session=None,resume=False):
 if not DIGEST.fullmatch(digest or '') or arch not in ('amd64','arm64'):fail('E_OCI_INPUT')
 original=Path(output).absolute()
 if any(p.is_symlink() for p in (original,*original.parents)):fail('E_OCI_OUTPUT')
 out=original.resolve()
 if not out.is_dir() or (not resume and any(out.iterdir())):fail('E_OCI_OUTPUT')
 if resume and any(p.name not in ('blobs',) for p in out.iterdir()):fail('E_OCI_OUTPUT')
 session=session or Session()
 token_response=session.get(AUTH,params={'service':'registry.docker.io','scope':'repository:library/node:pull'},timeout=(15,45));token_response.raise_for_status()
 token=token_response.json().get('token')
 if not isinstance(token,str) or not token or len(token)>8192:fail('E_OCI_AUTH')
 headers={'Authorization':'Bearer '+token,'Accept':', '.join(MANIFEST_TYPES)}
 response=session.get(REGISTRY+'manifests/'+digest,headers=headers,timeout=(15,60));response.raise_for_status()
 raw=response.content
 if len(raw)>1024*1024 or hashlib.sha256(raw).hexdigest()!=digest[7:]:fail('E_OCI_MANIFEST_HASH')
 try:manifest=json.loads(raw)
 except ValueError:fail('E_OCI_MANIFEST')
 if not isinstance(manifest,dict) or manifest.get('schemaVersion')!=2 or manifest.get('mediaType') not in MANIFEST_TYPES or not isinstance(manifest.get('layers'),list) or not 1<=len(manifest['layers'])<=64:fail('E_OCI_MANIFEST')
 config=checked_descriptor(manifest.get('config'),('application/vnd.oci.image.config.v1+json','application/vnd.docker.container.image.v1+json'))
 layers=[checked_descriptor(x,LAYER_TYPES) for x in manifest['layers']]
 if sum(x['size'] for x in layers)>3*1024**3:fail('E_OCI_SIZE')
 blobs=out/'blobs'/'sha256';blobs.mkdir(parents=True,exist_ok=resume)
 if any(p.is_symlink() for p in (out/'blobs',blobs)):fail('E_OCI_OUTPUT')
 (blobs/digest[7:]).write_bytes(raw)
 for item in [config,*layers]:
  target=blobs/item['digest'][7:]
  if target.is_symlink() or (target.exists() and not target.is_file()):fail('E_OCI_OUTPUT')
  if resume and target.exists() and target.stat().st_size==item['size'] and hash_file(target)==item['digest'][7:]:continue
  with session.get(REGISTRY+'blobs/'+item['digest'],headers={'Authorization':'Bearer '+token},timeout=(15,120),stream=True,allow_redirects=True) as r:
   r.raise_for_status();h=hashlib.sha256();size=0
   with target.open('wb' if resume else 'xb') as f:
    for part in r.iter_content(chunk_size=1024*1024):
     if not part:continue
     size+=len(part)
     if size>item['size']:fail('E_OCI_BLOB_SIZE')
     h.update(part);f.write(part)
   if size!=item['size'] or h.hexdigest()!=item['digest'][7:]:fail('E_OCI_BLOB_HASH')
 expected={digest[7:],*(item['digest'][7:] for item in [config,*layers])}
 if any(p.is_symlink() or not p.is_file() or p.name not in expected for p in blobs.iterdir()):fail('E_OCI_OUTPUT')
 try:cfg=json.loads((blobs/config['digest'][7:]).read_bytes())
 except ValueError:fail('E_OCI_CONFIG')
 if cfg.get('os')!='linux' or cfg.get('architecture')!=arch:fail('E_OCI_PLATFORM')
 (out/'oci-layout').write_text('{"imageLayoutVersion":"1.0.0"}\n',encoding='utf8')
 index={'schemaVersion':2,'mediaType':'application/vnd.oci.image.index.v1+json','manifests':[{'mediaType':manifest['mediaType'],'digest':digest,'size':len(raw),'platform':{'os':'linux','architecture':arch},'annotations':{'org.opencontainers.image.ref.name':'harmony-ai-runtime'}}]}
 (out/'index.json').write_text(json.dumps(index,separators=(',',':'))+'\n',encoding='utf8')
 archive=out/'ai-runtime.oci.tar'
 with tarfile.open(archive,'x') as tar:
  for file in [out/'oci-layout',out/'index.json',*(blobs/name for name in sorted(p.name for p in blobs.iterdir()))]:tar.add(file,arcname=file.relative_to(out).as_posix(),recursive=False)
 result={'version':1,'sha256':hash_file(archive),'imageId':config['digest'],'platform':{'os':'linux','architecture':arch}}
 (out/'runtime-manifest.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
 return {'source':'docker.io/library/node','sourceManifest':digest,'compressedLayerBytes':sum(x['size'] for x in layers),'archiveBytes':archive.stat().st_size,'runtime':result}

def main():
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('--digest',required=True);p.add_argument('--arch',choices=('amd64','arm64'),required=True);p.add_argument('--output',required=True);p.add_argument('--resume',action='store_true');a=p.parse_args()
 try:print(json.dumps(fetch(a.digest,a.arch,a.output,resume=a.resume),ensure_ascii=False));return 0
 except (OSError,ValueError) as e:
  code=str(e) if re.fullmatch(r'E_OCI_[A-Z_]+',str(e)) else 'E_OCI_FETCH';print(json.dumps({'ok':False,'code':code}));return 1
if __name__=='__main__':raise SystemExit(main())
