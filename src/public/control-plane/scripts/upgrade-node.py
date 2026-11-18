#!/usr/bin/env python3
"""Fail-closed source upgrade for a verified, idle harmony-node installation."""
import argparse
import importlib.util
import json
import os
import pwd
import re
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit
from urllib.error import HTTPError

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('bootstrap_node', HERE/'bootstrap-node.py')
bootstrap = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(bootstrap)

ROOT = Path('/opt/harmony-factory/node')
RELEASES = Path('/opt/harmony-factory/node-releases')
CONTROL_STATE = Path('/var/lib/harmony-node/control/state.json')
FOREMAN_ENV = Path('/etc/harmony-node/foreman.env')
HELPER_CONFIG = Path('/etc/harmony-node/executor.json')
SERVICE = 'harmony-control.service'
FOREMAN_SERVICE = 'harmony-foreman.service'
MAX_STATE = 16 * 1024 * 1024


def fail(message):
    raise ValueError(message)


def is_active(unit):
    return subprocess.run(['/usr/bin/systemctl','is-active','--quiet',unit],check=False,
                          env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C.UTF-8'}).returncode == 0


def service(action, unit=SERVICE):
    subprocess.run(['/usr/bin/systemctl',action,unit],check=True,
                   env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C.UTF-8'})


def check_private_file(file):
    bootstrap.check_real(file)
    st = file.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_STATE or st.st_nlink != 1:
        fail(f'Unsafe task state file: {file}')
    return json.loads(file.read_text(encoding='utf-8'))


def task_files():
    paths = [ROOT/'local/jobs/tasks.json', ROOT/'local/jobs-v2/tasks.json']
    if FOREMAN_ENV.exists() or FOREMAN_ENV.is_symlink():
        bootstrap.check_real(FOREMAN_ENV)
        st=FOREMAN_ENV.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_size > 16384:
            fail('Unsafe Foreman environment file')
        for line in FOREMAN_ENV.read_text(encoding='utf-8').splitlines():
            if line.startswith('FACTORY_TASK_DIR=') or line.startswith('FACTORY_TASKS_DIR='):
                value=line.split('=',1)[1].strip().strip('"\'')
                if not value or '$' in value or '%' in value:
                    fail('Foreman task directory cannot be resolved safely')
                directory=Path(value)
                paths.append((directory if directory.is_absolute() else ROOT/directory)/'tasks.json')
    return list(dict.fromkeys(paths))


def checked_control_origins():
    # Migrate configuration separately before source cutover; never replace tokens here.
    file = CONTROL_STATE.parent/'config.json'
    data = check_private_file(file)
    if not isinstance(data,dict) or data.get('schema') != 1 or data.get('host') != '127.0.0.1' or data.get('port') != 8765:
        fail('Control config is not ready for isolated upgrade')
    public, browser = data.get('origin'), data.get('browserOrigin')
    if not isinstance(public,str) or not isinstance(browser,str):
        fail('Set browserOrigin and mobilePort before upgrading; preserve owner identity')
    try:
        public, browser = bootstrap.normalize_origins(public,browser)
        private = urlsplit(browser)
    except (ValueError,UnicodeError):
        fail('Control origins are invalid; inspect configuration before upgrading')
    port = data.get('mobilePort')
    if type(port) is not int or not 1 <= port <= 65535 or port == 8765:
        fail('Set browserOrigin and mobilePort before upgrading; preserve owner identity')
    return private.netloc, urlsplit(public).netloc, port


def checked_helper_identity():
    bootstrap.check_real(HELPER_CONFIG)
    st=HELPER_CONFIG.lstat()
    if (not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or
            st.st_nlink != 1 or stat.S_IMODE(st.st_mode) != 0o600 or st.st_size > 16384):
        fail('Executor configuration has unsafe ownership or mode')
    try:
        data=json.loads(HELPER_CONFIG.read_text(encoding='utf-8'))
        control=pwd.getpwnam('harmony-control').pw_uid
        foreman=pwd.getpwnam('harmony-foreman').pw_uid
    except (ValueError,KeyError):
        fail('Executor identity configuration is unavailable')
    if (not isinstance(data,dict) or control < 1 or foreman < 1 or control == foreman or
            type(data.get('controlUid')) is not int or data['controlUid'] != control or
            type(data.get('foremanUid')) is not int or data['foremanUid'] != foreman):
        fail('Set verified executor controlUid and foremanUid before upgrading')


def idle():
    checked_control_origins()
    checked_helper_identity()
    if is_active(FOREMAN_SERVICE):
        fail('Foreman service is active; drain and stop it explicitly before upgrading')
    if not is_active(SERVICE):
        fail('Control service must be active before a managed upgrade')
    state=check_private_file(CONTROL_STATE)
    if not isinstance(state,dict) or not isinstance(state.get('jobs'),list):
        fail('Invalid control job state')
    if any(not isinstance(j,dict) or not isinstance(j.get('state'),str) for j in state['jobs']):
        fail('Invalid control job entry')
    if any(j['state'] in ('queued','running') for j in state['jobs']):
        fail('Control has queued or running jobs; wait before upgrading')
    for file in task_files():
        bootstrap.check_real(file,allow_missing=True)
        if not file.exists(): continue
        data=check_private_file(file)
        if not isinstance(data,dict) or not isinstance(data.get('tasks'),list):
            fail(f'Invalid Foreman task state: {file}')
        if any(not isinstance(t,dict) or not isinstance(t.get('state'),str) for t in data['tasks']):
            fail(f'Invalid Foreman task entry: {file}')
        if any(t['state'] in ('queued','running') for t in data['tasks']):
            fail('Foreman has queued or running tasks; drain them before upgrading')


def archive_sources(entries):
    result={}
    for name,body in entries.items():
        if not name.startswith('harmony-node/'):
            fail('Unexpected archive root')
        rel=name.removeprefix('harmony-node/')
        if not (rel.startswith('src/') or rel.startswith('docs/')):
            fail(f'Archive path is outside managed source: {rel}')
        result[rel]=body
    return result


def managed_tree(root, expected):
    """Require an exact old source snapshot while ignoring sibling private local/."""
    bootstrap.check_real(root)
    st=root.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or st.st_mode & 0o022:
        fail(f'Unsafe source root: {root}')
    seen=set()
    for base, directories, filenames in os.walk(root,followlinks=False):
        for name in directories:
            directory=Path(base)/name
            st=directory.lstat()
            if not stat.S_ISDIR(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or st.st_mode & 0o022:
                fail(f'Unexpected or unsafe source directory: {directory}')
        for name in filenames:
            file=Path(base)/name
            rel=file.relative_to(ROOT).as_posix()
            st=file.lstat()
            if rel not in expected:
                fail(f'Unmanaged source file conflicts with upgrade: {rel}')
            if (not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or
                st.st_nlink != 1 or st.st_mode & 0o777 != 0o644 or file.read_bytes() != expected[rel]):
                fail(f'Installed source differs from old archive: {rel}')
            seen.add(rel)
    missing=set(expected)-seen
    if missing:
        fail(f'Installed source is missing old archive files: {sorted(missing)[0]}')


def validate_installed(old):
    bootstrap.check_real(ROOT)
    if not ROOT.is_dir() or ROOT.lstat().st_uid != 0:
        fail('Invalid installed node root')
    for section in ('src','docs'):
        expected={k:v for k,v in old.items() if k.startswith(section+'/')}
        if not expected: fail(f'Old package has no {section} files')
        managed_tree(ROOT/section,expected)
    local=ROOT/'local'
    bootstrap.check_real(local)
    if not local.is_dir(): fail('Private local directory is missing')


def stage_new(new, stage):
    for rel,body in new.items():
        file=stage/rel
        file.parent.mkdir(parents=True,exist_ok=True)
        file.write_bytes(body)
        file.chmod(0o644)
    for base,dirs,_ in os.walk(stage):
        Path(base).chmod(0o755)
        for name in dirs: (Path(base)/name).chmod(0o755)


def healthy(timeout=15):
    try: private_host, mobile_host, mobile_port = checked_control_origins()
    except (ValueError,OSError): return False
    def status(port, host, route):
        request=urllib.request.Request(f'http://127.0.0.1:{port}{route}',headers={'Host':host})
        try:
            with urllib.request.urlopen(request,timeout=2) as response: return response.status
        except HTTPError as error: return error.code
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        if is_active(SERVICE):
            try:
                if (status(8765,private_host,'/console/') == 200 and
                    status(mobile_port,mobile_host,'/console/') == 200 and
                    status(8765,mobile_host,'/console/') == 403 and
                    status(mobile_port,mobile_host,'/console/api/v1/session') == 404):
                    return True
            except Exception:
                pass
        time.sleep(.4)
    return False


SANDBOX_WORKER = Path('/var/lib/harmony-catalog-sandbox/worker')
PERSONAL_CATALOG_FILES = frozenset({
    'src/public/catalog/src/index.js', 'src/public/catalog/src/discovery.js', 'src/public/catalog/src/presentation.js', 'src/public/catalog/src/icon-thumbnail.js', 'src/public/catalog/src/source-review.js',
    'src/public/catalog/src/remote.js', 'src/public/catalog/src/remote_inspect.js',
    'src/public/catalog/src/remote_identity.js', 'src/public/catalog/src/remote_worker.js',
    'src/public/catalog/src/remote_artifacts.js', 'src/public/catalog/src/remote_archive.js',
    'src/public/catalog/src/app-details.js', 'src/public/catalog/data/center.json', 'src/public/catalog/data/legacy-listings.json',
    'src/public/catalog/sandbox/Dockerfile', 'src/public/catalog/sandbox/build',
    'src/public/catalog/sandbox/fixture-check.sh', 'src/public/catalog/sandbox/README.md',
})


def validate_new_boundaries(files):
    for name in files:
        if name.startswith('src/private/center/'):
            fail('New node package contains private center implementation')
        if not name.startswith('src/public/catalog/'): continue
        if name in PERSONAL_CATALOG_FILES: continue
        if re.fullmatch(r'src/public/catalog/node_modules/json5/(?:package\.json|LICENSE\.md|lib/[A-Za-z0-9_.-]+\.js)', name): continue
        fail('New node package contains center-only catalog source or assets')


def validate_worker_baseline(old):
    worker=SANDBOX_WORKER
    bootstrap.check_real(worker)
    root_info=worker.lstat()
    if not stat.S_ISDIR(root_info.st_mode) or root_info.st_uid != 0 or root_info.st_mode & 0o022:
        fail('Installed sandbox worker is not root controlled')
    for name in ('remote_worker.js','remote_artifacts.js','remote_identity.js','remote_inspect.js','source-review.js','app-details.js','index.js'):
        key='src/public/catalog/src/'+name
        if key not in old:
            fail('Old package lacks a verifiable sandbox worker baseline; inspect migration before upgrade')
        target=worker/name;bootstrap.check_real(target)
        info=target.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_mode&0o022 or info.st_nlink!=1 or target.read_bytes()!=old[key]:
            fail('Installed sandbox worker differs from old package')


def upgrade(old,new,old_manifest,new_manifest,execute):
    validate_new_boundaries(new)
    if old_manifest['sourceSHA']==new_manifest['sourceSHA']:
        fail('Old and new source snapshots are identical')
    validate_installed(old)
    idle()
    backup=RELEASES/old_manifest['sourceSHA']
    bootstrap.check_real(RELEASES,allow_missing=True)
    if backup.exists() or backup.is_symlink():
        fail(f'Existing rollback snapshot needs review: {backup}')
    plan={'oldSourceSHA':old_manifest['sourceSHA'],'newSourceSHA':new_manifest['sourceSHA'],
          'managedOldFiles':len(old),'managedNewFiles':len(new),'privateLocalPreserved':str(ROOT/'local'),
          'rollbackSnapshot':str(backup),'serviceIsolationUpdated':False,'execute':execute}
    print(json.dumps(plan,ensure_ascii=False))
    if not execute:
        print('Plan only; service and files unchanged. Add --execute as root after review.')
        return
    if os.geteuid()!=0: fail('--execute requires root')
    validate_worker_baseline(old)
    RELEASES.mkdir(mode=0o700,parents=True,exist_ok=True)
    if RELEASES.is_symlink() or RELEASES.lstat().st_uid!=0 or RELEASES.lstat().st_mode & 0o022:
        fail('Unsafe releases directory')
    with tempfile.TemporaryDirectory(prefix='.node-upgrade-',dir=ROOT.parent) as tmp:
        stage=Path(tmp)
        stage_new(new,stage)
        if os.stat(stage).st_dev!=os.stat(ROOT).st_dev:
            fail('Staging is not on the installed source filesystem')
        # Recheck before stopping and again after stop to close the job admission race.
        validate_installed(old); idle()
        moved_old=[];moved_new=[];worker_moved=False
        try:
            service('stop')
            if is_active(FOREMAN_SERVICE): fail('Foreman became active during drain')
            state=check_private_file(CONTROL_STATE)
            if any(j.get('state') in ('queued','running') for j in state.get('jobs',[])):
                fail('A control job began while service was stopping')
            backup.mkdir(mode=0o700)
            for section in ('src','docs'):
                (ROOT/section).rename(backup/section);moved_old.append(section)
            for section in ('src','docs'):
                (stage/section).rename(ROOT/section);moved_new.append(section)
            worker=SANDBOX_WORKER
            worker.rename(backup/'worker');worker_moved=True
            bootstrap.install_sandbox_worker({'harmony-node/'+name:body for name,body in new.items()})
            service('start')
            if not healthy(): fail('New control service did not become healthy')
            print(f'Upgrade succeeded; old source retained at {backup}')
        except BaseException as error:
            # Only the control unit is managed here; Foreman and Relay are never stopped.
            try: service('stop')
            except Exception: pass
            recovery_errors=[]
            if worker_moved:
                try:
                    worker=SANDBOX_WORKER
                    if worker.exists():
                        import shutil
                        shutil.rmtree(worker)
                    (backup/'worker').rename(worker)
                except Exception as exc: recovery_errors.append(str(exc))
            for section in reversed(moved_new):
                try: (ROOT/section).rename(stage/section)
                except Exception as exc: recovery_errors.append(str(exc))
            for section in reversed(moved_old):
                try: (backup/section).rename(ROOT/section)
                except Exception as exc: recovery_errors.append(str(exc))
            if backup.exists():
                try: backup.rmdir()  # Remove only our empty rollback placeholder.
                except OSError: pass
            try: service('start')
            except Exception as exc: recovery_errors.append(str(exc))
            if not healthy(): recovery_errors.append('Old control service health not restored')
            if recovery_errors:
                fail(f'Upgrade failed ({error}); recovery needs manual inspection: {recovery_errors}')
            fail(f'Upgrade failed and old source/service were restored: {error}')


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--old-archive',required=True)
    p.add_argument('--old-sha256',required=True)
    p.add_argument('--new-archive',required=True)
    p.add_argument('--new-sha256',required=True)
    p.add_argument('--execute',action='store_true')
    args=p.parse_args()
    old_entries,old_manifest=bootstrap.validate_archive(args.old_archive,args.old_sha256,require_worker=False)
    new_entries,new_manifest=bootstrap.validate_archive(args.new_archive,args.new_sha256)
    upgrade(archive_sources(old_entries),archive_sources(new_entries),old_manifest,new_manifest,args.execute)


if __name__=='__main__':
    try: main()
    except (ValueError,OSError,subprocess.CalledProcessError) as exc:
        print(f'upgrade failed: {exc}',file=sys.stderr)
        sys.exit(1)
