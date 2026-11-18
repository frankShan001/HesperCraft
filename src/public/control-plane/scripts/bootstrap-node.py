#!/usr/bin/env python3
"""Verify a harmony-node release before installing its private Linux services."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import grp
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path('/opt/harmony-factory/node')
ETC = Path('/etc/harmony-node')
VAR = Path('/var/lib/harmony-node')
CONTROL = VAR / 'control'
TOOLS = Path('/var/lib/harmony-node-tools')
AI_HOME = VAR / 'ai-home'
FOREMAN_HOME = VAR / 'foreman-home'
PACKAGES = VAR / 'packages'
PACKAGE_GROUP = 'harmony-packages'
DEV_CLI_PREFIX = Path('/opt/harmony-node/deveco-cli-1.3.10')
DEV_CLI_PACKAGE = DEV_CLI_PREFIX / 'node_modules/@deveco/deveco-cli'
HELPER = ROOT / 'src/public/control-plane/scripts/node-helper.cjs'
MAX_ARCHIVE = 64 * 1024 * 1024
MAX_TOTAL = 256 * 1024 * 1024


def fail(message):
    raise ValueError(message)


CENTER_PATHS = (Path('/opt/harmony-center'), Path('/etc/harmony-center'),
                Path('/var/lib/harmony-center'), Path('/var/lib/harmony-center-acme'))


def reject_center_path(value):
    path = Path(os.path.abspath(value))
    if any(path == root or path.is_relative_to(root) for root in CENTER_PATHS):
        fail('Public center paths cannot be used by personal node runtime or inputs')
    return path


def check_real(path, *, allow_missing=False):
    """Reject links in the entire path, including an existing final component."""
    cur = Path('/')
    parts = Path(path).parts[1:]
    for i, part in enumerate(parts):
        cur /= part
        try:
            st = cur.lstat()
        except FileNotFoundError:
            if allow_missing:
                continue
            fail(f'Missing required path: {cur}')
        if stat.S_ISLNK(st.st_mode) or (i < len(parts)-1 and not stat.S_ISDIR(st.st_mode)):
            fail(f'Unsafe path component: {cur}')
    return Path(path)


def check_root_controlled_parents(path):
    cur = Path('/')
    for part in Path(path).parts[1:]:
        cur /= part
        if not cur.exists(): break
        st = cur.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022:
            fail(f'Path ancestry is not root controlled: {cur}')


def validate_archive(archive, expected, require_worker=True):
    archive = Path(archive)
    reject_center_path(archive)
    if not archive.is_absolute() or not re.fullmatch(r'[a-fA-F0-9]{64}', expected):
        fail('Archive path must be absolute and SHA-256 must be 64 hex digits')
    check_real(archive)
    st = archive.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_ARCHIVE:
        fail('Archive must be a bounded regular file')
    raw = archive.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected.lower():
        fail('Archive SHA-256 mismatch')
    entries = {}
    total = 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as tar:
        for member in tar:
            name = member.name
            if (not member.isfile() or member.uid != 0 or member.gid != 0 or
                member.mode != 0o644 or member.size < 0 or
                not name.startswith('harmony-node/') or
                not re.fullmatch(r'[\x20-\x7e]+', name) or
                '\\' in name or ':' in name or
                any(x in ('', '.', '..') for x in name.split('/')) or name in entries):
                fail('Unsafe or duplicate tar entry')
            total += member.size
            if total > MAX_TOTAL or len(entries) >= 4000:
                fail('Archive limits exceeded')
            entries[name] = tar.extractfile(member).read()
    manifest_raw = entries.pop('harmony-node/MANIFEST.json', None)
    if manifest_raw is None:
        fail('Missing archive manifest')
    try:
        manifest = json.loads(manifest_raw)
    except (ValueError, UnicodeError):
        fail('Invalid archive manifest')
    if (set(manifest) != {'formatVersion','packageVersion','createdAt','archive','sourceSHA','files'} or
        manifest['formatVersion'] != 1 or manifest['archive'] != archive.name or
        not re.fullmatch(r'[a-f0-9]{64}', manifest['sourceSHA']) or
        not isinstance(manifest['files'], list) or len(manifest['files']) != len(entries)):
        fail('Archive manifest schema mismatch')
    ordered = []
    for item in manifest['files']:
        if set(item) != {'path','bytes','sha256'} or item['path'] not in entries:
            fail('Unexpected manifest path')
        body = entries[item['path']]
        if item['bytes'] != len(body) or hashlib.sha256(body).hexdigest() != item['sha256']:
            fail('Manifest file mismatch')
        ordered.append(item['path'])
    if ordered != sorted(set(ordered)):
        fail('Manifest paths are duplicated or unordered')
    source = ''.join(f"{x['path']}\0{x['sha256']}\0{x['bytes']}\n" for x in manifest['files']).encode()
    if hashlib.sha256(source).hexdigest() != manifest['sourceSHA']:
        fail('Manifest sourceSHA mismatch')
    for name in entries:
        if name.startswith('harmony-node/src/private/center/'):
            fail('Node release contains private center implementation')
        parts = name.split('/')
        if any('/'.join(parts[:i]) in entries for i in range(1, len(parts))):
            fail('File/directory collision')
    # Older signed-off releases predate chat discovery and remain valid upgrade
    # baselines. When either discovery module exists, require the complete pair.
    discovery = ['src/public/foreman/src/assistant-discovery.js', 'src/public/catalog/src/discovery.js']
    if any('harmony-node/'+x in entries for x in discovery) and any('harmony-node/'+x not in entries for x in discovery):
        fail('Release is missing a discovery runtime dependency')
    required = ['src/public/control-plane/src/cli.js','src/public/control-plane/scripts/node-helper.cjs',
                'src/public/foreman/src/index.js','src/public/relay/src/server.js',
                'src/public/delivery/harmony_delivery/__init__.py',
                'src/public/delivery/node_modules/json5/lib/index.js',
                'src/public/catalog/src/index.js','src/public/catalog/src/source-review.js',
                'src/public/catalog/src/remote.js','src/public/catalog/src/remote_inspect.js',
                'src/public/catalog/src/remote_identity.js','src/public/catalog/data/center.json',
                'src/public/catalog/node_modules/json5/lib/index.js']
    if require_worker:
        required += ['src/public/catalog/src/remote_worker.js','src/public/catalog/src/remote_artifacts.js',
                     'src/public/catalog/src/remote_archive.js','src/public/catalog/src/app-details.js']
    if any('harmony-node/'+x not in entries for x in required):
        fail('Release is missing required runtime source')
    return entries, manifest


def run(*args):
    # Root system commands use trusted standard directories, independent of caller PATH.
    subprocess.run(args, check=True, env={**os.environ, 'PATH': '/usr/sbin:/usr/bin:/sbin:/bin'})


def ensure_directory(path, mode, owner='root', group=None):
    check_real(path, allow_missing=True)
    path.mkdir(parents=True, exist_ok=True)
    if not path.is_dir(): fail(f'Not a directory: {path}')
    uid = pwd.getpwnam(owner).pw_uid if owner != 'root' else 0
    gid = grp.getgrnam(group or owner).gr_gid if group or owner != 'root' else 0
    os.chown(path, uid, gid)
    path.chmod(mode)


def write_once(path, body, mode=0o600, group=None):
    check_real(path, allow_missing=True)
    if path.exists():
        st = path.lstat()
        target_gid = grp.getgrnam(group).gr_gid if group else 0
        if (not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != target_gid or
            st.st_mode & 0o022 or st.st_mode & 0o777 != mode):
            fail(f'Existing configuration has unsafe ownership or mode: {path}')
        if path.read_bytes() != body:
            fail(f'Existing configuration differs; inspect without replacing: {path}')
        return
    with path.open('xb') as stream:
        stream.write(body)
        stream.flush(); os.fsync(stream.fileno())
    os.chown(path, 0, grp.getgrnam(group).gr_gid if group else 0)
    path.chmod(mode)


def account(name, home):
    try:
        user = pwd.getpwnam(name)
    except KeyError:
        run('useradd','--system','--user-group','--home-dir',str(home),
            '--shell','/usr/sbin/nologin',name)
        user = pwd.getpwnam(name)
    if (user.pw_dir != str(home) or user.pw_shell != '/usr/sbin/nologin' or
        user.pw_uid == 0 or user.pw_gid != grp.getgrnam(name).gr_gid):
        fail(f'Existing {name} identity has unexpected home or shell')
    return user


def package_storage():
    try:
        group = grp.getgrnam(PACKAGE_GROUP)
    except KeyError:
        run('groupadd', '--system', PACKAGE_GROUP)
        group = grp.getgrnam(PACKAGE_GROUP)
    if group.gr_gid == 0: fail('Package group must not be root')
    check_real(PACKAGES, allow_missing=True)
    owner = pwd.getpwnam('harmony-foreman').pw_uid
    if PACKAGES.exists():
        st = PACKAGES.lstat()
        if (not stat.S_ISDIR(st.st_mode) or st.st_uid != owner or st.st_gid != group.gr_gid
                or stat.S_IMODE(st.st_mode) != 0o2750):
            fail('Existing package storage ownership or mode differs')
    else:
        PACKAGES.mkdir(mode=0o750)
        os.chown(PACKAGES, owner, group.gr_gid)
        PACKAGES.chmod(0o2750)


def runtime_node(directory):
    directory = Path(directory)
    reject_center_path(directory)
    if not directory.is_absolute(): fail('--runtime-bin must be an absolute Node.js 24 directory')
    check_real(directory)
    cur = Path('/')
    for part in directory.parts[1:]:
        cur /= part
        st = cur.lstat()
        if st.st_uid != 0 or st.st_mode & 0o022:
            fail('Node binary directory ancestry must be root controlled')
    choices = [directory/'node', directory/'bin/node']
    node = next((p for p in choices if p.is_file()), None)
    if node is None: fail('Node binary missing from --runtime-bin')
    check_real(node)
    if not stat.S_ISREG(node.lstat().st_mode) or node.lstat().st_nlink != 1 or node.lstat().st_uid != 0 or node.lstat().st_mode & 0o022:
        fail('Node binary must be root-owned and not group/other writable')
    version = subprocess.check_output([str(node),'--version'],text=True,timeout=10).strip()
    if not re.fullmatch(r'v24\.\d+\.\d+',version): fail('Node.js 24 is required')
    npm = npm_cli(node)
    check_real(npm)
    npm_stat = npm.lstat()
    if (not stat.S_ISREG(npm_stat.st_mode) or npm_stat.st_nlink != 1 or npm_stat.st_uid != 0 or npm_stat.st_mode & 0o022):
        fail('Runtime must contain a root-owned npm CLI')
    npm_env = {'PATH':f'{node.parent}:/usr/bin:/bin','HOME':'/nonexistent','TMPDIR':'/tmp',
               'npm_config_userconfig':'/dev/null',
               'npm_config_globalconfig':'/nonexistent/harmony-npm-global.conf'}
    npm_version = subprocess.check_output([str(node),str(npm),'--version'],text=True,timeout=10,env=npm_env).strip()
    if not re.fullmatch(r'\d+\.\d+\.\d+',npm_version): fail('Node runtime npm CLI did not start')
    return node, version


def npm_cli(node):
    candidates = [node.parent.parent/'lib/node_modules/npm/bin/npm-cli.js',
                  node.parent/'lib/node_modules/npm/bin/npm-cli.js']
    npm = next((p for p in candidates if p.is_file()), None)
    if npm is None: fail('Complete Node.js runtime with npm CLI is required')
    return npm


def sdk_check(sdk, java):
    if not sdk and not java: return 'unconfigured'
    if not sdk or not java: fail('--sdk-home and --java-home must be provided together')
    sdk, java = Path(sdk), Path(java)
    reject_center_path(sdk); reject_center_path(java)
    if not sdk.is_absolute() or not java.is_absolute(): fail('SDK and Java paths must be absolute')
    for p in (sdk,java): check_real(p)
    required = [sdk/'hvigor/bin/hvigorw.js', sdk/'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar',
                sdk/'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar', java/'bin/java']
    if any(not x.is_file() for x in required): fail('Linux Command Line Tools or JAVA_HOME is incomplete')
    for item in required: reject_center_path(item.resolve(strict=True))
    return 'configured; build, signing and device still need independent verification'


def dependency_inputs(args, node):
    install_lab = getattr(args,'install_lab_signing_cli',False)
    if bool(args.install_dependencies) != bool(args.wheelhouse):
        fail('--install-dependencies requires --wheelhouse; --wheelhouse requires --install-dependencies')
    if bool(install_lab) != bool(args.npm_cache):
        fail('--install-lab-signing-cli requires --npm-cache; --npm-cache requires --install-lab-signing-cli')
    wheelhouse = Path(args.wheelhouse) if args.wheelhouse else None
    cache = Path(args.npm_cache) if args.npm_cache else None
    for source in (wheelhouse, cache):
        if source is None: continue
        reject_center_path(source)
        if not source.is_absolute(): fail('Dependency source directories must be absolute')
        check_real(source)
        if not source.is_dir(): fail(f'Dependency source is not a directory: {source}')
    npm = None
    if install_lab:
        npm = npm_cli(node)
        check_real(npm)
        if not npm.is_file(): fail('Node.js npm CLI is missing from the runtime directory')
    return {'wheelhouse':wheelhouse,'labCache':cache,'labNpm':npm}


def seal_dependency_tree(root):
    """Allow only internal, non-dangling npm links; seal files against non-root writes."""
    modules = root / 'node_modules'
    if not modules.is_dir() or modules.is_symlink(): fail('npm ci produced no safe node_modules')
    for base, dirs, names in os.walk(root, followlinks=False):
        for name in dirs + names:
            item = Path(base) / name
            st = item.lstat()
            if stat.S_ISLNK(st.st_mode):
                if os.path.isabs(os.readlink(item)) or not item.resolve(strict=True).is_relative_to(modules.resolve()):
                    fail('npm dependency link escapes node_modules')
                os.lchown(item, 0, 0)
            elif stat.S_ISDIR(st.st_mode):
                os.chown(item, 0, 0); item.chmod(0o755)
            elif stat.S_ISREG(st.st_mode) and st.st_nlink == 1:
                os.chown(item, 0, 0); item.chmod(st.st_mode & 0o755)
            else:
                fail('Unsupported npm dependency entry')
    os.chown(root, 0, 0); root.chmod(0o755)


def dependency_tree(root):
    result = {}
    for base, dirs, names in os.walk(root, followlinks=False):
        for name in dirs + names:
            item = Path(base) / name
            relative = item.relative_to(root).as_posix()
            st = item.lstat()
            if st.st_uid != 0 or st.st_gid != 0: fail('Existing dependency ownership differs')
            if stat.S_ISLNK(st.st_mode):
                if os.path.isabs(os.readlink(item)) or not item.resolve(strict=True).is_relative_to((root/'node_modules').resolve()):
                    fail('Existing dependency link escapes node_modules')
                result[relative] = ('link', os.readlink(item))
            elif stat.S_ISDIR(st.st_mode) and stat.S_IMODE(st.st_mode) == 0o755:
                result[relative] = ('dir',)
            elif stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and not st.st_mode & 0o022:
                result[relative] = ('file', stat.S_IMODE(st.st_mode), hashlib.sha256(item.read_bytes()).hexdigest())
            else: fail('Existing dependency has unsafe type or mode')
    return result


def install_python_dependencies(wheelhouse):
    requirements = ROOT/'src/public/control-plane/scripts/requirements-linux.lock'
    venv = ROOT/'local/venv'
    check_real(venv,allow_missing=True)
    private_env = ('/usr/bin/env','-i','PATH=/usr/bin:/bin','LANG=C.UTF-8',f'HOME={FOREMAN_HOME}','PYTHONNOUSERSITE=1',
                   'PIP_CONFIG_FILE=/dev/null','PIP_NO_CACHE_DIR=1')
    if not venv.exists():
        run('runuser','-u','harmony-foreman','--',*private_env,'python3','-m','venv',str(venv))
    python = venv/'bin/python3'
    if not python.is_file(): fail('Python virtual environment was not created')
    run('runuser','-u','harmony-foreman','--',*private_env,str(python),'-m','pip','install',
        '--no-index',f'--find-links={wheelhouse}','--no-deps','--only-binary=:all:',
        '-r',str(requirements))
    run('runuser','-u','harmony-foreman','--',*private_env,str(python),'-m','pip','check')
    print('Locked Python dependencies installed offline in the Foreman environment; AGC project access remains separately checked.')


def install_lab_signing_cli(cache, npm, node):
    parent = DEV_CLI_PREFIX.parent
    check_real(parent, allow_missing=True)
    check_root_controlled_parents(parent)
    parent.mkdir(parents=True, exist_ok=True, mode=0o755)
    check_root_controlled_parents(parent)
    stage = Path(tempfile.mkdtemp(prefix='.deveco-cli-stage-',dir=parent))
    try:
        os.chown(stage,pwd.getpwnam('harmony-tools').pw_uid,grp.getgrnam('harmony-tools').gr_gid)
        for filename in ('package.json','package-lock.json'):
            target = stage/filename
            shutil.copy2(ROOT/'src/public/delivery'/filename,target)
            os.chown(target,pwd.getpwnam('harmony-tools').pw_uid,grp.getgrnam('harmony-tools').gr_gid)
        run('runuser','-u','harmony-tools','--','/usr/bin/env','-i',
            f'PATH={node.parent}:/usr/bin:/bin','LANG=C.UTF-8',f'HOME={TOOLS}',
            'npm_config_userconfig=/dev/null','npm_config_globalconfig=/dev/null',
            str(node),str(npm),'ci','--offline','--ignore-scripts','--omit=dev','--include=optional',
            '--no-audit','--no-fund','--prefix',str(stage),'--cache',str(cache))
        seal_dependency_tree(stage)
        if not (stage/'node_modules/@deveco/deveco-cli/package.json').is_file():
            fail('DevEco CLI package missing after offline install')
        if DEV_CLI_PREFIX.exists() or DEV_CLI_PREFIX.is_symlink():
            check_real(DEV_CLI_PREFIX)
            st = DEV_CLI_PREFIX.lstat()
            if not stat.S_ISDIR(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or st.st_mode & 0o022:
                fail('Existing DevEco CLI prefix is unsafe')
            if dependency_tree(stage) != dependency_tree(DEV_CLI_PREFIX):
                fail('Existing DevEco CLI prefix differs; inspect before continuing')
        else:
            stage.rename(DEV_CLI_PREFIX)
        print('Optional isolated Lab DevEco CLI installed offline; AGC Connect API remains the default new-application path.')
    finally:
        if stage.exists(): shutil.rmtree(stage)


def install_files(entries):
    check_real(ROOT, allow_missing=True)
    check_root_controlled_parents(ROOT.parent)
    if ROOT.exists():
        if ROOT.lstat().st_uid != 0 or ROOT.lstat().st_mode & 0o022:
            fail('Existing code root is not root controlled')
        for name, body in entries.items():
            dest = ROOT / name.removeprefix('harmony-node/')
            check_real(dest, allow_missing=True)
            st = dest.lstat() if dest.exists() else None
            if not st or not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022 or dest.read_bytes() != body:
                fail(f'Existing deployment differs; inspect before upgrade: {dest}')
        return
    ROOT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.harmony-node-stage-',dir=ROOT.parent) as stage:
        staged = Path(stage)/'node'; staged.mkdir(mode=0o755)
        for name, body in entries.items():
            dest = staged / name.removeprefix('harmony-node/')
            dest.parent.mkdir(parents=True,exist_ok=True)
            cursor = dest.parent
            while cursor != staged.parent:
                cursor.chmod(0o755)
                cursor = cursor.parent
            dest.write_bytes(body); dest.chmod(0o644)
        staged.rename(ROOT)
    os.chown(ROOT,0,0); ROOT.chmod(0o755)


def normalize_origins(public_origin, browser_origin=None):
    from urllib.parse import urlsplit
    def normalize(value):
        if not isinstance(value, str) or any(ord(c) < 33 or ord(c) == 127 for c in value):
            fail('Origin must be an HTTPS origin without path or credentials')
        try:
            u = urlsplit(value)
            port = u.port
            if (u.scheme != 'https' or not u.hostname or u.username is not None or u.password is not None or
                    u.path or u.query or u.fragment or port is not None and not 1 <= port <= 65535):
                fail('Origin must be an HTTPS origin without path or credentials')
            hostname = u.hostname.encode('idna').decode('ascii').lower()
            if not re.fullmatch(r'[a-z0-9.:-]+', hostname): fail('Invalid origin hostname')
            authority = '[' + hostname + ']' if ':' in hostname else hostname
            return 'https://' + authority + (':' + str(port) if port not in (None,443) else ''), authority
        except (ValueError, UnicodeError):
            fail('Origin must be an HTTPS origin without path or credentials')
    public, authority = normalize(public_origin)
    browser, _ = normalize(browser_origin if browser_origin is not None else 'https://' + authority + ':9443')
    if public == browser: fail('Public and private browser origins must be different')
    return public, browser


def merged_control_config(existing, args, node):
    if existing.get('origin') != args.origin or existing.get('host') != '127.0.0.1' or existing.get('port') != 8765:
        fail('Existing control identity or origin differs; inspect before continuing')
    expected = {'executorConfig':str(ETC/'control-executor.json'), 'installRoot':str(TOOLS),
                'trustedNodeBin':str(node.parent), 'browserOrigin':args.browser_origin,
                'mobilePort':args.mobile_port, 'artifactRoot':str(PACKAGES)}
    if any(existing.get(key) not in (None,value) for key,value in expected.items()):
        fail('Existing control identity or paths differ; inspect before continuing')
    result = dict(existing)
    result.update(expected)
    return result, result != existing


def nginx_snippets(mobile_port):
    header = "# Review and merge into its own TLS server block; never replace an existing server.\n"
    def snippet(port):
        return header + ("location /console/ {\n"
            f"    proxy_pass http://127.0.0.1:{port};\n"
            "    proxy_set_header Host $http_host;\n"
            "    proxy_set_header X-Forwarded-Proto $scheme;\n}\n")
    packages = ('location ^~ /console/api/v1/packages/ {\n'
        f'    proxy_pass http://127.0.0.1:{mobile_port};\n'
        '    proxy_buffering off;\n    proxy_set_header Host $http_host;\n'
        '    proxy_set_header X-Forwarded-Proto $scheme;\n'
        '    proxy_set_header Authorization $http_authorization;\n'
        '    proxy_set_header Range $http_range;\n'
        '    proxy_set_header If-Range $http_if_range;\n'
        '    proxy_set_header Cookie "";\n    proxy_hide_header Set-Cookie;\n'
        '    access_log off;\n}\n')
    callbacks = ''.join(
        f'location = /console/api/v1/git/callback/{provider} {{\n'
        '    proxy_pass http://127.0.0.1:8765;\n'
        '    proxy_set_header Host $http_host;\n'
        '    proxy_set_header X-Forwarded-Proto $scheme;\n'
        '    access_log off;\n}\n' for provider in ('github','gitcode'))
    return header + packages + callbacks + snippet(mobile_port)[len(header):], header + callbacks + snippet(8765)[len(header):]


def build_helper_config(node, args):
    return {'repoRoot':str(ROOT),'stateDir':str(CONTROL),'controlStateDir':str(CONTROL),'installRoot':str(TOOLS),
                     'controlUid':pwd.getpwnam('harmony-control').pw_uid,
                     'installerUid':pwd.getpwnam('harmony-tools').pw_uid,'installerGid':grp.getgrnam('harmony-tools').gr_gid,
                     'aiUid':pwd.getpwnam('harmony-ai').pw_uid,'aiGid':grp.getgrnam('harmony-ai').gr_gid,
                     'aiHome':str(AI_HOME),'trustedNodeBin':str(node.parent),'aiImage':None,
                     'foremanPython':str(ROOT/'local/venv/bin/python3'),'foremanHome':str(FOREMAN_HOME),
                     'foremanUid':pwd.getpwnam('harmony-foreman').pw_uid,'foremanGid':grp.getgrnam('harmony-foreman').gr_gid,
                     'foremanTaskFile':str(ROOT/'local/jobs-v2/tasks.json'),
                     'devecoCliPackageRoot':str(DEV_CLI_PACKAGE),'signingAuthDir':str(FOREMAN_HOME/'signing-authorization'),
                     'activeProfileFile':str(ETC/'active-profile.json'),
                     'controlService':'harmony-control.service','foremanService':'harmony-foreman.service',
                     **({'sdkHome':args.sdk_home,'javaHome':args.java_home} if args.sdk_home else {})}


def service_units(node):
    cli = ROOT/'src/public/control-plane/src/cli.js'
    control_service = f'''[Unit]
Description=Harmony node control plane
After=network.target systemd-tmpfiles-setup.service
[Service]
User=harmony-control
Group=harmony-control
SupplementaryGroups={PACKAGE_GROUP}
WorkingDirectory={ROOT}
ExecStart={node} {cli} serve --state-dir {CONTROL}
Restart=on-failure
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
InaccessiblePaths=-/opt/harmony-center -/etc/harmony-center -/var/lib/harmony-center -/var/lib/harmony-center-acme -/etc/letsencrypt
MemoryHigh=1024M
MemoryMax=1280M
CPUQuota=100%
TasksMax=128
ReadWritePaths={CONTROL} {TOOLS} {AI_HOME} {FOREMAN_HOME} {VAR}/ai-work {VAR}/ai-tool-homes {VAR}/offline-cli-work {VAR}/relay-enrollment /opt/harmony-factory/relay {ETC} /var/lib/containers /run/containers /run/libpod /run/lock /run/netns /var/lib/cni /run/xtables.lock /run/crun
ReadOnlyPaths={PACKAGES}
UMask=0077
[Install]
WantedBy=multi-user.target
'''
    foreman_service = f'''[Unit]
Description=Harmony cloud Foreman (manual activation)
After=network.target
[Service]
User=harmony-foreman
Group=harmony-foreman
SupplementaryGroups={PACKAGE_GROUP}
WorkingDirectory={ROOT}
Environment=PYTHONPATH={ROOT}/src/public/delivery
Environment=PATH={ROOT}/local/venv/bin:{node.parent}:/usr/bin:/bin
EnvironmentFile=-{ETC}/foreman.env
ExecStart={node} {ROOT}/src/public/foreman/src/supervisor.js
Restart=on-failure
PrivateTmp=true
ProtectHome=true
InaccessiblePaths=-/opt/harmony-center -/etc/harmony-center -/var/lib/harmony-center -/var/lib/harmony-center-acme -/etc/letsencrypt
MemoryHigh=768M
MemoryMax=1024M
CPUQuota=150%
TasksMax=256
ReadWritePaths={ROOT}/local {FOREMAN_HOME} {PACKAGES}
UMask=0077
[Install]
WantedBy=multi-user.target
'''
    return control_service, foreman_service


def ensure_root_directory(path,mode):
    check_real(path,allow_missing=True)
    if path.exists():
        st=path.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=0 or st.st_gid!=0 or stat.S_IMODE(st.st_mode)!=mode:
            fail('Existing root directory ownership or mode differs')
    else:
        ensure_directory(path,mode)


def ensure_safe_root_parent(path):
    """Create missing storage parents; never change an existing directory."""
    check_real(path,allow_missing=True)
    check_root_controlled_parents(path.parent)
    if path.exists():
        st=path.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=0 or st.st_mode & 0o022:
            fail('Existing Podman directory is not root controlled')
    else:
        ensure_directory(path,0o755)


def podman_tmpfiles():
    # Prefix ':' preserves mode and ownership if another service created it first.
    return b'd /run/containers :0755 :root :root -\nd /run/libpod :0755 :root :root -\n'


def install_sandbox_worker(entries):
    """Install only manifest-verified worker files; never replace an existing worker."""
    root = Path('/var/lib/harmony-catalog-sandbox')
    ensure_root_directory(root, 0o755)
    worker = root / 'worker'
    ensure_root_directory(worker, 0o755)
    for name in ('remote_worker.js', 'remote_artifacts.js', 'remote_archive.js',
                 'remote_identity.js', 'remote_inspect.js', 'source-review.js', 'app-details.js', 'index.js'):
        key = 'harmony-node/src/public/catalog/src/' + name
        if key not in entries:
            fail('Release is missing a sandbox worker dependency')
        check_real(worker / name, allow_missing=True)
        write_once(worker / name, entries[key], 0o644)
    modules = worker / 'node_modules'
    ensure_root_directory(modules, 0o755)
    package = modules / 'json5'
    ensure_root_directory(package, 0o755)
    prefix = 'harmony-node/src/public/catalog/node_modules/json5/'
    for key, content in entries.items():
        if not key.startswith(prefix): continue
        relative = key[len(prefix):]
        if not re.fullmatch(r'(?:package\.json|LICENSE\.md|lib/[A-Za-z0-9_.-]+\.js)', relative):
            fail('Unexpected sandbox dependency')
        target = package / relative
        if target.parent != package:
            ensure_root_directory(target.parent, 0o755)
        check_real(target, allow_missing=True)
        write_once(target, content, 0o644)
    incoming = root / 'incoming'
    check_real(incoming, allow_missing=True)
    if incoming.exists():
        info = incoming.lstat(); account_info = pwd.getpwnam('harmony-foreman')
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != account_info.pw_uid or stat.S_IMODE(info.st_mode) != 0o700:
            fail('Existing sandbox incoming directory differs')
    else:
        ensure_directory(incoming, 0o700, 'harmony-foreman')


def ensure_offline_cli_work(path):
    ensure_root_directory(path,0o700)


def foreman_environment(args,node):
    env = (f'HOME={FOREMAN_HOME}\nDEVECO_CLI_PACKAGE_ROOT={DEV_CLI_PACKAGE}\n'
           f'FACTORY_PAIRING_FILE={FOREMAN_HOME}/relay-pairing.json\n'
           f'FACTORY_TASK_DIR={ROOT}/local/jobs-v2\n'
           f'PIPELINE_CONFIG_FILE={ROOT}/local/config/pipeline.json\n'
           f'FACTORY_PUSH_CONFIG={FOREMAN_HOME}/push/push-config.json\n'
           # Only the original HesperCraft author (GitCode: shansjl) may change the public catalog location.
           'FACTORY_CATALOG_URL=https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/apps/catalog.json\n'
           'AI_PROVIDER=cli\n'
           f'AI_EXECUTABLE={node}\n'
           f"AI_ARGS_JSON='[\"{ROOT}/src/public/control-plane/scripts/ai-cloud-client.cjs\"]'\n"
           'AI_INPUT_MODE=stdin\n')
    if args.sdk_home:
        env += f'DEVECO_HOME={args.sdk_home}\nJAVA_HOME={args.java_home}\nPATH={ROOT}/local/venv/bin:{node.parent}:{Path(args.java_home)/"bin"}:/usr/bin:/bin\n'
    return env


def install(args, entries, node):
    if os.geteuid() != 0: fail('--execute requires root')
    for name, home in [('harmony-control',CONTROL),('harmony-foreman',ROOT/'local'),
                       ('harmony-tools',TOOLS),('harmony-ai',AI_HOME)]: account(name,home)
    if args.sdk_home:
        if not shutil.which('setfacl'): fail('SDK read access requires the acl host package')
        uid = pwd.getpwnam('harmony-ai').pw_uid
        # Official tools only; keep the sandbox mount read-only and never grant
        # access to the separate signing or account directories. -P skips links.
        for tools_root in (args.sdk_home, args.java_home):
            run('setfacl','-R','-P','-m',f'u:{uid}:rX',tools_root)
        run('runuser','-u','harmony-ai','--','test','-r',str(Path(args.sdk_home)/'hvigor/bin/hvigorw.js'))
    ensure_directory(VAR,0o755)
    package_storage()
    ensure_directory(CONTROL,0o700,'harmony-control')
    if FOREMAN_HOME.exists() or FOREMAN_HOME.is_symlink():
        check_real(FOREMAN_HOME)
        st = FOREMAN_HOME.lstat()
        account_info = pwd.getpwnam('harmony-foreman')
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != account_info.pw_uid or st.st_gid != account_info.pw_gid or stat.S_IMODE(st.st_mode) != 0o700:
            fail('Existing Foreman home ownership or mode differs')
    else:
        ensure_directory(FOREMAN_HOME,0o700,'harmony-foreman')
    ensure_directory(TOOLS,0o755)
    ensure_directory(AI_HOME,0o700,'harmony-ai')
    ensure_directory(VAR/'ai-work',0o700)
    ensure_root_directory(VAR/'ai-tool-homes',0o700)
    ensure_offline_cli_work(VAR/'offline-cli-work')
    ensure_root_directory(VAR/'relay-enrollment',0o700)
    ensure_root_directory(Path('/opt/harmony-factory/relay'),0o755)
    for path in (Path('/var/lib/containers'),Path('/run/containers'),Path('/run/libpod')):
        ensure_safe_root_parent(path)
    write_once(Path('/etc/tmpfiles.d/harmony-node-podman.conf'),podman_tmpfiles(),0o644)
    ensure_directory(Path('/run/netns'),0o755)
    write_once(Path('/etc/tmpfiles.d/harmony-node.conf'),b'd /run/netns 0755 root root -\nf /run/xtables.lock 0600 root root -\n',0o644)
    write_once(Path('/etc/tmpfiles.d/harmony-node-crun.conf'),
               b'd /run/crun 0700 root root -\n',0o644)
    run('systemd-tmpfiles','--create','/etc/tmpfiles.d/harmony-node-crun.conf')
    ensure_directory(Path('/var/lib/cni'),0o755)
    if not Path('/run/xtables.lock').exists(): Path('/run/xtables.lock').touch(mode=0o600)
    ensure_directory(ETC,0o755)
    install_files(entries)
    ensure_directory(ROOT/'local',0o700,'harmony-foreman')
    install_sandbox_worker(entries)
    dependencies=dependency_inputs(args,node)
    if dependencies['wheelhouse']:
        print('SETUP_PHASE:python',flush=True)
        install_python_dependencies(dependencies['wheelhouse'])
    if dependencies['labCache']:
        install_lab_signing_cli(dependencies['labCache'],dependencies['labNpm'],node)
    print('SETUP_PHASE:control',flush=True)
    cli = ROOT/'src/public/control-plane/src/cli.js'
    config = CONTROL/'config.json'
    if not config.exists():
        run('runuser','-u','harmony-control','--',str(node),str(cli),'init',
            '--state-dir',str(CONTROL),'--origin',args.origin,'--browser-origin',args.browser_origin,
            '--mobile-port',str(args.mobile_port))
    if not any((CONTROL/name).is_file() for name in ('owner-token','owner-password.json')): fail('Missing owner credentials in existing control state')
    existing = json.loads(config.read_text())
    updated, changed = merged_control_config(existing,args,node)
    if changed:
        temp = CONTROL/'config.bootstrap.tmp'
        with temp.open('x') as stream: json.dump(updated,stream,indent=2); stream.write('\n')
        os.chown(temp,pwd.getpwnam('harmony-control').pw_uid,grp.getgrnam('harmony-control').gr_gid)
        temp.chmod(0o600); temp.replace(config)
    command = ['/usr/bin/sudo','-n',str(node),str(HELPER)]
    write_once(ETC/'control-executor.json',(json.dumps({'executorCommand':command},indent=2)+'\n').encode(),0o644)
    sandbox_helper = ROOT/'src/public/delivery/scripts/catalog-sandbox-helper.cjs'
    sandbox_command = ['/usr/bin/sudo','-n',str(node),str(sandbox_helper)]
    write_once(ETC/'sandbox-executor.json',(json.dumps({'executorCommand':sandbox_command},indent=2)+'\n').encode(),0o644)
    helper_config = build_helper_config(node,args)
    helper_file = ETC/'executor.json'
    if helper_file.exists():
        check_real(helper_file)
        st = helper_file.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_gid != 0 or st.st_mode & 0o777 != 0o600:
            fail('Existing executor configuration has unsafe ownership or mode')
        current = json.loads(helper_file.read_text())
        if any(current.get(key) != value for key,value in helper_config.items() if key != 'aiImage'):
            fail('Existing executor identity or paths differ; inspect before continuing')
    else:
        write_once(helper_file,(json.dumps(helper_config,indent=2)+'\n').encode())
    sudoers = (f'Defaults:harmony-control !setenv\nDefaults:harmony-foreman !setenv\n'
               f'harmony-control ALL=(root) NOPASSWD: {node} {HELPER}\n'
               f'harmony-foreman ALL=(root) NOPASSWD: {node} {HELPER}\n'
               f'harmony-foreman ALL=(root) NOPASSWD: {node} {sandbox_helper}\n')
    candidate = ETC/'sudoers.candidate'
    write_once(candidate,sudoers.encode(),0o440)
    run('visudo','-cf',str(candidate))
    write_once(Path('/etc/sudoers.d/harmony-node'),sudoers.encode(),0o440)
    control_service, foreman_service = service_units(node)
    write_once(Path('/etc/systemd/system/harmony-control.service'),control_service.encode(),0o644)
    write_once(Path('/etc/systemd/system/harmony-foreman.service'),foreman_service.encode(),0o644)
    env=foreman_environment(args,node)
    write_once(ETC/'foreman.env',env.encode(),0o640,'harmony-foreman')
    public_snippet, private_snippet = nginx_snippets(args.mobile_port)
    write_once(ETC/'nginx-console-public.snippet',public_snippet.encode(),0o644)
    write_once(ETC/'nginx-console-private.snippet',private_snippet.encode(),0o644)
    run('systemctl','daemon-reload')
    run('systemctl','enable','--now','harmony-control.service')
    print('Management service started on 127.0.0.1:8765. Owner credentials remain in the private state directory.')
    print(f'管理台：{args.browser_origin}/console/。全新工作室初始管理密码：666666，首次登录必须修改。')
    print('升级或已有工作室保留原凭据，不会重置为默认密码。')
    print('Foreman remains disabled; AI, SDK, signing, Relay and device readiness require separate checks.')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive',required=True)
    parser.add_argument('--sha256',required=True)
    parser.add_argument('--origin',required=True,help='HTTPS public origin, no path')
    parser.add_argument('--browser-origin',help='private HTTPS browser origin; defaults to the public host on port 9443')
    parser.add_argument('--mobile-port',type=int,default=8766,help='loopback mobile API port; distinct from 8765')
    parser.add_argument('--runtime-bin',required=True,help='absolute root-owned Node.js 24 directory containing node or bin/node')
    parser.add_argument('--sdk-home')
    parser.add_argument('--java-home')
    parser.add_argument('--install-dependencies',action='store_true',help='install locked Foreman Python dependencies from an offline wheelhouse')
    parser.add_argument('--wheelhouse',help='absolute local directory of target-platform Python wheels')
    parser.add_argument('--install-lab-signing-cli',action='store_true',help='optional old Lab DevEco CLI installation; not required for AGC new-application setup')
    parser.add_argument('--npm-cache',help='absolute harmony-tools-owned npm offline cache for --install-lab-signing-cli only')
    parser.add_argument('--execute',action='store_true')
    args=parser.parse_args()
    entries,manifest=validate_archive(args.archive,args.sha256)
    args.origin,args.browser_origin=normalize_origins(args.origin,args.browser_origin)
    if not 1 <= args.mobile_port <= 65535 or args.mobile_port == 8765:
        fail('--mobile-port must be 1..65535 and distinct from the browser port 8765')
    node,version=runtime_node(args.runtime_bin)
    sdk=sdk_check(args.sdk_home,args.java_home)
    dependencies=dependency_inputs(args,node)
    check_real(ROOT,allow_missing=True)
    print(json.dumps({'archiveSHA':args.sha256.lower(),'files':len(entries),'node':str(node),'nodeVersion':version,
                      'origin':args.origin,'browserOrigin':args.browser_origin,'mobilePort':args.mobile_port,'sdk':sdk,'target':str(ROOT),'execute':args.execute,
                      'pythonDependencies':'offline install requested' if dependencies['wheelhouse'] else 'not installed by bootstrap',
                      'labSigningCli':'offline install requested' if dependencies['labCache'] else 'not installed by bootstrap'},ensure_ascii=False))
    if args.execute: install(args,entries,node)
    else: print('Plan only; no system state changed. Add --execute as root after review.')


if __name__=='__main__':
    try: main()
    except (ValueError,OSError,subprocess.CalledProcessError,tarfile.TarError) as exc:
        print(f'bootstrap failed: {exc}',file=sys.stderr);sys.exit(1)
