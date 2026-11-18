"""Explicit, pinned-SSH deployment of a verified node release and signing paths.

No network or changes on import. Requires --execute and private package descriptors.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shlex
import sys

ROOT=Path(__file__).resolve().parents[4]
sys.path.insert(0,str(ROOT/'src/public/delivery'))
from harmony_delivery import ssh

REMOTE=r'''
import os,json,pathlib,subprocess,pwd,grp,importlib.util
base=pathlib.Path('/opt/harmony-factory/node-bootstrap')
spec=importlib.util.spec_from_file_location('bootstrap_node',base/'bootstrap-node.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
old=OLD_DESCRIPTOR;new=NEW_DESCRIPTOR
for d in (old,new):m.validate_archive(str(base/d['archiveName']),d['sha256'])
root=pathlib.Path('/opt/harmony-factory/node')
t=json.loads((root/'local/jobs-v2/tasks.json').read_text());assert not any(x['state'] in ('queued','running') for x in t['tasks'])
state=json.loads(pathlib.Path('/var/lib/harmony-node/control/state.json').read_text());assert not any(x['state'] in ('queued','running') for x in state['jobs'])
config_path=pathlib.Path('/etc/harmony-node/executor.json');config=json.loads(config_path.read_text())
config.update({'foremanPython':str(root/'local/venv/bin/python3'),'foremanHome':'/var/lib/harmony-node/foreman-home','foremanUid':pwd.getpwnam('harmony-foreman').pw_uid,'foremanGid':grp.getgrnam('harmony-foreman').gr_gid,'sdkHome':'/opt/command-line-tools','javaHome':'/usr/lib/jvm/java-17-openjdk-amd64','devecoCliPackageRoot':'/opt/harmony-node/deveco-cli-1.3.10/node_modules/@deveco/deveco-cli','signingAuthDir':'/var/lib/harmony-node/foreman-home/signing-authorization'})
def put(path,data,mode):
 p=pathlib.Path(path);assert not p.is_symlink();tmp=p.with_name(p.name+'.signing-stage')
 fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,mode)
 with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
 tmp.replace(p)
put(config_path,(json.dumps(config,indent=2)+'\n').encode(),0o600)
envp=pathlib.Path('/etc/harmony-node/foreman.env');env=envp.read_text();key='DEVECO_CLI_PACKAGE_ROOT='
assert not any(x.startswith(key) and x!=key+config['devecoCliPackageRoot'] for x in env.splitlines())
if not any(x.startswith(key) for x in env.splitlines()):
 put(envp,(env.rstrip()+'\n'+key+config['devecoCliPackageRoot']+'\n').encode(),0o640);os.chown(envp,0,grp.getgrnam('harmony-foreman').gr_gid)
drop=pathlib.Path('/etc/systemd/system/harmony-control.service.d/signing.conf');drop.parent.mkdir(exist_ok=True)
value=b'[Service]\nReadWritePaths=/var/lib/harmony-node/foreman-home\n'
if drop.exists():assert drop.read_bytes()==value
else:put(drop,value,0o644)
subprocess.run(['systemctl','daemon-reload'],check=True)
subprocess.run(['systemctl','stop','harmony-foreman.service'],check=True)
t=json.loads((root/'local/jobs-v2/tasks.json').read_text());assert not any(x['state'] in ('queued','running') for x in t['tasks'])
args=['python3',str(base/'upgrade-node.py'),'--old-archive',str(base/old['archiveName']),'--old-sha256',old['sha256'],'--new-archive',str(base/new['archiveName']),'--new-sha256',new['sha256'],'--execute']
r=subprocess.run(args,capture_output=True,text=True,timeout=100,env={**os.environ,'PYTHONDONTWRITEBYTECODE':'1'})
subprocess.run(['systemctl','start','harmony-foreman.service'],check=True)
if r.returncode:
 print(json.dumps({'upgraded':False,'safeDiagnostic':r.stderr[-1500:]}));raise SystemExit(1)
print(json.dumps({'upgraded':True,'sourceSHA':new['sourceSHA'],'managedFiles':new['files'],'foremanActive':subprocess.run(['systemctl','is-active','--quiet','harmony-foreman.service']).returncode==0,'controlActive':subprocess.run(['systemctl','is-active','--quiet','harmony-control.service']).returncode==0}))
'''

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--execute',action='store_true',required=True)
    args=p.parse_args()
    old=json.loads((ROOT/'local/state/cloud-node-installed-package.json').read_text())
    new=json.loads((ROOT/'local/state/cloud-node-next-package.json').read_text())
    for descriptor in (old,new):descriptor['archiveName']=Path(descriptor['archive']).name
    assert new['sourceSHA']!=old['sourceSHA']
    manifest=json.loads(Path(new['archive']+'.manifest.json').read_text())
    for item in manifest['files']:
        file=ROOT/item['path'].removeprefix('harmony-node/')
        assert hashlib.sha256(file.read_bytes()).hexdigest()==item['sha256'],item['path']
    client=ssh.connect()
    try:
        sftp=client.open_sftp();base='/opt/harmony-factory/node-bootstrap'
        for descriptor in (old,new):
            archive=Path(descriptor['archive']);assert hashlib.sha256(archive.read_bytes()).hexdigest()==descriptor['sha256']
            remote=base+'/'+archive.name
            try:sftp.stat(remote)
            except OSError:sftp.put(str(archive),remote);sftp.chmod(remote,0o600)
        for name in ('bootstrap-node.py','upgrade-node.py'):
            sftp.put(str(ROOT/'src/public/control-plane/scripts'/name),base+'/'+name);sftp.chmod(base+'/'+name,0o600)
        sftp.close()
        code=REMOTE.replace('OLD_DESCRIPTOR',repr(old)).replace('NEW_DESCRIPTOR',repr(new))
        out,err=ssh.run(client,'PYTHONDONTWRITEBYTECODE=1 python3 -c '+shlex.quote(code),timeout=150)
        (ROOT/'local/logs/cloud-node-signing-deployment-private.log').write_text(out+'\n'+err,encoding='utf-8')
        try:result=json.loads(out)
        except ValueError:result={'upgraded':False,'diagnosticPresent':bool(out or err)}
        (ROOT/'local/logs/cloud-node-signing-deployment-20261104.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
        print(json.dumps({k:v for k,v in result.items() if k!='safeDiagnostic'}))
        if not result.get('upgraded'):return 1
        (ROOT/'local/state/cloud-node-installed-package.json').write_text(json.dumps(new,indent=2),encoding='utf-8')
        return 0
    finally:client.close()

if __name__=='__main__':raise SystemExit(main())
