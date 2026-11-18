"""Run the device boundary suite only inside an explicitly isolated Linux container."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time


def run_and_reap(args, *, cwd, env, log):
    # As PID 1 in this minimal image, reap adopted CLI children without consuming
    # the tracked test runner's status. This is the role normally served by init.
    process=subprocess.Popen(args,cwd=cwd,env=env,stdout=log,stderr=subprocess.STDOUT)
    deadline=time.monotonic()+600
    while process.poll() is None:
        if time.monotonic()>deadline:
            process.kill();process.wait();raise TimeoutError('E_VALIDATION_TIMEOUT')
        for stat in Path('/proc').glob('[0-9]*/stat'):
            try:
                pid=int(stat.parent.name);fields=stat.read_text().rsplit(')',1)[1].split()
                if pid!=process.pid and int(fields[1])==os.getpid():os.waitpid(pid,os.WNOHANG)
            except (OSError,ValueError,IndexError):pass
        time.sleep(.01)
    return process.returncode


def main():
    if os.geteuid()!=0 or not Path('/run/.containerenv').is_file() or Path('/etc/harmony-node/executor.json').exists():
        raise RuntimeError('E_VALIDATION_NOT_EMPTY_CONTAINER')
    root=Path('/opt/harmony-factory/node')
    node=os.environ['VALIDATION_NODE']
    accounts=[('harmony-control',1101),('harmony-foreman',1102),('harmony-relay',1103),('harmony-installer',1104),('harmony-ai',1105)]
    Path('/etc/pam.d').mkdir(parents=True,exist_ok=True)
    Path('/etc/passwd').write_text('root:x:0:0:root:/root:/bin/sh\n'+''.join(f'{n}:x:{u}:{u}::/var/lib/{n}:/usr/sbin/nologin\n' for n,u in accounts))
    Path('/etc/group').write_text('root:x:0:\n'+''.join(f'{n}:x:{u}:\n' for n,u in accounts))
    Path('/etc/nsswitch.conf').write_text('passwd: files\ngroup: files\nshadow: files\nhosts: files\n')
    for name in ('runuser','sudo'):
        Path('/etc/pam.d',name).write_text('auth sufficient pam_rootok.so\naccount required pam_permit.so\nsession required pam_permit.so\n')
    helper=root/'src/public/control-plane/scripts/node-helper.cjs'
    Path('/etc/sudoers').write_text('Defaults env_reset\nDefaults !lecture\n'+''.join(f'{n} ALL=(root) NOPASSWD: {node} {helper}\n' for n in ('harmony-control','harmony-foreman')))
    Path('/etc/sudoers').chmod(0o440)
    Path('/run/harmony-device-validation').write_text('isolated-container-only\n')
    evidence=Path('/evidence');evidence.mkdir(exist_ok=True)
    python=os.environ['VALIDATION_PYTHON']
    env={**os.environ,'HOME':'/root','PATH':str(Path(python).parent)+':'+str(Path(node).parent)+':/usr/sbin:/usr/bin:/sbin:/bin',
         'PYTHONUTF8':'1','PYTHONDONTWRITEBYTECODE':'1','PYTHONPATH':str(root/'src/public/delivery')}
    runs=[('device-boundary',[node,'--test',str(root/'src/public/devtools/tests/multi-device-linux.test.cjs')],{'HARMONY_DEVICE_LINUX_TEST':'1'}),
          ('workspace',[node,str(root/'src/public/devtools/scripts/test.js')],{})]
    result=[]
    for name,args,extra in runs:
        with (evidence/(name+'.log')).open('wb') as log:
            code=run_and_reap(args,cwd=root,env={**env,**extra},log=log)
        result.append({'suite':name,'exitCode':code})
        if code:break
    (evidence/'result.json').write_text(json.dumps({'isolated':True,'runs':result},indent=2))
    print(json.dumps({'isolated':True,'runs':result}))
    return int(any(r['exitCode'] for r in result))


if __name__=='__main__':sys.exit(main())
