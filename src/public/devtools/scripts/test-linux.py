"""Opt-in isolated Linux suites; never touches live services or credentials."""
import argparse
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import re
import shlex
import sys
import tarfile
import uuid

ROOT = Path(__file__).resolve().parents[4]
NOTIFICATION_TESTS = ('src/public/foreman/tests/notifications.test.cjs',
                      'src/public/foreman/tests/notification-service.test.cjs')
AGC_TESTS = ('src/public/delivery/tests/test_agc_material.py', 'src/public/delivery/tests/test_agc_signing.py')


def bundle(suite):
    if suite == 'notifications':
        names = sorted(p.relative_to(ROOT).as_posix() for p in (ROOT/'src/public/foreman/src/notifications').glob('*.js')) + [
            'src/public/foreman/src/tasks.js', *NOTIFICATION_TESTS]
    elif suite == 'agc':
        names = sorted(p.relative_to(ROOT).as_posix() for p in (ROOT/'src/public/delivery/harmony_delivery').rglob('*.py')) + list(AGC_TESTS)
    else:
        raise RuntimeError('E_TEST_SUITE')
    if len(names) != len(set(names)) or not names:
        raise RuntimeError('E_TEST_SOURCE')
    content, hashes = io.BytesIO(), {}
    with tarfile.open(fileobj=content, mode='w') as archive:
        for name in names:
            path = ROOT/name
            if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1 or len(name) > 240:
                raise RuntimeError('E_TEST_SOURCE')
            data = path.read_bytes()
            if len(data) > 1024*1024:
                raise RuntimeError('E_TEST_SOURCE')
            hashes[name] = hashlib.sha256(data).hexdigest()
            info = tarfile.TarInfo(name); info.size, info.mode = len(data), 0o600
            archive.addfile(info, io.BytesIO(data))
    return content.getvalue(), hashes


def remote_script(directory, archive_hash, hashes, suite):
    command = (['/opt/harmony-node/runtime/node-v24.22.2-linux-x64/bin/node','--test','--test-isolation=none','--test-concurrency=1',
                '--test-reporter=tap'] + [directory+'/'+name for name in NOTIFICATION_TESTS]
               if suite == 'notifications' else
               ['/opt/harmony-factory/node/local/venv/bin/python','-m','unittest','discover',
                '-s',directory+'/src/public/delivery/tests','-p','test_agc*.py'])
    runner = '\n'.join([
        'import json,os,pwd,re,socket,subprocess,sys',
        'if os.geteuid()!=pwd.getpwnam("harmony-foreman").pw_uid: sys.exit(94)',
        'for family in (socket.AF_INET,socket.AF_INET6):',
        ' try:',
        '  s=socket.socket(family,socket.SOCK_STREAM);s.close();sys.exit(93)',
        ' except OSError: pass',
        'command='+repr(command),
        'r=subprocess.run(command,capture_output=True,text=True,timeout=90)',
        'out=r.stdout+"\\n"+r.stderr',
        'counts={}',
        'if '+repr(suite)+'=="notifications":',
        ' for field in ("tests","pass","fail","skipped"):',
        '  m=re.search(r"(?m)^# "+field+r" (\\d+)$",out)',
        '  if m: counts[field]=int(m.group(1))',
        'else:',
        ' m=re.search(r"Ran (\\d+) tests? in ",out)',
        ' if m:',
        '  n=int(m.group(1));skip=re.search(r"skipped=(\\d+)",out);skip=int(skip.group(1)) if skip else 0',
        '  counts={"tests":n,"pass":n-skip if r.returncode==0 else 0,"fail":0 if r.returncode==0 else 1,"skipped":skip}',
        'print(json.dumps({"exitCode":r.returncode,"counts":counts,"networkDenied":True,"servicesChanged":False}))',
        'sys.exit(0 if r.returncode==0 and counts.get("tests",0)>0 else 1)',
    ])
    return '\n'.join([
        'import hashlib,json,os,pathlib,pwd,shutil,subprocess,tarfile',
        'base=pathlib.Path('+repr(directory)+')',
        "assert base.parent==pathlib.Path('/tmp') and base.name.startswith('harmony-isolated-test-') and not base.is_symlink()",
        'expected='+repr(hashes),
        'try:',
        " blob=(base/'source.tar').read_bytes()",
        ' assert hashlib.sha256(blob).hexdigest()=='+repr(archive_hash),
        " with tarfile.open(base/'source.tar','r:') as archive:",
        '  members=archive.getmembers()',
        '  assert len(members)==len(expected) and {m.name for m in members}==set(expected)',
        '  for member in members:',
        '   assert member.isfile() and member.size<=1024*1024 and not member.name.startswith("/") and ".." not in pathlib.Path(member.name).parts',
        '   data=archive.extractfile(member).read()',
        '   assert hashlib.sha256(data).hexdigest()==expected[member.name]',
        '   target=base/member.name;target.parent.mkdir(parents=True,exist_ok=True,mode=0o700)',
        "   with target.open('xb') as stream: stream.write(data)",
        " (base/'runner.py').write_text("+repr(runner)+",encoding='utf-8')",
        " (base/'tmp').mkdir(mode=0o700)",
        " actor=pwd.getpwnam('harmony-foreman')",
        ' for parent,dirs,files in os.walk(base):',
        '  os.chown(parent,actor.pw_uid,actor.pw_gid)',
        '  for name in files: os.chown(os.path.join(parent,name),actor.pw_uid,actor.pw_gid)',
        " command=['systemd-run','--quiet','--wait','--pipe','--collect','--uid=harmony-foreman',",
        "  '--unit='+base.name,'-p','MemoryMax=256M','-p','TasksMax=48','-p','NoNewPrivileges=yes',",
        "  '-p','IPAddressDeny=any','-p','RestrictAddressFamilies=AF_UNIX','-p','ProtectSystem=strict',",
        "  '-p','ProtectHome=yes','-p','ReadWritePaths='+str(base),",
        "  '-p','InaccessiblePaths=-/opt/harmony-factory/node/local/signing -/opt/harmony-factory/node/local/config -/opt/harmony-factory/node/local/workspaces -/opt/harmony-factory/node/local/jobs -/etc/harmony-node -/var/lib/harmony-node -/opt/harmony-center -/var/lib/harmony-center -/etc/letsencrypt',",
        "  '--setenv=PYTHONPATH='+str(base/'src/public/delivery'),'--setenv=TMPDIR='+str(base/'tmp'),",
        "  '/usr/bin/python3',str(base/'runner.py')]",
        ' result=subprocess.run(command,capture_output=True,text=True,timeout=105)',
        ' try:',
        '  value=json.loads(result.stdout);assert isinstance(value,dict)',
        ' except Exception:',
        '  value={"exitCode":result.returncode or 1,"counts":{},"networkDenied":False,"servicesChanged":False}',
        ' value["sourceSha256"]=expected',
        'finally:',
        ' shutil.rmtree(base)',
        ' assert not base.exists()',
        'print(json.dumps(value,separators=(",",":")))',
    ])


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--suite',required=True,choices=('notifications','agc'))
    parser.add_argument('--run',action='store_true')
    parser.add_argument('--output')
    args=parser.parse_args()
    payload,hashes=bundle(args.suite)
    if not args.run:
        print(json.dumps({'planned':True,'suite':args.suite,'files':len(hashes),'network':False}))
        return 0
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    destination=(ROOT/(args.output or ('local/logs/'+args.suite+'-linux-'+stamp+'.json'))).resolve()
    if (ROOT/'local').resolve() not in destination.parents or destination.suffix!='.json':
        raise RuntimeError('E_TEST_OUTPUT')
    if destination.exists():
        raise RuntimeError('E_TEST_OUTPUT_EXISTS')
    sys.path.insert(0,str(ROOT/'src/public/delivery'))
    from harmony_delivery import ssh
    directory='/tmp/harmony-isolated-test-'+uuid.uuid4().hex
    client=ssh.connect(); started=False
    try:
        sftp=client.open_sftp();sftp.mkdir(directory,mode=0o700)
        try:
            with sftp.open(directory+'/source.tar','wx') as stream:
                sftp.chmod(directory+'/source.tar',0o600);stream.write(payload)
            code=remote_script(directory,hashlib.sha256(payload).hexdigest(),hashes,args.suite)
            started=True
            output,_=ssh.run(client,'python3 -c '+shlex.quote(code),timeout=120)
        finally:
            if not started:
                try: sftp.remove(directory+'/source.tar')
                except OSError: pass
                try: sftp.rmdir(directory)
                except OSError: pass
            sftp.close()
        try: result=json.loads(output)
        except ValueError: raise RuntimeError('E_TEST_REMOTE_UNCERTAIN') from None
        if result.get('sourceSha256')!=hashes: raise RuntimeError('E_TEST_SOURCE')
        destination.parent.mkdir(parents=True,exist_ok=True)
        with destination.open('x',encoding='utf-8') as stream:
            stream.write(json.dumps(result,indent=2)+'\n')
        print(json.dumps({'suite':args.suite,**{key:result[key] for key in ('exitCode','counts','networkDenied','servicesChanged')}}))
        return 0 if result['exitCode']==0 and result['counts'].get('tests',0)>0 and result['networkDenied'] else 1
    finally:
        client.close()


if __name__=='__main__': sys.exit(main())
