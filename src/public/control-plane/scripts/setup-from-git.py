#!/usr/bin/env python3
"""Prepare a fresh Ubuntu node directly from a trusted HesperCraft Git checkout."""
import argparse
try:
    import fcntl
except ImportError:
    fcntl = None
import ipaddress
import json
import os
from pathlib import Path
import platform
import re
import runpy
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from urllib.request import urlopen
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
BASE = Path('/root/harmony-install')
prepare = runpy.run_path(str(HERE / 'prepare-setup.py'))
module = prepare['module']
digest = prepare['sha256']
NODE = 'node-v24.22.3-linux-x64'
JDK = 'OpenJDK17U-jdk_x64_linux_hotspot_17.0.21_9.tar.gz'
IMAGE_DIGEST = 'sha256:aca79828f8a4afc627f189387c965625bcc419233946210a3b9522d90a59b5c6'
IMAGE_ID = 'sha256:8cbdee932da37778bbb89f5c9ae09d07b26687490028709d8802e66c330a33e0'


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')


def fetch(url, target, expected):
    print('下载 ' + url, flush=True)
    with urlopen(url, timeout=120) as source, target.open('xb') as output:
        shutil.copyfileobj(source, output, 1024 * 1024)
    if digest(target) != expected:
        raise ValueError('上游文件摘要不匹配：' + target.name)


def record(bundle, path):
    return {'path': path.relative_to(bundle).as_posix(), 'sha256': digest(path)}


def clt_root(archive):
    marker = '/hvigor/bin/hvigorw.js'
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as source:
            names = set(source.namelist())
    else:
        with tarfile.open(archive) as source:
            names = set(source.getnames())
    roots = [name[:-len(marker)] for name in names if name.endswith(marker)]
    if len(roots) != 1 or not re.fullmatch(r'[A-Za-z0-9_+-][A-Za-z0-9_.+-]*', roots[0]):
        raise ValueError('请选择带 Hvigor 的华为 Linux Command Line Tools 原始归档')
    tools = roots[0] + '/sdk/default/openharmony/toolchains/lib/'
    if not all(tools + jar in names for jar in ('hap-sign-tool.jar', 'app_unpacking_tool.jar')):
        raise ValueError('该 Command Line Tools 归档缺少 SDK 签名或解包工具')
    return roots[0]


def build_inputs(bundle, scratch, args, commit):
    runtime = bundle / 'runtime'
    runtime.mkdir()
    clt = runtime / 'harmony-clt.archive'
    if not args.clt.is_file():
        raise ValueError('找不到华为 Linux Command Line Tools 文件：' + str(args.clt))
    shutil.copyfile(args.clt, clt)
    if digest(clt) != args.clt_sha256:
        raise ValueError('华为 Command Line Tools 与提供的 SHA-256 不符')
    sdk_root = clt_root(clt)
    node = runtime / (NODE + '.tar.xz')
    fetch('https://nodejs.org/dist/v24.22.3/' + node.name, node,
          '4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb')
    jdk = runtime / JDK
    jdk_sha = '8b9b611d917e3dfd8419d3566b5949226f69b052fed7e109c1368add1dfe8711'
    try:
        fetch('https://mirrors.tuna.tsinghua.edu.cn/Adoptium/17/jdk/x64/linux/' + JDK, jdk, jdk_sha)
    except (OSError, ValueError) as error:
        print(f'JDK 镜像下载失败，改用 Adoptium 官方发行源：{error}', file=sys.stderr)
        jdk.unlink(missing_ok=True)
        fetch('https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21%2B9/' + JDK,
              jdk, jdk_sha)

    # Package only committed files. npm writes into the temporary snapshot.
    tree = scratch / 'source'
    tree.mkdir()
    source_tar = scratch / 'source.tar'
    subprocess.run(['git', 'archive', '-o', source_tar, commit], cwd=ROOT, check=True)
    with tarfile.open(source_tar) as source:
        source.extractall(tree, filter='data')
    node_home = scratch / 'node'
    node_home.mkdir()
    module('install-runtime').unpack(node, NODE, node_home)
    env = dict(os.environ, PATH=str(node_home / 'bin') + ':' + os.environ['PATH'])
    for name in ('delivery', 'catalog'):
        subprocess.run(['npm', 'ci', '--prefix', 'src/public/' + name, '--workspaces=false',
                        '--ignore-scripts', '--no-audit', '--no-fund'], cwd=tree, env=env, check=True)
    scripts = tree / 'src/public/control-plane/scripts'
    package = subprocess.check_output(['node', scripts / 'package-node.cjs', '--output-directory',
                                       bundle / 'release'], cwd=tree, env=env, text=True)
    archive = Path(json.loads(package)['archive'])
    index = {'version': 1, 'release': record(bundle, archive), 'runtimes': [
        dict(record(bundle, path), kind=kind, archiveRoot=root)
        for path, kind, root in ((node, 'node', NODE), (jdk, 'jdk', 'jdk-17.0.21+9'),
                                 (clt, 'harmony-clt', sdk_root))]}

    for key, folder, requirements in (
            ('wheels', 'wheels', ['--no-deps', '-r', scripts / 'requirements-linux.lock']),
            ('certbotWheels', 'certbot', ['certbot==5.4.0'])):
        directory = bundle / folder
        subprocess.run([sys.executable, '-m', 'pip', '--isolated', 'download', '--only-binary=:all:',
                        '--index-url', 'https://pypi.org/simple', '-d', directory, *requirements], check=True)
        index[key] = [record(bundle, file) for file in sorted(directory.glob('*.whl'))]
    warmup = module('hvigor-warmup')
    pnpm = bundle / 'pnpm'
    pnpm.mkdir()
    name = 'pnpm-' + warmup.VERSION
    fetch('https://registry.npmjs.org/pnpm/-/' + name + '.tgz', pnpm / (name + '.tgz'), warmup.SHA256)
    write_json(pnpm / (name + '.lock.json'), warmup.MANIFEST)
    warmup.public_input(pnpm)
    index['pnpm'] = [record(bundle, path) for path in sorted(pnpm.iterdir())]

    cli = bundle / 'codearts-cn-linux-x64-native.tar.gz'
    fetch('https://codearts-agent-obs-cdn.huaweicloud.com/codearts/cli_tui/latest/'
          'codearts-install-26.11.1-linux-x64.tar.gz', cli, module('setup-node').CODEARTS_OFFLINE_SHA256)
    index['codeartsCli'] = record(bundle, cli)
    image = bundle / 'ai.oci.tar'
    image_dest = 'oci-archive:' + str(image)
    try:
        subprocess.run(['skopeo', 'copy', 'docker://docker.io/library/node@' + IMAGE_DIGEST, image_dest], check=True)
    except subprocess.CalledProcessError:
        image.unlink(missing_ok=True)
        print('Docker Hub 下载失败，改从 Amazon ECR Public 获取同一摘要的官方镜像', flush=True)
        subprocess.run(['skopeo', 'copy', 'docker://public.ecr.aws/docker/library/node@' + IMAGE_DIGEST,
                        image_dest], check=True)
    image_record = record(bundle, image)
    manifest = bundle / 'ai.json'
    write_json(manifest, {'version': 1, 'sha256': image_record['sha256'], 'imageId': IMAGE_ID,
                          'platform': {'os': 'linux', 'architecture': 'amd64'}})
    index['aiRuntime'] = {'manifest': record(bundle, manifest), 'archive': image_record}
    write_json(bundle / 'bundle-index.json', index)


def source_inputs(base, args, commit):
    bundle = base / 'source-inputs'
    receipt = {'commit': commit, 'cltSHA256': args.clt_sha256}
    if not bundle.exists():
        with tempfile.TemporaryDirectory(dir=base) as temp:
            scratch = Path(temp)
            staged = scratch / 'inputs'
            staged.mkdir()
            build_inputs(staged, scratch, args, commit)
            write_json(staged / 'source.json', dict(receipt, indexSHA256=digest(staged / 'bundle-index.json')))
            staged.rename(bundle)
    metadata = json.loads((bundle / 'source.json').read_text())
    index_sha = metadata.get('indexSHA256')
    if metadata != dict(receipt, indexSHA256=index_sha) or not isinstance(index_sha, str):
        raise ValueError('已有材料对应另一源码版本或 SDK。请使用原检出版本和 SDK 续跑')
    return bundle, index_sha


def run(args, execute=False):
    host = module('host-prerequisites')
    if os.geteuid() != 0 or platform.machine() != 'x86_64' or not host.ubuntu_2404():
        raise ValueError('请在全新 Ubuntu 24.04 x86_64 云服务器上以 root 运行')
    setup = module('setup-node')
    if any(path.exists() or path.is_symlink() for path in (*host.MARKERS, setup.INTENT)):
        raise ValueError('检测到已有工作室。中断安装请用原 setup-manifest.json 续跑')
    if not args.agree_acme_terms:
        raise ValueError('阅读并接受 ACME 条款后再传入 --agree-acme-terms')
    if not re.fullmatch('[a-f0-9]{64}', args.clt_sha256):
        raise ValueError('请提供华为编译工具的 64 位 SHA-256')
    for command in ('git', 'skopeo'):
        if not shutil.which(command):
            raise ValueError('缺少系统工具：' + command)
    subprocess.run([sys.executable, '-m', 'pip', '--version'], check=True)
    setup.input_path(str(ROOT), True, directory=True)
    origin, browser = module('bootstrap-node').normalize_origins(args.origin, None)
    module('public-https').validate_config({'identifier': urlsplit(origin).hostname,
                                           'agreeTerms': True, 'email': args.acme_email}, origin, browser)
    commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    os.umask(0o077)
    BASE.mkdir(mode=0o700, exist_ok=True)
    setup.input_path(str(BASE), True, directory=True)
    # Lock the directory itself; a competing preparation never replaces its inputs.
    lock = os.open(BASE, os.O_DIRECTORY)
    manifest_path = BASE / 'output' / 'setup-manifest.json'
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        bundle, index_sha = source_inputs(BASE, args, commit)
        output = BASE / 'output'
        output.mkdir(mode=0o700, exist_ok=True)
        prepare['prepare'](bundle, index_sha, output, args.origin,
                           args.acme_email, False, True)
        subprocess.run([sys.executable, HERE / 'setup-node.py', '--config',
                        manifest_path], check=True)
    finally:
        os.close(lock)
    if execute:
        print('\n[3/3] 正在执行工作室安装（首次准备需要下载依赖，请耐心等待）...', flush=True)
        subprocess.run([sys.executable, str(HERE / 'setup-node.py'), '--config',
                        str(manifest_path), '--execute'], check=True)
    return origin, browser


def detect_public_ipv4():
    """Return a best-effort public IPv4 candidate from local interfaces or outbound socket."""
    candidates = []
    try:
        out = subprocess.check_output(['ip', '-4', '-o', 'addr', 'show', 'scope', 'global'],
                                      text=True, stderr=subprocess.DEVNULL, timeout=3)
        for match in re.finditer(r'\binet\s+(\d+\.\d+\.\d+\.\d+)/', out):
            candidates.append(match.group(1))
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(1)
            sock.connect(('223.5.5.5', 53))
            candidates.append(sock.getsockname()[0])
    except OSError:
        pass
    for addr in candidates:
        try:
            ip = ipaddress.ip_address(addr)
            if ip.version == 4 and ip.is_global:
                return addr
        except ValueError:
            pass
    return candidates[0] if candidates else None


def prompt_line(prompt_text, default=None, validator=None):
    """Prompt the user until validator passes or return default on empty input."""
    suffix = f' [{default}]' if default else ''
    while True:
        try:
            raw = input(f'{prompt_text}{suffix}: ').strip()
        except EOFError as exc:
            raise ValueError('交互输入已结束，安装取消') from exc
        value = raw or (default or '')
        if not value:
            print('  输入不能为空，请重新输入。')
            continue
        if validator is None:
            return value
        try:
            return validator(value)
        except ValueError as err:
            print(f'  {err}')


def prompt_yes_no(prompt_text, default=True):
    hint = 'Y/n' if default else 'y/N'
    while True:
        try:
            raw = input(f'{prompt_text} ({hint}): ').strip().lower()
        except EOFError as exc:
            raise ValueError('交互输入已结束，安装取消') from exc
        if not raw:
            return default
        if raw in ('y', 'yes', '是'):
            return True
        if raw in ('n', 'no', '否'):
            return False
        print('  请输入 y 或 n。')


def print_completion_banner(browser_origin):
    console_url = browser_origin.rstrip('/') + '/console/'
    print('\n' + '=' * 60)
    print('  长庚开物（HesperCraft）云端工作室安装完成')
    print('=' * 60)
    print(f'  管理台地址 : {console_url}')
    print('  初始密码   : 666666（首次登录后请立即修改）')
    print('  下一步操作 :')
    print('    1. 用浏览器打开上方管理台地址，完成改密；')
    print('    2. 跟随页面六步向导配置 AGC 签名与 AI 工具；')
    print('    3. 在手机安装「快递员」并扫码配对即可使用。')
    print('=' * 60 + '\n', flush=True)


def interactive_wizard():
    """Interactive deployment wizard for fresh Ubuntu 24.04 nodes."""
    print('\n' + '=' * 60)
    print('  长庚开物（HesperCraft）云端工作室 · 一键部署向导')
    print('=' * 60)

    manifest_path = BASE / 'output' / 'setup-manifest.json'
    if manifest_path.is_file():
        print(f'\n检测到未完成的安装清单：{manifest_path}')
        if prompt_yes_no('是否直接使用该清单继续执行安装？', default=True):
            data = json.loads(manifest_path.read_text(encoding='utf-8'))
            browser_origin = data.get('browserOrigin') or data.get('origin') or ''
            subprocess.run([sys.executable, str(HERE / 'setup-node.py'), '--config',
                            str(manifest_path), '--execute'], check=True)
            if browser_origin:
                print_completion_banner(browser_origin)
            return

    print('\n[1/4] 服务器与网络设置')
    print('  请确认已在云厂商安全组放行入站端口：TCP 80, 443, 9100, 9443, 22')
    detected_ip = detect_public_ipv4()
    if detected_ip:
        print(f'  已探测到服务器 IPv4：{detected_ip}')

    def validate_host(value):
        cleaned = re.sub(r'^https?://', '', value).strip().rstrip('/')
        if not cleaned or '/' in cleaned:
            raise ValueError('请只填写公网 IPv4 或域名（例如 1.2.3.4 或 node.example.com）')
        return 'https://' + cleaned

    origin = prompt_line('请输入工作室公网 IPv4 或域名', default=detected_ip, validator=validate_host)

    print('\n[2/4] 华为 Linux Command Line Tools（CLT）')
    print('  下载地址：https://developer.huawei.com/consumer/cn/download/')

    def validate_clt(value):
        p = Path(value).expanduser()
        if not p.is_file():
            raise ValueError(f'找不到文件：{p}')
        clt_root(p)
        return p

    clt_path = prompt_line('请输入华为 Linux CLT 归档路径', validator=validate_clt)
    computed_sha = digest(clt_path)
    print(f'  本机计算 SHA-256：{computed_sha}')

    def validate_sha(value):
        normalized = value.lower().strip()
        if not re.fullmatch(r'[a-f0-9]{64}', normalized):
            raise ValueError('SHA-256 必须是 64 位十六进制字符')
        if normalized != computed_sha:
            raise ValueError('与本机计算的文件 SHA-256 不一致，请核对归档文件是否完整或与官网一致')
        return normalized

    clt_sha256 = prompt_line('请核对官网 SHA-256（直接回车采用上述计算值）',
                             default=computed_sha, validator=validate_sha)

    print('\n[3/4] HTTPS 证书配置')

    def validate_email(value):
        if '@' not in value or '.' not in value.split('@', 1)[1]:
            raise ValueError('请输入有效的电子邮箱地址')
        return value

    acme_email = prompt_line('请输入用于 Let\'s Encrypt 证书通知的邮箱', validator=validate_email)
    if not prompt_yes_no('是否同意 Let\'s Encrypt / ACME 服务条款以自动签发 HTTPS 证书？', default=True):
        raise ValueError('未同意 ACME 服务条款，安装已取消')

    print('\n[4/4] 配置确认')
    print(f'  工作室地址 : {origin}')
    print(f'  CLT 归档   : {clt_path}')
    print(f'  CLT SHA256 : {clt_sha256}')
    print(f'  证书邮箱   : {acme_email}')
    if not prompt_yes_no('\n确认以上信息无误并开始安装工作室？', default=True):
        raise ValueError('已取消安装')

    print('\n正在准备依赖并运行环境预检...', flush=True)
    args = argparse.Namespace(
        clt=clt_path,
        clt_sha256=clt_sha256,
        origin=origin,
        acme_email=acme_email,
        agree_acme_terms=True,
    )
    _, browser = run(args, execute=True)
    print_completion_banner(browser)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--interactive', action='store_true', help='启动交互式一键部署向导')
    parser.add_argument('--execute', action='store_true', help='在准备与预检通过后直接执行安装')
    parser.add_argument('--clt', type=Path)
    parser.add_argument('--clt-sha256', type=str.lower)
    parser.add_argument('--origin')
    parser.add_argument('--acme-email')
    parser.add_argument('--agree-acme-terms', action='store_true')
    parsed = parser.parse_args()
    try:
        if parsed.interactive or not any((parsed.clt, parsed.clt_sha256, parsed.origin, parsed.acme_email)):
            interactive_wizard()
        else:
            missing = [flag for flag, val in (
                ('--clt', parsed.clt), ('--clt-sha256', parsed.clt_sha256),
                ('--origin', parsed.origin), ('--acme-email', parsed.acme_email),
            ) if not val]
            if missing:
                parser.error('非交互模式缺少必要参数：' + ', '.join(missing))
            _, browser_origin = run(parsed, execute=parsed.execute)
            if parsed.execute:
                print_completion_banner(browser_origin)
    except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError) as error:
        sys.exit(str(error))
