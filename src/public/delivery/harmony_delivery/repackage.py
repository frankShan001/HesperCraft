"""Re-sign a verified existing application without changing its code or version."""
from pathlib import Path
import hashlib
import json
import os
import sys
import tempfile
import zipfile
from .external_hap import sign_external_hap, _unsigned_zip, verify_external_hap


def repackage(v):
    allowed={'project','candidate','sha256','bundleName','versionName','versionCode','devecoHome','workspaceRoot','baseline','baselineSha256','taskId'}
    if not isinstance(v,dict) or set(v)!=allowed:
        raise ValueError()
    workspace=Path(v['workspaceRoot']).resolve(strict=True)
    candidate=Path(v['candidate'])
    if not candidate.is_absolute() or candidate.is_symlink() or not candidate.is_file():
        raise ValueError()
    # Both the original retained hash and official signature must match before
    # copying logical ZIP entries. Never use unverified uploads as a source.
    verify_external_hap(baseline=v['baseline'],baseline_sha256=v['baselineSha256'],
        candidate=str(candidate),candidate_sha256=v['sha256'],bundle_name=v['bundleName'],
        version_name=v['versionName'],version_code=v['versionCode'],deveco_home=v['devecoHome'],
        private_root=str(workspace.parent))
    directory=workspace/'external-artifacts'
    directory.mkdir(mode=0o700,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='repackage-',dir=directory) as temp:
        unsigned=Path(temp)/'input-unsigned.hap'
        with zipfile.ZipFile(candidate) as source,zipfile.ZipFile(unsigned,'w') as target:
            if len(source.infolist())>10000 or len(set(source.namelist()))!=len(source.namelist()):
                raise ValueError()
            for info in source.infolist():
                parts=info.filename.replace('\\','/').split('/')
                if info.filename.startswith(('/','\\')) or '..' in parts or '\x00' in info.filename or (info.external_attr>>16)&0o170000==0o120000:
                    raise ValueError()
                with source.open(info) as src,target.open(info,'w') as dst:
                    while True:
                        block=src.read(1024*1024)
                        if not block:break
                        dst.write(block)
        _unsigned_zip(unsigned)
        digest_hash=hashlib.sha256()
        with unsigned.open('rb') as stream:
            for chunk in iter(lambda:stream.read(1024*1024),b''):digest_hash.update(chunk)
        digest=digest_hash.hexdigest()
        result=sign_external_hap(project=v['project'],unsigned=str(unsigned),unsigned_sha256=digest,
            baseline=v['baseline'],baseline_sha256=v['baselineSha256'],bundle_name=v['bundleName'],
            version_name=v['versionName'],version_code=v['versionCode'],deveco_home=v['devecoHome'],
            private_root=str(workspace.parent),workspace_root=str(workspace),task_id=v['taskId'],node=os.environ.get('NODE_EXECUTABLE','node'))
        return result


def main():
    try:
        raw=sys.stdin.buffer.read(16385)
        if len(raw)>16384:raise ValueError()
        result=repackage(json.loads(raw))
        print(json.dumps({'ok':True,'result':result},separators=(',',':')))
        return 0
    except Exception as error:
        code=getattr(error,'code','E_REPACKAGE')
        print(json.dumps({'ok':False,'code':code},separators=(',',':')))
        return 1


if __name__=='__main__':raise SystemExit(main())
