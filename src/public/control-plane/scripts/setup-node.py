#!/usr/bin/env python3
"""Preflight and execute a bounded offline personal-node installation.

The operator must independently authenticate this script and the input manifest.
Only explicitly authorized and verified materials are downloaded; no AI or signing account is created.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import uuid
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request

HERE = Path(__file__).resolve().parent
RUNTIME_ROOT = Path('/opt/harmony-node/runtime')
CACHE = Path('/var/cache/harmony-node/materials')
STAGES = ('preflight', 'host', 'runtime', 'control', 'python', 'warmup', 'relay', 'foreman', 'publicHTTPS')
RELAY = Path('/opt/harmony-factory/relay')
INTENT = Path('/var/lib/harmony-node/setup-intent.json')
CODEARTS_OFFLINE_SHA256 = '3542be848b3ffe5cf8b02a71e6689d47689f7e2634edcc3d74caed9869bd6615'


def fail(code):
    raise ValueError(code)


def resource_checks():
    """Report observable limits; these are not a validated sizing recommendation."""
    cpus = len(os.sched_getaffinity(0)) if hasattr(os, 'sched_getaffinity') else (os.cpu_count() or 0)
    memory = None
    try:
        for line in Path('/proc/meminfo').read_text().splitlines():
            if line.startswith('MemTotal:'):
                memory = int(line.split()[1]) * 1024
                break
        for path in (Path('/sys/fs/cgroup/memory.max'), Path('/sys/fs/cgroup/memory/memory.limit_in_bytes')):
            try:
                limit = int(path.read_text().strip())
                if limit > 0 and (memory is None or limit < memory): memory = limit
            except (OSError, ValueError): pass
    except OSError: pass
    def available(path):
        while not path.exists() and path != path.parent: path = path.parent
        try: return round(shutil.disk_usage(path).free / 1024**3, 2)
        except OSError: return None
    return {'cpuCount':cpus, 'memoryMiB':memory // 1024**2 if memory is not None else None,
            'targetFreeGiB':available(RUNTIME_ROOT), 'cacheFreeGiB':available(CACHE)}


def require_disk_space(resources):
    # Guard only obvious disk exhaustion; unknown values are not represented as readiness.
    for key in ('targetFreeGiB','cacheFreeGiB'):
        value = resources.get(key)
        if value is not None and value < 1: fail('E_DISK_SPACE')


def host_checks():
    paths=('/usr/bin/python3','/usr/bin/systemctl','/usr/bin/sudo','/usr/sbin/useradd',
           '/usr/sbin/runuser','/usr/sbin/visudo')
    commands=all(Path(p).is_file() and os.access(p,os.X_OK) for p in paths)
    systemd=False;python_venv=False;python_version=False
    if Path('/usr/bin/python3').is_file():
        try:
            python_venv=subprocess.run(['/usr/bin/python3','-c','import venv,ensurepip'],
                stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=8).returncode==0
            python_version=subprocess.run(['/usr/bin/python3','-c','import sys; sys.exit(sys.version_info < (3,10))'],
                stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=8).returncode==0
        except (OSError,subprocess.SubprocessError):pass
    if sys.platform=='linux' and Path('/run/systemd/system').is_dir() and Path('/usr/bin/systemctl').is_file():
        try:
            systemd=subprocess.run(['/usr/bin/systemctl','show','--property=Version','--value'],
                stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=8).returncode==0
        except (OSError,subprocess.SubprocessError): pass
    return {'linux':sys.platform=='linux','systemd':systemd,'hostCommands':commands,'pythonVenv':python_venv,'python310':python_version,
            'podmanBinary':Path('/usr/bin/podman').is_file() and os.access('/usr/bin/podman',os.X_OK), 'resources':resource_checks()}


ADVICE={
    'E_DISK_SPACE':'目标或材料缓存所在磁盘剩余空间不足 1 GiB，请扩容或清理后重新预检；完整安装仍需要更多空间。',
    'E_HTTPS_PORT_CONFLICT':'80、443 或 9443 端口已被占用；请检查现有服务，保留其配置后重试。',
    'E_HTTPS_EXISTING':'检测到已有 HTTPS 配置或证书目录，未作覆盖；请检查现有工作室并使用独立主机。',
    'E_HTTPS_CONFIG_CONFLICT':'已有入口配置与本次安装不一致；请保留现场并检查，不自动覆盖。',
    'E_ACME_TERMS':'请在可信材料清单中明确同意 ACME 服务条款后重试。',
    'E_ACME_EMAIL':'请填写有效续期联系邮箱，或明确选择无邮箱注册；无邮箱时无法收到到期邮件提醒。',
    'E_HTTPS_ORIGIN':'证书标识必须与手机入口及 9443 管理入口的 HTTPS 地址一致。',
    'E_CERTBOT_VERSION':'请准备受信的 Certbot 5.4.0 或更新版本及完整离线依赖。',
    'E_CERTBOT_INSTALL':'请检查受信离线 Certbot 材料、平台兼容性和系统 Python venv 后重试。',
    'E_CERTBOT_DEPENDENCIES':'请补齐 Certbot 完整传递依赖并固定各文件摘要后重试。',
    'E_ACME_ISSUE':'证书签发失败；请检查公网 80 入站、地址归属、ACME 条款和服务可达性，再重试。',
    'E_ACME_RENEW':'证书续期失败，当前证书未被替换；请检查公网 80、ACME 服务和续期定时器。',
    'E_CERTIFICATE_KEY':'证书和私钥不匹配，未替换入口；请检查证书签发结果后重试。',
    'E_CERTIFICATE_EXPIRY':'签发证书有效期不足，未替换入口；请检查证书续期状态。',
    'E_HTTPS_IDENTIFIER':'请输入可公开验证的 IPv4 或域名，并确保与入口地址一致。',
    'E_NGINX_START':'独立 HTTPS 服务未启动；请检查端口冲突和 systemd 状态，保留已有站点。',
    'E_CERTIFICATE_VERIFY':'证书链或 IP/域名校验失败；请检查可信 CA 及签发目标，不要关闭校验。',
    'E_NGINX_TEST':'入口配置校验失败；保留现有配置并检查系统 Nginx。',
    'E_NGINX_RELOAD':'入口重载失败；已尝试恢复之前的配置，请检查服务状态。',
    'E_ACME_TIMER':'证书续期定时器未就绪；请检查 systemd 状态后重试。',
    'E_CODEARTS_HASH':'码道原生材料与固定官方摘要不一致，请从可信来源重新获取，保留已有材料。',
    'E_OFFLINE_MANIFEST':'离线 CLI 索引与材料不一致，请核对工具、平台和摘要后重试。',
    'E_OFFLINE_CONFLICT':'已有离线材料与本次不同或权限不安全；请保留现场并检查，不自动覆盖。',
    'E_SDK_WARMUP':'公开无签名模板构建失败，请核对可信 CLT/SDK 组件及离线依赖是否完整，查看工作室私有预热日志中的 SDK 错误码后重试。',
    'E_RELAY_TIMEOUT':'Relay 服务未在限定时间内开始接受连接，请检查服务状态后使用原清单重试。',
    'E_RELAY_TLS':'Relay 证书、主机名或指纹验证失败；请保留现有身份并检查信任材料。',
    'E_SYSTEMD_REQUIRED':'请使用支持 systemd 的 Linux 云主机，确认系统管理器和 D-Bus 可用后重试。',
    'E_HOST_DEPENDENCIES':'首次安装工作室时请补齐当前宿主机缺少的系统依赖。',
    'E_HOST_PYTHON_VERSION':'请安装发行版 Python 3.10 或更新版本及对应 venv 组件，再重新预检。',
    'E_HOST_PYTHON_VENV':'请从发行版可信签名的软件源安装与系统 Python 匹配的 python3-venv，再重新预检。',
    'E_WHEEL_COMPATIBILITY':'请为当前 Linux 架构和 Python 版本准备与锁文件版本一致的受信离线 wheel，再重试。',
    'E_INPUT_MISSING':'请提供缺失的可信材料；执行阶段只下载清单明确授权的 HTTPS 文件。',
}
DEFAULT_ADVICE='请检查当前阶段错误代码和可信材料，保留已有配对及签名后重试。'
REMAINING=[
    {'code':'E_PODMAN_IMAGE_REQUIRED','next':'请从可信来源准备并验证 AI 隔离镜像；本工具目前不自动导入镜像。'},
    {'code':'E_AI_AUTH_REQUIRED','next':'请在管理台选择并授权 AI 工具，再执行真实调用验证。'},
    {'code':'E_AGC_SIGNING_REQUIRED','next':'请由拥有者配置并验证 AGC 签名材料；系统不会自动创建账号或项目。'},
    {'code':'E_DEVICE_VERIFICATION_REQUIRED','next':'请完成手机首次安装、配对和系统调试授权，再核验实际安装结果。'}]


def host_issues(host):
    return [{'code':code,'next':ADVICE[code]} for key,code in
        (('systemd','E_SYSTEMD_REQUIRED'),('hostCommands','E_HOST_DEPENDENCIES'),
         ('python310','E_HOST_PYTHON_VERSION'),('pythonVenv','E_HOST_PYTHON_VENV')) if not host[key]]


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''): h.update(block)
    return h.hexdigest()


def input_path(value, execute=False, directory=False):
    if not isinstance(value, str): fail('E_INPUT_PATH')
    path = Path(value)
    if not path.is_absolute() or '..' in path.parts: fail('E_INPUT_PATH')
    current = Path('/')
    for part in path.parts[1:]:
        current /= part
        try: st = current.lstat()
        except FileNotFoundError: fail('E_INPUT_MISSING')
        if stat.S_ISLNK(st.st_mode): fail('E_INPUT_LINK')
        if execute and (st.st_uid != 0 or st.st_mode & 0o022): fail('E_INPUT_OWNER')
    st = path.lstat()
    if directory and not stat.S_ISDIR(st.st_mode): fail('E_INPUT_PATH')
    if not directory and (not stat.S_ISREG(st.st_mode) or st.st_nlink != 1): fail('E_INPUT_PATH')
    return path


def load_module(name):
    spec = importlib.util.spec_from_file_location('setup_' + name.replace('-', '_'), HERE / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    spec.loader.exec_module(module)
    return module


def checked_file(value, execute):
    if not isinstance(value, dict) or set(value) != {'path', 'sha256'} or not re.fullmatch(r'[a-f0-9]{64}', str(value.get('sha256', ''))): fail('E_INPUT_SCHEMA')
    path = input_path(value['path'], execute)
    if digest(path) != value['sha256']: fail('E_INPUT_HASH')
    return path


def verify_wheels(wheelhouse, records, requirements, execute):
    if not isinstance(records, list) or not records: fail('E_WHEEL_SCHEMA')
    expected = {}
    for item in records:
        if not isinstance(item, dict) or set(item) != {'name', 'sha256'}: fail('E_WHEEL_SCHEMA')
        name, sha = item['name'], item['sha256']
        if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_.+-]+\.whl', name) or name in expected or not isinstance(sha, str) or not re.fullmatch(r'[a-f0-9]{64}', sha): fail('E_WHEEL_SCHEMA')
        expected[name] = sha
    actual = {p.name for p in wheelhouse.iterdir()}
    if actual != set(expected): fail('E_WHEEL_SET')
    packages = set()
    for name, sha in expected.items():
        path = input_path(str(wheelhouse/name), execute)
        if digest(path) != sha: fail('E_WHEEL_HASH')
        parts = name[:-4].split('-')
        if len(parts) < 5: fail('E_WHEEL_SCHEMA')
        packages.add((re.sub(r'[-_.]+', '-', parts[0]).lower(), parts[1]))
    for line in requirements.decode('utf8').splitlines():
        line = line.strip()
        if not line or line.startswith('#'): continue
        m = re.fullmatch(r'([A-Za-z0-9_.-]+)==([A-Za-z0-9_.+-]+)', line)
        if not m or (re.sub(r'[-_.]+', '-', m.group(1)).lower(), m.group(2)) not in packages: fail('E_WHEEL_MISSING')


def preflight(config_path, execute=False, origin_override=None):
    bootstrap = load_module('bootstrap-node')
    warmup = load_module('hvigor-warmup')
    config_path = input_path(str(config_path), execute)
    config = json.loads(config_path.read_text(encoding='utf8'))
    keys = {'version', 'package', 'runtimeManifest', 'wheelhouse', 'wheels', 'pnpmDirectory', 'origin', 'browserOrigin', 'mobilePort'}
    if not isinstance(config, dict) or not keys.issubset(config) or set(config)-keys-{'downloads','aiRuntime','publicHttps','offlineCli','codeartsCli'} or config['version'] != 1: fail('E_CONFIG_SCHEMA')
    validate_downloads(config.get('downloads', []))
    package = checked_file(config['package'], execute)
    try: entries, manifest = bootstrap.validate_archive(package, config['package']['sha256'])
    except (ValueError, OSError): fail('E_RELEASE_INVALID')
    required=('src/public/relay/scripts/pairing.py','src/public/relay/scripts/registry_mutate.py',
              'src/public/control-plane/scripts/relay-enrollment.cjs','src/public/control-plane/src/onboarding.cjs')
    if any('harmony-node/'+name not in entries for name in required):fail('E_RELEASE_MISSING')
    # Never orchestrate tools different from the authenticated release being installed.
    for name in ('setup-node.py', 'bootstrap-node.py', 'install-runtime.py', 'hvigor-warmup.py', 'fresh-relay.py', 'host-prerequisites.py', 'ai-runtime.py', 'public-https.py'):
        key = 'harmony-node/src/public/control-plane/scripts/' + name
        if key not in entries or entries[key] != (HERE/name).read_bytes(): fail('E_SCRIPT_MISMATCH')
    if 'codeartsCli' in config:
        if any('harmony-node/'+name not in entries for name in ('src/public/control-plane/scripts/codearts-native.cjs','src/public/control-plane/scripts/codearts-native-extract.py')): fail('E_RELEASE_MISSING')
        if not isinstance(config['codeartsCli'],dict) or config['codeartsCli'].get('sha256')!=CODEARTS_OFFLINE_SHA256: fail('E_CODEARTS_HASH')
        checked_file(config['codeartsCli'],execute)
    if 'offlineCli' in config:
        if any('harmony-node/'+name not in entries for name in ('src/public/control-plane/scripts/offline-cli.cjs','src/public/control-plane/scripts/offline-cli-extract.py','src/public/control-plane/src/tools/index.cjs')): fail('E_RELEASE_MISSING')
        validate_offline_cli(config['offlineCli'],execute)
    if 'aiRuntime' in config:
        ai=config['aiRuntime']
        if not isinstance(ai,dict) or set(ai)!={'manifest','archive'}: fail('E_AI_RUNTIME_SCHEMA')
        ai_manifest=checked_file(ai['manifest'],execute); ai_archive=checked_file(ai['archive'],execute)
        if json.loads(ai_manifest.read_text(encoding='utf8')).get('sha256') != ai['archive']['sha256']: fail('E_AI_RUNTIME_HASH')
        invoke([sys.executable,str(HERE/'ai-runtime.py'),'--manifest',str(ai_manifest),'--archive',str(ai_archive)])
    runtime_manifest = checked_file(config['runtimeManifest'], execute)
    runtime = json.loads(runtime_manifest.read_text(encoding='utf8'))
    if not isinstance(runtime, dict) or set(runtime) != {'version', 'artifacts'} or runtime['version'] != 1 or not isinstance(runtime['artifacts'], list): fail('E_RUNTIME_MANIFEST')
    kinds = set()
    for item in runtime['artifacts']:
        if not isinstance(item, dict) or set(item) != {'kind', 'path', 'sha256', 'archiveRoot'}: fail('E_RUNTIME_MANIFEST')
        kind = item['kind']
        if kind not in ('node', 'jdk', 'harmony-clt') or kind in kinds or not isinstance(item['archiveRoot'], str) or not re.fullmatch(r'[A-Za-z0-9_.+-]+', item['archiveRoot']) or item['archiveRoot'] in ('.', '..'): fail('E_RUNTIME_MANIFEST')
        checked_file({'path': item['path'], 'sha256': item['sha256']}, execute); kinds.add(kind)
    if kinds != {'node', 'jdk', 'harmony-clt'}: fail('E_RUNTIME_MISSING')
    wheels = input_path(config['wheelhouse'], execute, directory=True)
    verify_wheels(wheels, config['wheels'], entries['harmony-node/src/public/control-plane/scripts/requirements-linux.lock'], execute)
    pnpm = input_path(config['pnpmDirectory'], execute, directory=True)
    for name in ('pnpm-10.28.2.tgz', 'pnpm-10.28.2.lock.json'): input_path(str(pnpm/name), execute)
    warmup.public_input(pnpm)
    try: origin, browser = bootstrap.normalize_origins(origin_override or config['origin'], config['browserOrigin'] or None)
    except (ValueError, TypeError): fail('E_ORIGIN_INVALID')
    if 'publicHttps' in config:
        https=config['publicHttps']
        if not isinstance(https,dict) or not {'identifier','agreeTerms','wheelhouse','wheels'}.issubset(https) or set(https)-{'identifier','email','registerWithoutEmail','agreeTerms','wheelhouse','wheels'}: fail('E_HTTPS_CONFIG')
        load_module('public-https').validate_config({k:https[k] for k in ('identifier','email','registerWithoutEmail','agreeTerms') if k in https},origin,browser)
        cert_wheels=input_path(https['wheelhouse'],execute,directory=True)
        verify_wheels(cert_wheels,https['wheels'],b'',execute)
        versions=[]
        for item in https['wheels']:
            match=re.fullmatch(r'certbot-(\d+)\.(\d+)\.(\d+)-[^/]+\.whl',item['name'])
            if match: versions.append(tuple(map(int,match.groups())))
        if len(versions)!=1 or versions[0]<(5,4,0): fail('E_CERTBOT_VERSION')
    port = config['mobilePort']
    if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535 or port == 8765: fail('E_MOBILE_PORT')
    return config, package, runtime_manifest, wheels, pnpm, origin, browser, manifest


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def validate_downloads(records, allow_fixture_http=False):
    if not isinstance(records,list) or len(records)>256: fail('E_DOWNLOAD_SCHEMA')
    seen=set()
    for item in records:
        if not isinstance(item,dict) or set(item)!={'name','url','sha256','licenseAccepted'}: fail('E_DOWNLOAD_SCHEMA')
        name,url,sha,license_accepted=item['name'],item['url'],item['sha256'],item['licenseAccepted']
        if (not isinstance(name,str) or not re.fullmatch(r'[A-Za-z0-9._+/-]{1,240}',name) or
            any(p in ('','.','..') for p in name.split('/')) or name in seen or
            not isinstance(url,str) or not isinstance(sha,str) or not re.fullmatch(r'[a-f0-9]{64}',sha) or license_accepted is not True): fail('E_DOWNLOAD_SCHEMA')
        parsed=urlsplit(url)
        if (parsed.scheme!='https' and not (allow_fixture_http and parsed.scheme=='http' and parsed.hostname=='127.0.0.1')) or not parsed.hostname or parsed.username or parsed.password or parsed.fragment: fail('E_DOWNLOAD_URL')
        seen.add(name)


def fetch_downloads(records, cache=CACHE, opener=None, allow_fixture_http=False,
                    progress=None, clock=time.monotonic, deadline_seconds=12*60*60):
    """Only trusted manifest entries may be fetched; fixture HTTP is injectable, never a CLI option."""
    validate_downloads(records,allow_fixture_http)
    client=opener or build_opener(NoRedirect())
    for index,item in enumerate(records):
        def report(status, count):
            if progress: progress({'id':'materials','status':status,'index':index+1,'count':len(records),'bytes':count})
        report('starting',0)
        path=cache.joinpath(*item['name'].split('/'));parent=path.parent
        p=Path('/')
        for part in parent.parts[1:]:
            p=p/part
            try:st=p.lstat()
            except FileNotFoundError:
                p.mkdir(mode=0o755);st=p.lstat()
            if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):fail('E_DOWNLOAD_PATH')
            if not allow_fixture_http and (st.st_uid!=0 or st.st_mode & 0o022):fail('E_DOWNLOAD_PATH')
        if path.exists() or path.is_symlink():
            st=path.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or digest(path)!=item['sha256']: fail('E_DOWNLOAD_CONFLICT')
            report('cached',path.stat().st_size);continue
        fd,tmp=tempfile.mkstemp(prefix='.download-',dir=parent)
        try:
            h=hashlib.sha256();total=0;started=clock();last_time=started;last_bytes=0
            with os.fdopen(fd,'wb') as out, client.open(Request(item['url'],headers={'User-Agent':'harmony-node-setup/1'}),timeout=45) as source:
                while True:
                    chunk=source.read(1024*1024)
                    now=clock()
                    if now-started>deadline_seconds:fail('E_DOWNLOAD_TIMEOUT')
                    if not chunk:break
                    total+=len(chunk)
                    if total>12*1024**3:fail('E_DOWNLOAD_LIMIT')
                    h.update(chunk);out.write(chunk)
                    if total-last_bytes>=8*1024**2 or now-last_time>=5:
                        report('downloading',total);last_time=now;last_bytes=total
                out.flush();os.fsync(out.fileno())
            if h.hexdigest()!=item['sha256']:fail('E_DOWNLOAD_HASH')
            os.chmod(tmp,0o644)
            try:os.link(tmp,path,follow_symlinks=False)
            except FileExistsError:
                if path.is_symlink() or not path.is_file() or digest(path)!=item['sha256']:fail('E_DOWNLOAD_CONFLICT')
            report('complete',total)
        finally:
            if os.path.exists(tmp):os.unlink(tmp)


def emit(stages, phase, status, code, next_step):
    value = {'id': phase, 'status': status, 'code': code, 'next': next_step}
    stages[:] = [item for item in stages if item['id'] != phase]
    stages.append(value)
    print(json.dumps({'version': 1, 'stage': value}, ensure_ascii=True), flush=True)


def progress(value):
    print(json.dumps({'version':1,'progress':value},ensure_ascii=True),flush=True)


def prepare_host(module, *, execute=False, progress_callback=None, with_https=False):
    options={'with_containers':True}
    if with_https: options['with_https']=True
    state=module.prepare(**options)
    if state.get('ok') is True: return state
    if not execute: return state
    if state.get('code')!='E_HOST_DEPENDENCIES': raise StageFailure(state.get('code','E_HOST_DEPENDENCIES'),'host',
        (state.get('next') or '') + ' ' + ', '.join(state.get('missing', [])))
    if progress_callback:progress_callback({'id':'host','status':'installing'})
    state=module.prepare(execute=True,fresh=True,**options)
    if state.get('ok') is not True:raise StageFailure(state.get('code','E_HOST_DEPENDENCIES'),'host',state.get('next'))
    return state


class StageFailure(ValueError):
    def __init__(self,code,phase=None,next_step=None):
        super().__init__(code); self.phase=phase; self.next_step=next_step


def invoke(args):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=1200,
                            env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin', 'LANG':'C.UTF-8', 'HOME':'/nonexistent', 'PYTHONNOUSERSITE':'1'})
    if result.returncode:
        code = 'E_STAGE_FAILED'
        for line in reversed(((result.stdout or '')+'\n'+(result.stderr or '')).splitlines()):
            try:
                value = json.loads(line)
                if isinstance(value, dict):
                    candidate=value.get('error') or (value.get('code') if value.get('ok') is False else None)
                    if re.fullmatch(r'E_[A-Z0-9_]+',str(candidate or '')):
                        code=candidate;break
            except ValueError: pass
        hint = 'python' if 'SETUP_PHASE:python' in result.stdout and 'SETUP_PHASE:control' not in result.stdout else None
        raise StageFailure(code if code!='E_STAGE_FAILED' else ('E_PYTHON_FAILED' if hint else code),hint)
    return result.stdout


def validate_python_wheels(wheels):
    """Resolve exact local wheels before creating users or the installed venv."""
    env={'PATH':'/usr/bin:/bin','LANG':'C.UTF-8','HOME':'/nonexistent',
         'PIP_CONFIG_FILE':'/dev/null','PIP_NO_CACHE_DIR':'1','PIP_DISABLE_PIP_VERSION_CHECK':'1',
         'PYTHONNOUSERSITE':'1'}
    with tempfile.TemporaryDirectory(prefix='harmony-wheel-probe-') as tmp:
        python=Path(tmp)/'venv/bin/python3'
        for command in (['/usr/bin/python3','-m','venv',str(Path(tmp)/'venv')],
            [str(python),'-m','pip','install','--dry-run','--no-index','--no-deps','--only-binary=:all:',
             '--find-links='+str(wheels),'-r',str(HERE/'requirements-linux.lock')]):
            result=subprocess.run(command,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=180)
            if result.returncode:fail('E_WHEEL_COMPATIBILITY')


def stage_pnpm(bootstrap, warmup, source):
    parent = warmup.OFFLINE.parent
    bootstrap.check_real(parent, allow_missing=True)
    parent.mkdir(parents=True, mode=0o755, exist_ok=True)
    bootstrap.check_root_controlled_parents(parent)
    dest = warmup.OFFLINE
    if dest.exists() or dest.is_symlink():
        input_path(str(dest),True,directory=True)
        for name in ('pnpm-10.28.2.tgz', 'pnpm-10.28.2.lock.json'): input_path(str(dest/name),True)
        if warmup.public_input(dest) != warmup.public_input(source): fail('E_PNPM_CONFLICT')
        return
    with tempfile.TemporaryDirectory(prefix='.hvigor-stage-', dir=parent) as tmp:
        stage = Path(tmp)/'hvigor'; stage.mkdir(mode=0o755)
        for name in ('pnpm-10.28.2.tgz', 'pnpm-10.28.2.lock.json'):
            shutil.copyfile(source/name, stage/name); (stage/name).chmod(0o644)
        warmup.public_input(stage)
        stage.rename(dest)


def stage_wheels(bootstrap, source, records):
    parent=Path('/var/lib/harmony-node/offline')
    bootstrap.check_real(parent,allow_missing=True)
    if not parent.exists(): parent.mkdir(mode=0o755,parents=True)
    bootstrap.check_root_controlled_parents(parent)
    dest=parent/'python-wheels'
    def verify_existing():
        bootstrap.check_real(dest)
        st=dest.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=0 or st.st_mode & 0o022: fail('E_WHEEL_CONFLICT')
        if {p.name for p in dest.iterdir()} != {x['name'] for x in records}: fail('E_WHEEL_CONFLICT')
        for item in records:
            p=dest/item['name'];bootstrap.check_real(p);st=p.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_nlink!=1 or st.st_mode & 0o022 or not st.st_mode & 0o004 or digest(p)!=item['sha256']: fail('E_WHEEL_CONFLICT')
    if dest.exists() or dest.is_symlink(): verify_existing(); return dest
    with tempfile.TemporaryDirectory(prefix='.wheels-stage-',dir=parent) as tmp:
        stage=Path(tmp)/'python-wheels';stage.mkdir(mode=0o755)
        for item in records:
            p=stage/item['name'];shutil.copyfile(source/item['name'],p);p.chmod(0o644)
            if digest(p)!=item['sha256']:fail('E_WHEEL_HASH')
        stage.rename(dest)
    verify_existing();return dest



def validate_offline_cli(value, execute=False):
    if not isinstance(value,dict) or set(value)!={'manifest','bundles'} or not isinstance(value['bundles'],list) or not value['bundles'] or len(value['bundles'])>6: fail('E_OFFLINE_MANIFEST')
    manifest=checked_file(value['manifest'],execute)
    if manifest.stat().st_size>16384: fail('E_OFFLINE_MANIFEST')
    try: contents=json.loads(manifest.read_text(encoding='utf8'))
    except (ValueError,UnicodeError): fail('E_OFFLINE_MANIFEST')
    if not isinstance(contents,dict) or contents.get('version')!=1 or not isinstance(contents.get('bundles'),list) or len(contents['bundles'])!=len(value['bundles']): fail('E_OFFLINE_MANIFEST')
    paths={}
    for record in value['bundles']:
        path=checked_file(record,execute)
        if path.name in paths or path.stat().st_size>1024**3: fail('E_OFFLINE_MANIFEST')
        paths[path.name]=(path,record['sha256'])
    seen=set()
    for item in contents['bundles']:
        if not isinstance(item,dict): fail('E_OFFLINE_MANIFEST')
        tool=item.get('tool');name=item.get('file');version=item.get('version');sha=item.get('sha256')
        if (tool not in ('codex','claude','gemini','qwen','codebuddy','deepseek_harness') or tool in seen or
            name!=tool+'-linux-x64-npm-cache.tar' or item.get('platform')!='linux-x64-glibc' or
            not isinstance(version,str) or not re.fullmatch(r'\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?',version) or
            name not in paths or not isinstance(sha,str) or paths[name][1]!=sha): fail('E_OFFLINE_MANIFEST')
        if 'bytes' in item and (isinstance(item['bytes'],bool) or not isinstance(item['bytes'],int) or item['bytes']!=paths[name][0].stat().st_size): fail('E_OFFLINE_MANIFEST')
        seen.add(tool)
    return manifest,[paths[name][0] for name in sorted(paths)]


def stage_offline_cli(bootstrap, manifest, bundles, expected_sha, records, *, dest=Path('/var/lib/harmony-node/offline-cli'), owner_uid=0):
    parent=dest.parent
    bootstrap.check_real(parent,allow_missing=True)
    if not parent.exists(): parent.mkdir(mode=0o755,parents=True)
    bootstrap.check_root_controlled_parents(parent)
    files={'manifest.json':(manifest,expected_sha)}
    expected={Path(record['path']).name:record['sha256'] for record in records}
    for source in bundles:files[source.name]=(source,expected[source.name])
    def verify():
        st=dest.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=owner_uid or stat.S_IMODE(st.st_mode)!=0o700: fail('E_OFFLINE_CONFLICT')
        if {p.name for p in dest.iterdir()}!=set(files): fail('E_OFFLINE_CONFLICT')
        for name,(_,sha) in files.items():
            path=dest/name;st=path.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_uid!=owner_uid or st.st_nlink!=1 or stat.S_IMODE(st.st_mode)!=0o600 or digest(path)!=sha: fail('E_OFFLINE_CONFLICT')
    if dest.exists() or dest.is_symlink():
        st=dest.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=owner_uid or stat.S_IMODE(st.st_mode)!=0o700: fail('E_OFFLINE_CONFLICT')
        if {p.name for p in dest.iterdir()}==set(files):
            verify();return
    # Publish only individual hard links into an exclusively created directory.
    # A matching manifest is the receipt that makes an interrupted copy resumable.
    with tempfile.TemporaryDirectory(prefix='.offline-cli-stage-',dir=parent) as temporary:
        stage=Path(temporary)/'offline-cli';stage.mkdir(mode=0o700)
        for name,(source,sha) in files.items():
            target=stage/name;shutil.copyfile(source,target);target.chmod(0o600)
            if digest(target)!=sha:fail('E_OFFLINE_HASH')
        try:
            dest.mkdir(mode=0o700)
            created=True
        except FileExistsError:
            created=False
        st=dest.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=owner_uid or stat.S_IMODE(st.st_mode)!=0o700: fail('E_OFFLINE_CONFLICT')
        if not created:
            receipt=dest/'manifest.json'
            try: receipt_stat=receipt.lstat()
            except FileNotFoundError: fail('E_OFFLINE_CONFLICT')
            if not stat.S_ISREG(receipt_stat.st_mode) or receipt_stat.st_uid!=owner_uid or receipt_stat.st_nlink!=1 or stat.S_IMODE(receipt_stat.st_mode)!=0o600 or digest(receipt)!=expected_sha: fail('E_OFFLINE_CONFLICT')
        if not {p.name for p in dest.iterdir()}.issubset(files): fail('E_OFFLINE_CONFLICT')
        for name in ('manifest.json',*[x for x in sorted(files) if x!='manifest.json']):
            target=dest/name;source=stage/name;sha=files[name][1]
            try:
                os.link(source,target,follow_symlinks=False)
                source.unlink()
            except FileExistsError:
                existing=target.lstat()
                if not stat.S_ISREG(existing.st_mode) or existing.st_uid!=owner_uid or existing.st_nlink!=1 or stat.S_IMODE(existing.st_mode)!=0o600 or digest(target)!=sha: fail('E_OFFLINE_CONFLICT')
    verify()

def stage_codearts_cli(bootstrap,source,sha,*,dest=Path('/var/lib/harmony-node/offline-native-cli'),owner_uid=0):
    parent=dest.parent;bootstrap.check_real(parent,allow_missing=True)
    if not parent.exists():parent.mkdir(mode=0o755,parents=True)
    bootstrap.check_root_controlled_parents(parent)
    name='codearts-cn-linux-x64-native.tar.gz'
    def verify():
        st=dest.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=owner_uid or stat.S_IMODE(st.st_mode)!=0o700:fail('E_OFFLINE_CONFLICT')
        if {x.name for x in dest.iterdir()}!={name}:fail('E_OFFLINE_CONFLICT')
        p=dest/name;st=p.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=owner_uid or st.st_nlink!=1 or stat.S_IMODE(st.st_mode)!=0o600 or digest(p)!=sha:fail('E_OFFLINE_CONFLICT')
    if dest.exists() or dest.is_symlink():verify();return
    with tempfile.TemporaryDirectory(prefix='.offline-native-stage-',dir=parent) as tmp:
        staged=Path(tmp)/name;shutil.copyfile(source,staged);staged.chmod(0o600)
        if digest(staged)!=sha:fail('E_CODEARTS_HASH')
        try:dest.mkdir(mode=0o700)
        except FileExistsError:verify();return
        os.link(staged,dest/name,follow_symlinks=False);staged.unlink()
    verify()


def sdk_canary(bootstrap, warmup, source):
    import pwd
    user = pwd.getpwnam('harmony-foreman')
    parent = warmup.WORKSPACES
    bootstrap.check_real(parent, allow_missing=True)
    if not parent.exists():
        parent.mkdir(mode=0o700); os.chown(parent, user.pw_uid, user.pw_gid)
    st = parent.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != user.pw_uid or st.st_gid != user.pw_gid or st.st_mode & 0o077: fail('E_WORKSPACE_UNSAFE')
    ident = uuid.uuid4().hex[:16]
    workspace = parent/('sdk-warmup-'+ident); workspace.mkdir(mode=0o700); os.chown(workspace,user.pw_uid,user.pw_gid)
    offline = workspace/'offline'; offline.mkdir(mode=0o755); os.chown(offline,user.pw_uid,user.pw_gid)
    for name in ('pnpm-10.28.2.tgz','pnpm-10.28.2.lock.json'):
        shutil.copyfile(source/name,offline/name); (offline/name).chmod(0o644)
    output = invoke([sys.executable, str(HERE/'hvigor-warmup.py'), '--canary-id', ident])
    try: result = json.loads(output.strip().splitlines()[-1])
    except (ValueError, IndexError): fail('E_WARMUP_OUTPUT')
    if result.get('sdkReady') is not True or result.get('unsignedHapExists') is not True: fail('E_SDK_WARMUP')


def fresh_intent(bootstrap, config_path, package_sha, origin, browser, *, intent=INTENT, relay=RELAY, owner_uid=0, units=None):
    expected = {'version':1,'configSHA256':digest(Path(config_path)),'packageSHA256':package_sha,'origin':origin,'browserOrigin':browser}
    bootstrap.check_real(intent, allow_missing=True)
    if intent.exists():
        st = intent.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid != owner_uid or st.st_nlink != 1 or st.st_mode & 0o077: fail('E_SETUP_INTENT')
        if json.loads(intent.read_text()) != expected: fail('E_SETUP_CONFLICT')
        return
    if units is None: units=(Path('/etc/systemd/system/hm-tunnel.service'),
                             Path('/usr/lib/systemd/system/hm-tunnel.service'),Path('/lib/systemd/system/hm-tunnel.service'))
    if (bootstrap.CONTROL.exists() or bootstrap.ROOT.exists() or relay.exists() or relay.is_symlink() or
        any(p.exists() or p.is_symlink() for p in units)):
        fail('E_EXISTING_NODE')
    parent = intent.parent
    bootstrap.check_real(parent,allow_missing=True)
    if parent.exists(): bootstrap.check_root_controlled_parents(parent)
    else: parent.mkdir(mode=0o755,parents=True)
    bootstrap.check_root_controlled_parents(parent)
    fd, tmp = tempfile.mkstemp(prefix='.setup-intent-',dir=parent)
    try:
        with os.fdopen(fd,'w') as stream:
            json.dump(expected,stream,sort_keys=True);stream.write('\n');stream.flush();os.fsync(stream.fileno())
        os.chmod(tmp,0o600)
        try: os.link(tmp,intent,follow_symlinks=False)
        except FileExistsError:
            st=intent.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_uid!=owner_uid or st.st_mode & 0o077 or json.loads(intent.read_text())!=expected: fail('E_SETUP_CONFLICT')
    finally:
        if os.path.exists(tmp):os.unlink(tmp)


def replace_json(path, expected_uid, mode, change):
    st = path.lstat()
    if (not stat.S_ISREG(st.st_mode) or stat.S_ISLNK(st.st_mode) or st.st_uid != expected_uid or
        st.st_nlink != 1 or stat.S_IMODE(st.st_mode) != mode): fail('E_CONFIG_UNSAFE')
    value=json.loads(path.read_text());updated=change(value)
    if updated == value: return False
    fd, name = tempfile.mkstemp(prefix='.setup-config-',dir=path.parent)
    try:
        with os.fdopen(fd,'w') as output:
            json.dump(updated,output,indent=2);output.write('\n');output.flush();os.fsync(output.fileno())
        os.chown(name,st.st_uid,st.st_gid);os.chmod(name,mode);os.replace(name,path)
    finally:
        if os.path.exists(name): os.unlink(name)
    return True


def ensure_private_file(path, data, uid, gid):
    if path.exists() or path.is_symlink():
        st=path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=uid or st.st_gid!=gid or st.st_nlink!=1 or stat.S_IMODE(st.st_mode)!=0o600 or path.read_bytes()!=data: fail('E_IDENTITY_CONFLICT')
        return
    fd,tmp=tempfile.mkstemp(prefix='.setup-private-',dir=INTENT.parent)
    try:
        with os.fdopen(fd,'wb') as stream:
            stream.write(data);stream.flush();os.fsync(stream.fileno());os.fchown(stream.fileno(),uid,gid)
        try:os.link(tmp,path,follow_symlinks=False)
        except FileExistsError:fail('E_IDENTITY_CONFLICT')
    finally:
        if os.path.exists(tmp):os.unlink(tmp)


def relay_unit(node):
    return (f'''[Unit]
Description=Harmony personal Relay
After=network.target
[Service]
User=harmony-relay
Group=harmony-relay
WorkingDirectory=/opt/harmony-factory/node
Environment=TLS_CERT_FILE={RELAY}/private/server-cert.pem
Environment=TLS_KEY_FILE={RELAY}/private/server-key.pem
Environment=RELAY_STATE_FILE={RELAY}/private/relay-state.json
Environment=REG_PORT=9100
Environment=PROXY_PORT=7101
Environment=REG_HOST=0.0.0.0
ExecStart={node} /opt/harmony-factory/node/src/public/relay/src/server.js
Restart=on-failure
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths={RELAY}/private
InaccessiblePaths=-/opt/harmony-center -/etc/harmony-center -/var/lib/harmony-center -/var/lib/harmony-center-acme
MemoryHigh=192M
MemoryMax=256M
TasksMax=64
[Install]
WantedBy=multi-user.target
''').encode()



def wait_relay_tls(trust, *, timeout=12.0, interval=0.25, connector=None,
                   clock=time.monotonic, sleep=time.sleep, context=None):
    """Wait for startup only; authentication and pin failures are never retried."""
    import socket
    import ssl
    connector=connector or socket.create_connection
    try: context=context or ssl.create_default_context(cadata=trust['ca'])
    except ssl.SSLError: fail('E_RELAY_TLS')
    deadline=clock()+timeout
    while True:
        remaining=deadline-clock()
        if remaining<=0: fail('E_RELAY_TIMEOUT')
        try:
            with connector(('127.0.0.1',9100),timeout=min(remaining,2.0)) as raw:
                with context.wrap_socket(raw,server_hostname=trust['serverName']) as tls:
                    if hashlib.sha256(tls.getpeercert(binary_form=True)).hexdigest()!=trust['serverCertSha256']:
                        fail('E_RELAY_TLS')
                    return
        except ssl.SSLError:
            fail('E_RELAY_TLS')
        except (ConnectionRefusedError,TimeoutError):
            remaining=deadline-clock()
            if remaining<=0:fail('E_RELAY_TIMEOUT')
            sleep(min(interval,remaining))

def setup_relay(bootstrap, origin):
    import grp
    import pwd
    host=urlsplit(origin).hostname
    if not host or host.endswith('.') or not re.fullmatch(r'[A-Za-z0-9.:-]+',host): fail('E_RELAY_HOST')
    user=bootstrap.account('harmony-relay',Path('/nonexistent'))
    group=grp.getgrnam('harmony-relay')
    if group.gr_mem or set(os.getgrouplist('harmony-relay',user.pw_gid)) != {user.pw_gid}: fail('E_RELAY_ACCOUNT')
    bootstrap.check_real(RELAY,allow_missing=True)
    if not RELAY.exists(): RELAY.mkdir(mode=0o755,parents=True)
    bootstrap.check_root_controlled_parents(RELAY)
    private=RELAY/'private'; fresh=load_module('fresh-relay')
    if not private.exists() and not private.is_symlink():
        with tempfile.TemporaryDirectory(prefix='.relay-stage-',dir=RELAY) as tmp:
            stage=Path(tmp)/'private'
            fresh.generate(stage,host,9100,bootstrap.ROOT/'local/venv/bin/python3',bootstrap.ROOT/'src/public/relay/scripts/pairing.py')
            os.chown(stage,0,group.gr_gid);os.chmod(stage,0o1770)
            os.chown(stage/'relay-state.json',user.pw_uid,user.pw_gid);os.chmod(stage/'relay-state.json',0o600)
            for name in ('server-key.pem','server-cert.pem'):
                os.chown(stage/name,0,group.gr_gid);os.chmod(stage/name,0o640)
            for name in ('ca-key.pem','ca.pem','trust.json','foreman-pairing.json','pairing-code.txt'):
                os.chown(stage/name,0,0);os.chmod(stage/name,0o600)
            stage.rename(private)
    bootstrap.check_real(private)
    st=private.lstat()
    if st.st_uid!=0 or st.st_gid!=group.gr_gid or stat.S_IMODE(st.st_mode)!=0o1770: fail('E_RELAY_CONFLICT')
    trust, proxy, profile=fresh.validate(private,host,9100)
    for name,uid,gid,mode in [('relay-state.json',user.pw_uid,user.pw_gid,0o600),
        ('server-key.pem',0,group.gr_gid,0o640),('server-cert.pem',0,group.gr_gid,0o640),
        ('ca-key.pem',0,0,0o600),('foreman-pairing.json',0,0,0o600)]:
        st=(private/name).lstat()
        if st.st_uid!=uid or st.st_gid!=gid or stat.S_IMODE(st.st_mode)!=mode: fail('E_RELAY_CONFLICT')
    foreman=pwd.getpwnam('harmony-foreman')
    local_profile=dict(profile);local_profile['host']='127.0.0.1'
    ensure_private_file(bootstrap.FOREMAN_HOME/'relay-pairing.json',(json.dumps(local_profile,indent=2)+'\n').encode(),foreman.pw_uid,foreman.pw_gid)
    config_dir=bootstrap.ROOT/'local/config'
    if not config_dir.exists(): config_dir.mkdir(mode=0o700);os.chown(config_dir,foreman.pw_uid,foreman.pw_gid)
    st=config_dir.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid!=foreman.pw_uid or st.st_gid!=foreman.pw_gid or st.st_mode & 0o077: fail('E_FOREMAN_CONFIG')
    pipeline={'version':1,'workspaceRoot':str(bootstrap.ROOT/'local/workspaces/tasks'),
        'versionLedger':str(bootstrap.ROOT/'local/state/pipeline-versions.json'),'defaultAppId':'',
        'devEcoHome':str(RUNTIME_ROOT/'harmony-clt'),'pythonExecutable':str(bootstrap.ROOT/'local/venv/bin/python3'),
        'deviceTransport':'local','hdcTarget':'127.0.0.1:7101','identities':{}}
    unit=Path('/etc/systemd/system/hm-tunnel.service')
    bootstrap.write_once(unit,relay_unit(RUNTIME_ROOT/'node/bin/node'),0o644)
    bootstrap.run('systemctl','daemon-reload');bootstrap.run('systemctl','enable','--now','hm-tunnel.service')
    bootstrap.run('systemctl','is-active','--quiet','hm-tunnel.service')
    wait_relay_tls(trust)
    state_file=bootstrap.CONTROL/'state.json'
    node_id=''
    for _ in range(50):
        try:
            value=json.loads(state_file.read_text());node_id=value.get('nodeId','')
            if re.fullmatch(r'[0-9a-f-]{36}',node_id): break
        except (OSError,ValueError): pass
        time.sleep(.2)
    if not re.fullmatch(r'[0-9a-f-]{36}',node_id): fail('E_NODE_STATE')
    pipeline['packageDelivery']={'artifactRoot':str(bootstrap.PACKAGES),'nodeId':node_id,'origin':origin}
    ensure_private_file(config_dir/'pipeline.json',(json.dumps(pipeline,indent=2)+'\n').encode(),foreman.pw_uid,foreman.pw_gid)
    journal=Path('/var/lib/harmony-node/relay-enrollment')
    if journal.exists() or journal.is_symlink():
        bootstrap.check_real(journal); st=journal.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=0 or st.st_gid!=0 or stat.S_IMODE(st.st_mode)!=0o700: fail('E_JOURNAL_UNSAFE')
    else: bootstrap.ensure_directory(journal,0o700)
    enrollment={'directory':str(private),'ownerId':proxy['ownerId'],'deviceId':proxy['deviceId'],
                'nodeId':node_id,'journalDir':str(journal)}
    connection={'name':'我的工作室','relay':{'host':trust['host'],'port':trust['port'],
        'serverName':trust['serverName'],'caPem':trust['ca'],'certSha256':trust['serverCertSha256']}}
    def add_once(value,key,new):
        if key in value and value[key]!=new: fail('E_IDENTITY_CONFLICT')
        return {**value,key:new}
    replace_json(Path('/etc/harmony-node/executor.json'),0,0o600,lambda v:add_once(v,'relayEnrollment',enrollment))
    control=pwd.getpwnam('harmony-control')
    changed=replace_json(bootstrap.CONTROL/'config.json',control.pw_uid,0o600,lambda v:add_once(v,'nodeConnection',connection))
    if changed: bootstrap.run('systemctl','restart','harmony-control.service')
    bootstrap.run('systemctl','is-active','--quiet','harmony-control.service')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True, help='absolute path to independently trusted offline input manifest')
    parser.add_argument('--origin', help='public HTTPS origin; overrides the manifest origin')
    parser.add_argument('--execute', action='store_true', help='execute the reviewed plan as Linux root')
    args = parser.parse_args(); stages = []; lock_fd = None; host = host_checks(); remaining=list(REMAINING)
    if sys.platform != 'linux':
        emit(stages,'preflight','failed','E_LINUX_REQUIRED','Run this installer on the intended Linux node.')
        print(json.dumps({'version':1,'ready':False,'hostChecks':host,'stages':stages})); return 1
    if args.execute and (sys.platform != 'linux' or os.geteuid() != 0):
        emit(stages,'preflight','failed','E_ROOT_REQUIRED','Run as root on the intended Linux host.')
        print(json.dumps({'version':1,'ready':False,'stages':stages})); return 1
    phase='preflight'
    try:
        if args.execute:
            require_disk_space(host['resources'])
            if not host['systemd']: fail('E_SYSTEMD_REQUIRED')
            if not host['python310']: fail('E_HOST_PYTHON_VERSION')
            preview_path=input_path(str(Path(args.config)),True)
            preview=json.loads(preview_path.read_text(encoding='utf8'))
            if not isinstance(preview,dict) or preview.get('version')!=1: fail('E_CONFIG_SCHEMA')
            fetch_downloads(preview.get('downloads',[]),progress=progress)
        config, package, runtime_manifest, wheels, pnpm, origin, browser, manifest = preflight(Path(args.config), args.execute, args.origin)
        if config.get('publicHttps',{}).get('registerWithoutEmail') is True:
            remaining.append({'code':'W_ACME_NO_EMAIL','next':'已选择无邮箱注册，证书到期或续期失败时不会收到邮件提醒；请主动监控续期状态。'})
        if args.execute:
            host=host_checks()
            require_disk_space(host['resources'])
        emit(stages,'preflight','complete','OK','Input hashes matched the trusted manifest; public node HTTPS reachability remains unverified.')
        bootstrap = load_module('bootstrap-node'); warmup = load_module('hvigor-warmup'); host_module=load_module('host-prerequisites')
        if args.execute:
            if not INTENT.exists():
                if any(os.path.lexists(p) for p in host_module.MARKERS): fail('E_EXISTING_NODE')
                conflicts = load_module('inspect-host').listens(ports_of_interest=(8765,config['mobilePort'],7101,9100))
                if conflicts is None: raise StageFailure('E_PORT_INSPECTION','preflight','无法读取 TCP 监听表，请在实际宿主机检查端口。')
                if conflicts: raise StageFailure('E_SERVICE_PORT_CONFLICT','preflight','请先确认端口归属：' + str(conflicts))
                state = prepare_host(host_module,with_https='publicHttps' in config)
                if not state['ok'] and state['code'] != 'E_HOST_DEPENDENCIES':
                    raise StageFailure(state['code'],'host',state['next'] + ' ' + ', '.join(state['missing']))
            if 'publicHttps' in config and not INTENT.exists():
                phase='publicHTTPS'
                load_module('public-https').ensure_public_ports()
            phase='preflight'
            fresh_intent(bootstrap, Path(args.config), config['package']['sha256'], origin, browser)
            import fcntl
            lock_fd=os.open(INTENT.parent/'setup.lock',os.O_CREAT|os.O_RDWR|getattr(os,'O_NOFOLLOW',0),0o600)
            lock_stat=os.fstat(lock_fd)
            if not stat.S_ISREG(lock_stat.st_mode) or lock_stat.st_uid!=0 or lock_stat.st_nlink!=1 or lock_stat.st_mode & 0o077: fail('E_SETUP_LOCK')
            try: fcntl.flock(lock_fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except OSError: fail('E_SETUP_BUSY')
            phase='host'
            prepare_host(host_module,execute=True,progress_callback=progress,with_https='publicHttps' in config)
            host=host_checks()
            if not host['hostCommands']: fail('E_HOST_DEPENDENCIES')
            if not host['pythonVenv']: fail('E_HOST_PYTHON_VENV')
            emit(stages,'host','complete','OK','Verified host prerequisites for the workshop services.')
            phase='python'
            validate_python_wheels(wheels)
            phase='runtime'
            if RUNTIME_ROOT.parent.exists(): bootstrap.check_root_controlled_parents(RUNTIME_ROOT.parent)
            else: bootstrap.ensure_directory(RUNTIME_ROOT.parent,0o755)
            invoke([sys.executable,str(HERE/'install-runtime.py'),'--manifest',str(runtime_manifest),'--target',str(RUNTIME_ROOT)])
            emit(stages,'runtime','complete','OK','Node, Java and CLT were installed or matched existing receipts.')
            phase='control'
            staged_wheels=stage_wheels(bootstrap,wheels,config['wheels'])
            invoke([sys.executable,str(HERE/'bootstrap-node.py'),'--archive',str(package),'--sha256',config['package']['sha256'],
                    '--origin',origin,'--browser-origin',browser,'--mobile-port',str(config['mobilePort']),
                    '--runtime-bin',str(RUNTIME_ROOT/'node'),'--java-home',str(RUNTIME_ROOT/'jdk'),
                    '--sdk-home',str(RUNTIME_ROOT/'harmony-clt'),'--install-dependencies','--wheelhouse',str(staged_wheels),'--execute'])
            emit(stages,'control','complete','OK','管理台已启动。全新工作室初始密码为 666666，首次登录必须修改；已有工作室保留原凭据。AI 与装机就绪状态仍需后续检查。')
            emit(stages,'python','complete','OK','Offline locked Python dependencies installed and checked.')
            if 'codeartsCli' in config:
                phase='offlineCli'
                codearts=checked_file(config['codeartsCli'],True)
                stage_codearts_cli(bootstrap,codearts,CODEARTS_OFFLINE_SHA256)
                def bind_codearts(value):
                    previous=value.get('codeartsOfflineSha256')
                    if previous is not None and previous!=CODEARTS_OFFLINE_SHA256: fail('E_OFFLINE_CONFLICT')
                    return {**value,'codeartsOfflineSha256':CODEARTS_OFFLINE_SHA256}
                replace_json(Path('/etc/harmony-node/executor.json'),0,0o600,bind_codearts)
                emit(stages,'codeartsCli','complete','OK','Official CodeArts material staged; no tool was selected or installed.')
            if 'offlineCli' in config:
                phase='offlineCli'
                manifest_path,bundle_paths=validate_offline_cli(config['offlineCli'],True)
                stage_offline_cli(bootstrap,manifest_path,bundle_paths,config['offlineCli']['manifest']['sha256'],config['offlineCli']['bundles'])
                def bind_offline(value):
                    previous=value.get('offlineCliManifestSha256')
                    if previous is not None and previous!=config['offlineCli']['manifest']['sha256']: fail('E_OFFLINE_CONFLICT')
                    return {**value,'offlineCliManifestSha256':config['offlineCli']['manifest']['sha256']}
                replace_json(Path('/etc/harmony-node/executor.json'),0,0o600,bind_offline)
                emit(stages,'offlineCli','complete','OK','Optional verified offline materials staged; no AI tool was selected or installed.')
            if 'aiRuntime' in config:
                phase='aiRuntime'
                invoke([sys.executable,str(HERE/'ai-runtime.py'),'--manifest',config['aiRuntime']['manifest']['path'],
                        '--archive',config['aiRuntime']['archive']['path'],'--execute','--fresh'])
                emit(stages,'aiRuntime','complete','OK','The pinned offline AI image passed its constrained self-check; no AI account was selected.')
                remaining=[item for item in remaining if item['code']!='E_PODMAN_IMAGE_REQUIRED']
            phase='relay'
            setup_relay(bootstrap,origin)
            emit(stages,'relay','complete','OK','Fresh Relay is active and its pinned local TLS handshake succeeded.')
            phase='foreman'
            bootstrap.run('systemctl','enable','--now','harmony-foreman.service')
            bootstrap.run('systemctl','is-active','--quiet','harmony-foreman.service')
            emit(stages,'foreman','complete','OK','Foreman service is active with the controlled CLI adapter; AI authorization and device delivery remain unverified.')
            if 'publicHttps' in config:
                phase='publicHTTPS'
                https=config['publicHttps']
                public=load_module('public-https')
                settings=public.validate_config({k:https[k] for k in ('identifier','email','registerWithoutEmail','agreeTerms') if k in https},origin,browser)
                public.install(settings,https['wheelhouse'],https['wheels'],config['mobilePort'],bootstrap)
                emit(stages,'publicHTTPS','pending','E_HTTPS_EXTERNAL_VERIFICATION','证书及入口已安装；请从独立客户端核验 443 和 9443 的可信连接。')
            phase='warmup'
            stage_pnpm(bootstrap,warmup,pnpm)
            invoke([sys.executable,str(HERE/'hvigor-warmup.py'),'--prepare-foreman'])
            invoke([sys.executable,str(HERE/'hvigor-warmup.py'),'--prepare-ai'])
            sdk_canary(bootstrap,warmup,pnpm)
            emit(stages,'warmup','complete','OK','Public unsigned template built in an isolated Foreman workspace.')
        else:
            phase='host'
            host_plan=prepare_host(host_module,with_https='publicHttps' in config)
            emit(stages,'host','complete' if host_plan.get('ok') else 'pending',
                 host_plan.get('code','E_HOST_DEPENDENCIES'),(host_plan.get('next','') + ' ' + ', '.join(host_plan.get('missing',[]))).strip())
            for phase in ('runtime','control','python','warmup'):
                emit(stages,phase,'planned','P_EXECUTE_REQUIRED','Review this plan and run the same command with --execute.')
        for phase,code,step in (
            *(([('relay','P_EXECUTE_REQUIRED','Run the reviewed plan to initialize a new Relay.')]) if not args.execute else []),
            *(([('foreman','P_EXECUTE_REQUIRED','Run the reviewed plan to configure and start Foreman.')]) if not args.execute else []),
            *(([('publicHTTPS','E_HTTPS_VERIFICATION_REQUIRED','请配置可信 HTTPS 证书和公网入口，并从独立客户端检查可达性。')]) if not args.execute or 'publicHttps' not in config else [])):
            emit(stages,phase,'pending',code,step)
        print(json.dumps({'version':1,'ready':False,'hostChecks':host,'hostIssues':host_issues(host),'remaining':remaining,'stages':stages},ensure_ascii=True),flush=True)
        return 0
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        if isinstance(exc,StageFailure) and exc.phase: phase=exc.phase
        fallback={'preflight':'E_PREFLIGHT_FAILED','host':'E_HOST_DEPENDENCIES','runtime':'E_RUNTIME_FAILED','control':'E_CONTROL_FAILED',
                  'python':'E_PYTHON_FAILED','warmup':'E_WARMUP_FAILED','relay':'E_RELAY_FAILED','foreman':'E_FOREMAN_FAILED',
                  'aiRuntime':'E_AI_RUNTIME_FAILED','publicHTTPS':'E_HTTPS_FAILED'}
        code = str(exc) if re.fullmatch(r'E_[A-Z0-9_]+', str(exc)) else fallback.get(phase,'E_SETUP_FAILED')
        advice = (exc.next_step if isinstance(exc,StageFailure) and exc.next_step else ADVICE.get(code,DEFAULT_ADVICE))
        emit(stages,phase,'failed',code,advice)
        print(json.dumps({'version':1,'ready':False,'hostChecks':host,'hostIssues':host_issues(host),'remaining':remaining,'stages':stages},ensure_ascii=True),flush=True)
        return 1
    finally:
        if lock_fd is not None: os.close(lock_fd)


if __name__ == '__main__': sys.exit(main())
