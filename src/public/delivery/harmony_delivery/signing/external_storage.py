"""Fail-closed ownership and capacity gate for external signing workspaces."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat

LIMIT=8
MIN_UNPACK=256*1024*1024
SPACE_MARGIN=32*1024*1024
ID=re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}')
APP=re.compile(r'app-[a-f0-9]{16}')
HEX=re.compile(r'[a-f0-9]{64}')

class StorageError(Exception):
    def __init__(self, code):
        self.code=code
        super().__init__(code)

def valid_owner(value):
    return (isinstance(value,dict) and set(value)=={'version','taskId','appId','unsignedSha256','nonce'}
            and type(value['version']) is int and value['version']==1
            and isinstance(value['taskId'],str) and ID.fullmatch(value['taskId'])
            and isinstance(value['appId'],str) and APP.fullmatch(value['appId'])
            and isinstance(value['unsignedSha256'],str) and HEX.fullmatch(value['unsignedSha256'])
            and isinstance(value['nonce'],str) and HEX.fullmatch(value['nonce']))

def write_owner(folder, *, task_id, app_id, unsigned_sha256):
    owner={'version':1,'taskId':task_id,'appId':app_id,'unsignedSha256':unsigned_sha256,'nonce':secrets.token_hex(32)}
    if not valid_owner(owner): raise StorageError('E_EXTERNAL_SIGN_INPUT')
    marker=folder/'owner.json'
    try:
        fd=os.open(marker,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w',encoding='utf-8') as output:
            json.dump(owner,output,separators=(',',':'));output.flush();os.fsync(output.fileno())
    except OSError:
        raise StorageError('E_EXTERNAL_SIGN_STORAGE') from None
    return owner

def _regular(path):
    value=path.lstat()
    if not stat.S_ISREG(value.st_mode) or value.st_nlink!=1 or path.is_symlink():raise StorageError('E_EXTERNAL_SIGN_STORAGE')
    return value

def _size(folder):
    count,total,unpacked=0,0,0
    input_path=folder/'input-unsigned.hap'
    input_size=_regular(input_path).st_size if input_path.exists() else 0
    for root,dirs,files in os.walk(folder,followlinks=False):
        for name in dirs:
            p=Path(root)/name;s=p.lstat()
            if not stat.S_ISDIR(s.st_mode) or p.is_symlink() or (hasattr(p,'is_junction') and p.is_junction()):raise StorageError('E_EXTERNAL_SIGN_STORAGE')
        for name in files:
            count+=1
            if count>20000:raise StorageError('E_EXTERNAL_SIGN_STORAGE')
            p=Path(root)/name;s=_regular(p)
            total+=s.st_size
            if 'unpacked' in p.relative_to(folder).parts:
                unpacked+=s.st_size
                if unpacked>max(MIN_UNPACK,input_size*2):raise StorageError('E_EXTERNAL_SIGN_CAPACITY')
    return total

def check_capacity(workspace, input_size=0):
    try:
        if type(input_size) is not int or input_size<0:raise StorageError('E_EXTERNAL_SIGN_INPUT')
        folders=[p for p in workspace.iterdir() if p.name.startswith('external-sign-')]
        if len(folders)>=LIMIT:raise StorageError('E_EXTERNAL_SIGN_CAPACITY')
        for folder in folders:
            if folder.is_symlink() or (hasattr(folder,'is_junction') and folder.is_junction()) or not folder.is_dir():raise StorageError('E_EXTERNAL_SIGN_STORAGE')
            marker=folder/'owner.json';s=_regular(marker)
            if s.st_size>2048:raise StorageError('E_EXTERNAL_SIGN_STORAGE')
            with marker.open('rb') as stream: owner=json.load(stream)
            if not valid_owner(owner):raise StorageError('E_EXTERNAL_SIGN_STORAGE')
            names={p.name for p in folder.iterdir()}
            if names!={'owner.json','output-signed.hap'}:raise StorageError('E_EXTERNAL_SIGN_BUSY')
            _size(folder)
        reserve=input_size*2+max(MIN_UNPACK,input_size*2)+SPACE_MARGIN
        if shutil.disk_usage(workspace).free<reserve:raise StorageError('E_EXTERNAL_SIGN_CAPACITY')
    except StorageError:
        raise
    except (OSError,ValueError,TypeError,RecursionError):
        raise StorageError('E_EXTERNAL_SIGN_STORAGE') from None

@contextmanager
def quota_gate(workspace, input_size=0):
    lock=workspace/'.external-sign-gate'
    try: lock.mkdir(mode=0o700)
    except OSError: raise StorageError('E_EXTERNAL_SIGN_BUSY') from None
    token=secrets.token_hex(32);marker=lock/'owner'
    try:
        fd=os.open(marker,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w',encoding='ascii') as output: output.write(token);output.flush();os.fsync(output.fileno())
        check_capacity(workspace,input_size)
        yield
    finally:
        try:
            s=_regular(marker)
            if s.st_size==64 and marker.read_text(encoding='ascii')==token:
                marker.unlink();lock.rmdir()
        except (OSError,StorageError,UnicodeError): pass
