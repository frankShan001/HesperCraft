#!/usr/bin/env python3
"""Prepare a pinned public Hvigor pnpm wrapper and run an unsigned SDK canary."""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

REPO = Path('/opt/harmony-factory/node')
WORKSPACES = REPO / 'local/workspaces'
FOREMAN_HOME = Path('/var/lib/harmony-node/foreman-home')
OFFLINE = Path('/var/lib/harmony-node/offline/hvigor')
CONFIG = Path('/etc/harmony-node/executor.json')
VERSION = '10.28.2'
SHA256 = 'afa99b0b4b3d11c1dad2b472f9318ae2c78673829749ded527f89f09071479a7'
INTEGRITY = 'sha512-QYcvA3rSL3NI47Heu69+hnz9RI8nJtnPdMCPGVB8MdLI56EVJbmD/rwt9kC1Q43uYCPrsfhO1DzC1lTSvDJiZA=='
MANIFEST = {'name': 'pnpm', 'version': VERSION, 'sha256': SHA256, 'integrity': INTEGRITY}


def fail(code):
    raise ValueError(code)


def real_path(path):
    if not path.is_absolute(): fail('E_PATH')
    current = Path('/')
    for part in path.parts[1:]:
        current /= part
        if current.is_symlink(): fail('E_PATH_LINK')
    return path


def public_input(root):
    real_path(root)
    archive = root / ('pnpm-' + VERSION + '.tgz')
    lock = root / ('pnpm-' + VERSION + '.lock.json')
    for path in (archive, lock):
        real_path(path)
        if not path.is_file() or path.stat().st_size > 50000000: fail('E_INPUT_MISSING')
    if json.loads(lock.read_text(encoding='utf-8')) != MANIFEST: fail('E_LOCK_MISMATCH')
    raw = archive.read_bytes()
    if hashlib.sha256(raw).hexdigest() != SHA256 or 'sha512-' + base64.b64encode(hashlib.sha512(raw).digest()).decode() != INTEGRITY:
        fail('E_INTEGRITY')
    return raw


def tree(root, uid=None, gid=None):
    result = {}
    for base, dirs, files in os.walk(root, followlinks=False):
        for name in dirs + files:
            p = Path(base) / name
            rel = p.relative_to(root).as_posix(); st = p.lstat()
            if uid is not None and (st.st_uid != uid or st.st_gid != gid): fail('E_EXISTING_UNSAFE')
            if stat.S_ISLNK(st.st_mode): result[rel] = ('link', os.readlink(p))
            elif stat.S_ISDIR(st.st_mode): result[rel] = ('dir', stat.S_IMODE(st.st_mode))
            elif stat.S_ISREG(st.st_mode) and st.st_nlink == 1:
                result[rel] = ('file', stat.S_IMODE(st.st_mode), hashlib.sha256(p.read_bytes()).hexdigest())
            else: fail('E_EXISTING_UNSAFE')
    return result


def package(raw, stage):
    modules = stage / 'node_modules'; pnpm = modules / 'pnpm'; pnpm.mkdir(parents=True)
    seen = set(); total = 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as tar:
        for item in tar:
            parts = item.name.split('/')
            if (not item.isfile() or item.name in seen or len(parts) < 2 or parts[0] != 'package' or
                    any(x in ('', '.', '..') for x in parts) or '\\' in item.name or item.size < 0): fail('E_ARCHIVE_PATH')
            seen.add(item.name); total += item.size
            if len(seen) > 5000 or total > 50000000: fail('E_ARCHIVE_SIZE')
            dest = pnpm.joinpath(*parts[1:]); dest.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(item) as src, dest.open('xb') as out: shutil.copyfileobj(src, out)
            dest.chmod(0o755 if item.mode & 0o111 else 0o644)
    metadata = json.loads((pnpm/'package.json').read_text(encoding='utf-8'))
    if metadata.get('name') != 'pnpm' or metadata.get('version') != VERSION or not (pnpm/'bin/pnpm.cjs').is_file(): fail('E_PACKAGE_VERSION')
    bins = modules / '.bin'; bins.mkdir()
    (bins/'pnpm').symlink_to('../pnpm/bin/pnpm.cjs')
    if (pnpm/'bin/pnpx.cjs').is_file(): (bins/'pnpx').symlink_to('../pnpm/bin/pnpx.cjs')
    (stage/'package.json').write_text(json.dumps({'dependencies': {'pnpm': VERSION}}, separators=(',', ':'))+'\n')
    (stage/'pnpm-integrity.lock.json').write_text(json.dumps(MANIFEST, sort_keys=True, separators=(',', ':'))+'\n')
    for base, dirs, files in os.walk(stage):
        Path(base).chmod(0o755)
        for n in files:
            p = Path(base)/n
            if not p.is_symlink(): p.chmod(0o755 if p.stat().st_mode & 0o111 else 0o644)


def user_directory(path, uid, gid):
    real_path(path)
    if path.exists():
        s = path.lstat()
        if not stat.S_ISDIR(s.st_mode) or s.st_uid != uid or s.st_gid != gid or s.st_mode & 0o022: fail('E_HOME_UNSAFE')
    else:
        path.mkdir(mode=0o700)


def prepare(home, raw, uid, gid):
    user_directory(home, uid, gid)
    if stat.S_IMODE(home.lstat().st_mode) != 0o700: fail('E_HOME_UNSAFE')
    parent = home
    for name in ('.hvigor', 'wrapper', 'tools'):
        parent = parent/name; user_directory(parent, uid, gid)
    target = parent/VERSION
    with tempfile.TemporaryDirectory(prefix='.pnpm-stage-', dir=parent) as tmp:
        stage = Path(tmp)/VERSION; stage.mkdir(mode=0o755); package(raw, stage)
        if target.exists() or target.is_symlink():
            real_path(target)
            st = target.lstat()
            if not stat.S_ISDIR(st.st_mode) or st.st_uid != uid or st.st_gid != gid or st.st_mode & 0o022: fail('E_CACHE_CONFLICT')
            if tree(stage) != tree(target, uid, gid): fail('E_CACHE_CONFLICT')
        else:
            stage.rename(target)
    return target


def config():
    real_path(CONFIG)
    st = CONFIG.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or st.st_nlink != 1 or st.st_mode & 0o077: fail('E_CONFIG_UNSAFE')
    c = json.loads(CONFIG.read_text())
    f = pwd.getpwnam('harmony-foreman')
    if c.get('foremanHome') != str(FOREMAN_HOME) or c.get('foremanUid') != f.pw_uid or c.get('foremanGid') != f.pw_gid:
        fail('E_CONFIG_IDENTITY')
    for key in ('sdkHome', 'javaHome', 'trustedNodeBin'):
        if not isinstance(c.get(key),str) or not Path(c[key]).is_absolute(): fail('E_CONFIG_MISSING')
    sdk = Path(c['sdkHome']); node = Path(c['trustedNodeBin'])/'node'; java = Path(c['javaHome'])
    hvigor = sdk/'hvigor/bin/hvigorw.js'; constants = sdk/'hvigor/hvigor/src/common/const/path-const.js'
    if not all(p.is_file() for p in (node, java/'bin/java', hvigor, constants)): fail('E_TOOLCHAIN')
    if not re.search(r'''PNPM_VERSION\s*=\s*["']10\.28\.2["']''', constants.read_text(encoding='utf-8')): fail('E_WRAPPER_VERSION')
    return sdk, node, java, hvigor


def unsigned_template(source):
    real_path(source)
    p = json.loads((source/'build-profile.json5').read_text())
    if p.get('app', {}).get('signingConfigs') != []: fail('E_TEMPLATE_SIGNING')
    for base, dirs, files in os.walk(source, followlinks=False):
        for name in dirs+files:
            f = Path(base)/name
            if f.is_symlink() or not (f.is_dir() or f.is_file()) or name.lower().endswith(('.key','.pem','.p12','.p7b','.jks')):
                fail('E_TEMPLATE_UNSAFE')


def sdk_error_codes(text):
    # Hvigor may insert color escapes between the label and its numeric code.
    clean=re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]','',text)
    return sorted(set(re.findall(r'(?i)(?:error\s*code\s*[:=]\s*|error\s*:\s*)([0-9]{6,10}(?![0-9])|E_[A-Z0-9_]+)',clean)))


def warmup(workspace, home, toolchain):
    sdk,node,java,hvigor = toolchain
    source = REPO/'src/public/foreman/templates/personal-tool'; unsigned_template(source)
    project = workspace/'public-template'; tmp = workspace/'tmp'; log = workspace/'sdk-warmup.log'; summary = workspace/'sdk-warmup.json'
    if any(os.path.lexists(x) for x in (project,tmp,log,summary)): fail('E_WARMUP_EXISTS')
    shutil.copytree(source, project); tmp.mkdir(mode=0o700)
    env={'PATH':str(node.parent)+':'+str(java/'bin')+':/usr/bin:/bin','HOME':str(home),'TMPDIR':str(tmp),'JAVA_HOME':str(java),
         'DEVECO_HOME':str(sdk),'DEVECO_SDK_HOME':str(sdk/'sdk'),'LANG':'C.UTF-8','npm_config_offline':'true',
         'HTTP_PROXY':'http://127.0.0.1:9','HTTPS_PROXY':'http://127.0.0.1:9',
         'http_proxy':'http://127.0.0.1:9','https_proxy':'http://127.0.0.1:9','NODE_USE_ENV_PROXY':'1'}
    with log.open('xb') as output:
        os.chmod(log,0o600)
        try:
            proc = subprocess.run([str(node),str(hvigor),'assembleHap','--mode','module','-p','product=default','--no-daemon'],
                cwd=project,env=env,stdout=output,stderr=subprocess.STDOUT,timeout=600)
            exitcode=proc.returncode
        except subprocess.TimeoutExpired: exitcode=-1
        except OSError: exitcode=-2
    text=log.read_text(encoding='utf-8',errors='replace')
    codes=sdk_error_codes(text)
    hap=any(p.is_file() and p.stat().st_size>0 for p in (project/'entry/build/default/outputs/default').glob('*-unsigned.hap'))
    result={'sdkReady':exitcode==0 and hap,'exitCode':exitcode,'sdkErrorCodes':codes,'unsignedHapExists':hap}
    if not result['sdkReady']:result['error']='E_SDK_WARMUP'
    summary.write_text(json.dumps(result)+'\n');os.chmod(summary,0o600)
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--canary-id'); group.add_argument('--prepare-foreman',action='store_true'); group.add_argument('--prepare-ai',action='store_true')
    args=parser.parse_args()
    try:
        if os.geteuid()!=0: fail('E_ROOT_REQUIRED')
        toolchain=config()
        home=FOREMAN_HOME
        f=pwd.getpwnam('harmony-ai' if args.prepare_ai else 'harmony-foreman'); uid,gid=f.pw_uid,f.pw_gid
        if args.prepare_ai:
            c=json.loads(CONFIG.read_text());home=Path(c['aiHome']);real_path(home)
            if c.get('aiUid')!=uid or c.get('aiGid')!=gid or home!=Path(f.pw_dir):fail('E_CONFIG_IDENTITY')
        # All work in Foreman-writable directories occurs after irreversible privilege drop.
        os.setgroups([]); os.setgid(gid); os.setuid(uid)
        if args.canary_id:
            if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,39}',args.canary_id): fail('E_CANARY_ID')
            workspace=WORKSPACES/('sdk-warmup-'+args.canary_id); real_path(workspace)
            st=workspace.lstat()
            if not stat.S_ISDIR(st.st_mode) or st.st_uid!=uid or st.st_gid!=gid or st.st_mode & 0o077: fail('E_WORKSPACE_UNSAFE')
            raw=public_input(workspace/'offline'); home=workspace/'home'; prepare(home,raw,uid,gid)
            result=warmup(workspace,home,toolchain)
        else:
            raw=public_input(OFFLINE);prepare(home,raw,uid,gid)
            result={'wrapperReady':True,'sdkReady':False}
        print(json.dumps(result))
        return 0 if result.get('wrapperReady') or result.get('sdkReady') else 1
    except (OSError, ValueError, KeyError, tarfile.TarError, json.JSONDecodeError) as exc:
        code=str(exc) if re.fullmatch(r'E_[A-Z0-9_]+',str(exc)) else 'E_WARMUP_FAILED'
        print(json.dumps({'error':code,'sdkReady':False}),file=sys.stderr);return 1


if __name__=='__main__':sys.exit(main())
