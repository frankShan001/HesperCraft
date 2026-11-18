#!/usr/bin/env python3
"""Internal root-only extraction of a hash-pinned npm offline bundle."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile
import tempfile
ROOT=Path('/var/lib/harmony-node/offline-cli')
WORK=Path('/var/lib/harmony-node/offline-cli-work')
TOOLS={'codex','claude','gemini','qwen','codebuddy','deepseek_harness'}
def secure_paths(root,archive):
 for p in (root,*root.parents,archive):
  s=p.lstat()
  if p.is_symlink() or s.st_uid!=0 or s.st_mode&0o022:raise ValueError('E_OFFLINE_PATH')
 st=archive.lstat()
 if not archive.is_file() or st.st_nlink!=1 or st.st_size>1024**3:raise ValueError('E_OFFLINE_PATH')

def secure_work(work):
 for p in (work,*work.parents):
  s=p.lstat()
  if p.is_symlink() or not p.is_dir() or s.st_uid!=0 or s.st_mode&0o022:raise ValueError('E_OFFLINE_PATH')
 if work.lstat().st_mode&0o077:raise ValueError('E_OFFLINE_PATH')

def extract(tool,expected,root=ROOT,work=WORK,check=secure_paths,check_work=secure_work):
 if tool not in TOOLS or not re.fullmatch(r'[a-f0-9]{64}',expected):raise ValueError('E_OFFLINE_INPUT')
 archive=root/(tool+'-linux-x64-npm-cache.tar');check(root,archive);check_work(work)
 with archive.open('rb') as f:
  h=hashlib.sha256()
  for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
  if h.hexdigest()!=expected:raise ValueError('E_OFFLINE_HASH')
  f.seek(0)
  with tarfile.open(fileobj=f,mode='r:') as t:
   members=t.getmembers();names=set();total=0
   if len(members)>100000:raise ValueError('E_OFFLINE_ARCHIVE')
   for x in members:
    if not x.isfile() or x.name in names or x.size<0 or x.size>1024**3:raise ValueError('E_OFFLINE_ARCHIVE')
    if x.name not in ('package.json','package-lock.json') and not re.fullmatch(r'cache/_cacache/(?:content-v2/sha512|index-v5)/(?:[a-f0-9]{2}/){2}[a-f0-9]+',x.name):raise ValueError('E_OFFLINE_ARCHIVE')
    names.add(x.name);total+=x.size
    if total>1024**3:raise ValueError('E_OFFLINE_ARCHIVE')
   if not {'package.json','package-lock.json'}.issubset(names):raise ValueError('E_OFFLINE_ARCHIVE')
   directory=Path(tempfile.mkdtemp(prefix='.extract-',dir=work));os.chmod(directory,0o700)
   try:
    for x in members:
     out=directory.joinpath(*x.name.split('/'));out.parent.mkdir(parents=True,exist_ok=True)
     with t.extractfile(x) as source,out.open('xb') as target:shutil.copyfileobj(source,target,1024*1024)
    return directory
   except BaseException:
    shutil.rmtree(directory);raise
if __name__=='__main__':
 try:
  if os.geteuid()!=0 or len(sys.argv)!=3:raise ValueError('E_OFFLINE_INPUT')
  print(extract(sys.argv[1],sys.argv[2]))
 except (OSError,ValueError,tarfile.TarError) as e:
  code=str(e);print(code if re.fullmatch(r'E_OFFLINE_[A-Z]+',code) else 'E_OFFLINE_FAILED',file=sys.stderr);sys.exit(1)
