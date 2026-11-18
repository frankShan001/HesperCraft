#!/usr/bin/env python3
"""Verify and optionally load a pinned offline AI runtime, never pull an image."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import stat
import subprocess
import sys
import tempfile

CONFIG = Path('/etc/harmony-node/executor.json')
ENV = {'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C.UTF-8'}
HEX = re.compile(r'^[a-f0-9]{64}$')
IMAGE = re.compile(r'^sha256:[a-f0-9]{64}$')
CHECK = 'test "$(id -u)" = "$1" && test "$(id -g)" = "$2" && test -x /bin/sh && test -x /usr/bin/env && command -v git >/dev/null && test -s /etc/ssl/certs/ca-certificates.crt && test "$(awk "/^CapEff:/ {print \\$2}" /proc/self/status)" = 0000000000000000 && grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/self/status && ! touch /harmony-write-test 2>/dev/null'


def fail(code): raise ValueError(code)
def arch(machine): return {'x86_64':'amd64','amd64':'amd64','aarch64':'arm64','arm64':'arm64'}.get(machine)

def regular(file, *, owner=0, max_size=None):
    p=Path(file)
    if not p.is_absolute(): fail('E_AI_RUNTIME_PATH')
    # Only root-controlled, non-symlink path ancestors are accepted on production.
    for item in reversed((p,*p.parents)):
        st=item.lstat()
        if stat.S_ISLNK(st.st_mode) or st.st_uid!=owner or st.st_mode & 0o022: fail('E_AI_RUNTIME_PATH')
    st=p.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or (max_size is not None and st.st_size>max_size): fail('E_AI_RUNTIME_PATH')
    return st

def read_manifest(file, *, check=regular, machine=None):
    check(file,max_size=16384)
    try: value=json.loads(Path(file).read_text(encoding='utf8'))
    except (OSError,ValueError): fail('E_AI_RUNTIME_MANIFEST')
    if not isinstance(value,dict) or set(value)!={'version','sha256','imageId','platform'} or value['version']!=1 or \
        not isinstance(value['sha256'],str) or not HEX.fullmatch(value['sha256']) or \
        not isinstance(value['imageId'],str) or not IMAGE.fullmatch(value['imageId']) or \
        not isinstance(value['platform'],dict) or set(value['platform'])!={'os','architecture'} or \
        value['platform']['os']!='linux' or value['platform']['architecture'] not in ('amd64','arm64'):
        fail('E_AI_RUNTIME_MANIFEST')
    if arch(machine or platform.machine())!=value['platform']['architecture']: fail('E_AI_RUNTIME_PLATFORM')
    return value

def prepare(manifest_file,archive_file,*,execute=False,fresh=False,config=CONFIG,run=subprocess.run,
            check=regular,machine=None,geteuid=None,platform_name=None):
    try:
        if (platform_name or sys.platform)!='linux': fail('E_AI_RUNTIME_PLATFORM')
        m=read_manifest(manifest_file,check=check,machine=machine)
        initial=check(archive_file)
        with open(archive_file,'rb') as archive:
            st=os.fstat(archive.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or (st.st_dev,st.st_ino)!=(initial.st_dev,initial.st_ino): fail('E_AI_RUNTIME_PATH')
            sha=hashlib.sha256()
            for chunk in iter(lambda:archive.read(1024*1024),b''):sha.update(chunk)
            end=os.fstat(archive.fileno())
            if (end.st_size,end.st_mtime_ns)!=(st.st_size,st.st_mtime_ns) or sha.hexdigest()!=m['sha256']: fail('E_AI_RUNTIME_HASH')
            if not execute:return {'ok':True,'code':'AI_RUNTIME_ARCHIVE_VERIFIED','configured':False}
            if (geteuid or os.geteuid)()!=0 or not fresh:fail('E_AI_RUNTIME_AUTHORIZATION')
            config_stat=check(config,max_size=16384)
            if os.name!='nt' and config_stat.st_mode & 0o077: fail('E_AI_RUNTIME_CONFIG')
            original=Path(config).read_bytes(); cfg=json.loads(original)
            if not isinstance(cfg,dict) or cfg.get('aiImage') not in (None,m['imageId']):fail('E_AI_RUNTIME_CONFIG_CONFLICT')
            uid,gid=cfg.get('aiUid'),cfg.get('aiGid')
            if type(uid)!=int or type(gid)!=int or uid<1 or gid<1:fail('E_AI_RUNTIME_CONFIG')
            archive.seek(0)
            command=run(['/usr/bin/podman','load'],stdin=archive,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=600,env=ENV,shell=False)
            if command.returncode:fail('E_AI_RUNTIME_LOAD')
        command=run(['/usr/bin/podman','image','inspect',m['imageId']],capture_output=True,text=True,timeout=30,env=ENV,shell=False)
        if command.returncode:fail('E_AI_RUNTIME_INSPECT')
        items=json.loads(command.stdout)
        if not isinstance(items,list) or len(items)!=1 or not isinstance(items[0],dict):fail('E_AI_RUNTIME_IDENTITY')
        inspected=items[0].get('Id')
        # Podman returns either a full raw config digest or the sha256-prefixed form.
        if not isinstance(inspected,str) or not re.fullmatch(r'(?:sha256:)?[a-f0-9]{64}',inspected):fail('E_AI_RUNTIME_IDENTITY')
        normalized=inspected if inspected.startswith('sha256:') else 'sha256:'+inspected
        if normalized!=m['imageId'] or items[0].get('Os')!='linux' or items[0].get('Architecture')!=m['platform']['architecture']:fail('E_AI_RUNTIME_IDENTITY')
        argv=['/usr/bin/podman','run','--pull=never','--rm','--network=none','--read-only','--cap-drop=ALL',
              '--security-opt=no-new-privileges','--pids-limit=128','--memory=512m','--cpus=1.5',
              '--user',f'{uid}:{gid}','--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--entrypoint','/bin/sh',
              m['imageId'],'-c',CHECK,'selftest',str(uid),str(gid)]
        checked=run(argv,capture_output=True,text=True,timeout=60,env=ENV,shell=False)
        if checked.returncode:fail('E_AI_RUNTIME_SELFTEST')
        if Path(config).read_bytes()!=original:fail('E_AI_RUNTIME_CONFIG_CONFLICT')
        cfg['aiImage']=m['imageId']; parent=Path(config).parent
        fd,name=tempfile.mkstemp(prefix='.ai-runtime-',dir=parent)
        try:
            with os.fdopen(fd,'w',encoding='utf8') as out:
                if hasattr(os,'fchmod'): os.fchmod(out.fileno(),0o600)
                json.dump(cfg,out,ensure_ascii=False,indent=2);out.write('\n');out.flush();os.fsync(out.fileno())
            if Path(config).read_bytes()!=original:fail('E_AI_RUNTIME_CONFIG_CONFLICT')
            os.replace(name,config)
            if os.name!='nt':
                d=os.open(parent,os.O_RDONLY|getattr(os,'O_DIRECTORY',0))
                try:os.fsync(d)
                finally:os.close(d)
        finally:
            if os.path.exists(name):os.unlink(name)
        return {'ok':True,'code':'AI_RUNTIME_READY','configured':True,'imageId':m['imageId']}
    except subprocess.TimeoutExpired: return {'ok':False,'code':'E_AI_RUNTIME_TIMEOUT','configured':False}
    except (OSError,ValueError,TypeError,KeyError,json.JSONDecodeError) as error:
        code=str(error)
        return {'ok':False,'code':code if re.fullmatch(r'E_AI_RUNTIME_[A-Z_]+',code) else 'E_AI_RUNTIME_FAILED','configured':False}

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--manifest',required=True);parser.add_argument('--archive',required=True)
    parser.add_argument('--execute',action='store_true');parser.add_argument('--fresh',action='store_true');args=parser.parse_args()
    result=prepare(args.manifest,args.archive,execute=args.execute,fresh=args.fresh);print(json.dumps(result));return 0 if result['ok'] else 1
if __name__=='__main__':sys.exit(main())
