#!/usr/bin/env python3
"""Generate host-specific setup manifests from a separately authenticated offline bundle index."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import tempfile

HERE=Path(__file__).resolve().parent


def module(name):
    spec=importlib.util.spec_from_file_location('prepare_'+name.replace('-','_'),HERE/(name+'.py'))
    result=importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    spec.loader.exec_module(result)
    return result


def fail(code): raise ValueError(code)


def sha256(path):
    digest=hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda:source.read(1024*1024),b''):digest.update(block)
    return digest.hexdigest()


def prepare(bundle, expected_index_sha256, output, origin, email, without_email, agree_terms, *, proxy_origin=None):
    setup=module('setup-node');bootstrap=module('bootstrap-node')
    secure=sys.platform=='linux' and os.geteuid()==0
    bundle=setup.input_path(str(bundle),execute=secure,directory=True)
    output=setup.input_path(str(output),execute=secure,directory=True)
    if not re.fullmatch(r'[a-f0-9]{64}',expected_index_sha256 or ''):fail('E_INDEX_SHA256')
    index=setup.input_path(str(bundle/'bundle-index.json'),execute=secure)
    if index.stat().st_size>1024*1024 or sha256(index)!=expected_index_sha256:fail('E_INDEX_HASH')
    data=json.loads(index.read_text(encoding='utf8'))
    required={'version','release','runtimes','wheels','pnpm'}
    if not proxy_origin: required.add('certbotWheels')
    if not isinstance(data,dict) or not required.issubset(data) or set(data)-required-{'certbotWheels','aiRuntime','offlineCli','codeartsCli'} or data['version']!=1:fail('E_INDEX_SCHEMA')
    def artifact(value, extras=()):
        if not isinstance(value,dict) or set(value)!={'path','sha256',*extras}:fail('E_INDEX_SCHEMA')
        relative=value['path'];expected=value['sha256']
        if not isinstance(relative,str) or not re.fullmatch(r'[A-Za-z0-9._+/-]{1,240}',relative) or any(p in ('','.','..') for p in relative.split('/')):fail('E_INDEX_PATH')
        if not isinstance(expected,str) or not re.fullmatch(r'[a-f0-9]{64}',expected):fail('E_INDEX_SCHEMA')
        file=setup.input_path(str(bundle.joinpath(*relative.split('/'))),execute=secure)
        if sha256(file)!=expected:fail('E_INPUT_HASH')
        return file
    release=artifact(data['release'])
    entries,_=bootstrap.validate_archive(release,data['release']['sha256'])
    if entries.get('harmony-node/src/public/control-plane/scripts/prepare-setup.py')!=(HERE/'prepare-setup.py').read_bytes():fail('E_SCRIPT_MISMATCH')
    if not isinstance(data['runtimes'],list) or len(data['runtimes'])!=3:fail('E_INDEX_SCHEMA')
    runtimes=[]
    for item in data['runtimes']:
        file=artifact(item,('kind','archiveRoot'))
        runtimes.append({'kind':item['kind'],'path':str(file),'sha256':item['sha256'],'archiveRoot':item['archiveRoot']})
    def wheel_records(items):
        if not isinstance(items,list) or not items:fail('E_INDEX_SCHEMA')
        files=[artifact(item) for item in items]
        if len({x.parent for x in files})!=1 or len({x.name for x in files})!=len(files):fail('E_INDEX_SCHEMA')
        return files[0].parent,[{'name':path.name,'sha256':item['sha256']} for path,item in zip(files,items)]
    wheelhouse,wheels=wheel_records(data['wheels'])
    if not isinstance(data['pnpm'],list) or len(data['pnpm'])!=2:fail('E_INDEX_SCHEMA')
    pnpm=[artifact(item) for item in data['pnpm']]
    if len({x.parent for x in pnpm})!=1 or {x.name for x in pnpm}!={'pnpm-10.28.2.tgz','pnpm-10.28.2.lock.json'}:fail('E_INDEX_SCHEMA')
    runtime_body=(json.dumps({'version':1,'artifacts':runtimes},indent=2)+'\n').encode()
    browser=proxy_origin or ''
    base={'version':1,'package':{'path':str(release),'sha256':data['release']['sha256']},
          'runtimeManifest':None,'wheelhouse':str(wheelhouse),'wheels':wheels,'pnpmDirectory':str(pnpm[0].parent),
          'origin':origin,'browserOrigin':browser,'mobilePort':8766}
    if not proxy_origin:
        from urllib.parse import urlsplit
        cert_house,cert_wheels=wheel_records(data['certbotWheels'])
        https={'identifier':urlsplit(origin).hostname,'agreeTerms':agree_terms,'wheelhouse':str(cert_house),'wheels':cert_wheels,'email':email}
        if without_email:https.update({'email':None,'registerWithoutEmail':True})
        base['publicHttps']=https
    if 'aiRuntime' in data:
        ai=data['aiRuntime']
        if not isinstance(ai,dict) or set(ai)!={'manifest','archive'}:fail('E_INDEX_SCHEMA')
        ai_manifest=artifact(ai['manifest']);ai_archive=artifact(ai['archive'])
        base['aiRuntime']={'manifest':{'path':str(ai_manifest),'sha256':ai['manifest']['sha256']},
                           'archive':{'path':str(ai_archive),'sha256':ai['archive']['sha256']}}
    if 'offlineCli' in data:
        offline=data['offlineCli']
        if not isinstance(offline,dict) or set(offline)!={'manifest','bundles'} or not isinstance(offline['bundles'],list):fail('E_INDEX_SCHEMA')
        source=artifact(offline['manifest'])
        bundles=[]
        for item in offline['bundles']:
            path=artifact(item);bundles.append({'path':str(path),'sha256':item['sha256']})
        base['offlineCli']={'manifest':{'path':str(source),'sha256':offline['manifest']['sha256']},'bundles':bundles}
    if 'codeartsCli' in data:
        source=artifact(data['codeartsCli'])
        base['codeartsCli']={'path':str(source),'sha256':data['codeartsCli']['sha256']}
    runtime_target=output/'runtime-manifest.json';setup_target=output/'setup-manifest.json'
    with tempfile.TemporaryDirectory(prefix='.prepare-setup-',dir=output) as temp:
        runtime_stage=Path(temp)/'runtime.json';runtime_stage.write_bytes(runtime_body)
        stage={**base,'runtimeManifest':{'path':str(runtime_stage),'sha256':hashlib.sha256(runtime_body).hexdigest()}}
        check=Path(temp)/'setup.json';check.write_text(json.dumps(stage),encoding='utf8')
        setup.preflight(check)
    base['runtimeManifest']={'path':str(runtime_target),'sha256':hashlib.sha256(runtime_body).hexdigest()}
    setup_body=(json.dumps(base,ensure_ascii=False,indent=2)+'\n').encode()
    created=[]
    try:
        for path,body in ((runtime_target,runtime_body),(setup_target,setup_body)):
            if path.exists() or path.is_symlink():
                setup.input_path(str(path),execute=secure)
                if path.read_bytes()!=body: fail('E_OUTPUT_EXISTS')
                continue
            fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,'O_NOFOLLOW',0),0o600)
            st=os.fstat(fd);created.append((path,st.st_dev,st.st_ino))
            with os.fdopen(fd,'wb') as target:
                target.write(body);target.flush();os.fsync(target.fileno())
    except (OSError, ValueError):
        for path,device,inode in reversed(created):
            try:
                current=path.lstat()
                if (current.st_dev,current.st_ino)==(device,inode):path.unlink()
            except OSError:pass
        raise
    return {'ok':True,'code':'SETUP_MANIFEST_PREPARED','setupManifest':str(setup_target),'runtimeManifest':str(runtime_target),
            'setupSHA256':hashlib.sha256(setup_body).hexdigest(),'withoutEmail':without_email}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--bundle',required=True);p.add_argument('--index-sha256',required=True)
    p.add_argument('--output-dir',required=True);p.add_argument('--origin',required=True)
    contact=p.add_mutually_exclusive_group(required=True)
    contact.add_argument('--proxy-origin', help='reuse an existing HTTPS proxy; specify the distinct administrator origin')
    contact.add_argument('--acme-email');contact.add_argument('--acme-without-email',action='store_true')
    p.add_argument('--agree-acme-terms',action='store_true')
    args=p.parse_args()
    try:
        value=prepare(Path(args.bundle),args.index_sha256,Path(args.output_dir),args.origin,args.acme_email,args.acme_without_email,args.agree_acme_terms,proxy_origin=args.proxy_origin)
        print(json.dumps(value,ensure_ascii=False));return 0
    except (ValueError,OSError,KeyError,TypeError) as error:
        code=str(error) if re.fullmatch(r'E_[A-Z0-9_]+',str(error)) else 'E_PREPARE_FAILED'
        print(json.dumps({'ok':False,'code':code}));return 1

if __name__=='__main__':sys.exit(main())
