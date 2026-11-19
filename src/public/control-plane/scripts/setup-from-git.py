#!/usr/bin/env python3
"""Prepare a personal workshop on a Linux systemd host from a trusted Git checkout."""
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


def runtime_materials(machine):
    if machine in ('x86_64','amd64'):
        return ('amd64', NODE, '4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb',
                JDK, '8b9b611d917e3dfd8419d3566b5949226f69b052fed7e109c1368add1dfe8711', IMAGE_DIGEST, IMAGE_ID)
    if machine in ('aarch64','arm64'):
        return ('arm64', 'node-v24.22.3-linux-arm64','6e51a2ada00f0011cc266f65d98922b403d7ad88f809ca2aa615a5fe1ce6e86c',
                'OpenJDK17U-jdk_aarch64_linux_hotspot_17.0.21_9.tar.gz',
                '3e4eca7ead088f080af1476007decf010a240a1eb4e1e78c54fa32fbcc347084',
                'sha256:9e7ec64106f43779ecb669cb299cce07a033ac6c41603c1039dea7b51119e550',
                'sha256:50761d4a62ac34dd54ba29c54534c0f511e8a8dae537dabe02a18e8ee2f49d8a')
    raise ValueError('尚无此架构的已固定材料：' + machine)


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
    arch, node_root, node_sha, jdk_file, jdk_sha, image_digest, image_id = runtime_materials(platform.machine())
    runtime = bundle / 'runtime'
    runtime.mkdir()
    clt = runtime / 'harmony-clt.archive'
    if not args.clt.is_file():
        raise ValueError('找不到华为 Linux Command Line Tools 文件：' + str(args.clt))
    shutil.copyfile(args.clt, clt)
    if digest(clt) != args.clt_sha256:
        raise ValueError('华为 Command Line Tools 与提供的 SHA-256 不符')
    sdk_root = clt_root(clt)
    if arch == 'arm64':
        # Layout alone cannot tell whether Huawei's native tools work on this host.
        sdk_probe = scratch / 'sdk-probe'
        sdk_probe.mkdir()
        module('install-runtime').unpack(clt, sdk_root, sdk_probe)
        try:
            subprocess.run([sdk_probe/'sdk/default/openharmony/toolchains/hdc', '-v'], check=True, timeout=15)
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError('ARM64 主机无法运行此 CLT 的 hdc。请准备能在目标机实际执行的工具链并验证无签名构建。') from exc
        shutil.rmtree(sdk_probe)
    node = runtime / (node_root + '.tar.xz')
    fetch('https://nodejs.org/dist/v24.22.3/' + node.name, node, node_sha)
    jdk = runtime / jdk_file
    jdk_arch = 'aarch64' if arch == 'arm64' else 'x64'
    try:
        fetch(f'https://mirrors.tuna.tsinghua.edu.cn/Adoptium/17/jdk/{jdk_arch}/linux/' + jdk_file, jdk, jdk_sha)
    except (OSError, ValueError) as error:
        print(f'JDK 镜像下载失败，改用 Adoptium 官方发行源：{error}', file=sys.stderr)
        jdk.unlink(missing_ok=True)
        fetch('https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21%2B9/' + jdk_file,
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
    module('install-runtime').unpack(node, node_root, node_home)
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
        for path, kind, root in ((node, 'node', node_root), (jdk, 'jdk', 'jdk-17.0.21+9'),
                                 (clt, 'harmony-clt', sdk_root))]}

    for key, folder, requirements in (
            ('wheels', 'wheels', ['--no-deps', '-r', scripts / 'requirements-linux.lock']),
            ('certbotWheels', 'certbot', ['certbot==5.4.0'])):
        if key == 'certbotWheels' and args.proxy_origin:
            continue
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

    if arch == 'amd64' and not args.skip_codearts_bundle:
        cli = bundle / 'codearts-cn-linux-x64-native.tar.gz'
        fetch('https://codearts-agent-obs-cdn.huaweicloud.com/codearts/cli_tui/latest/'
              'codearts-install-26.11.1-linux-x64.tar.gz', cli, module('setup-node').CODEARTS_OFFLINE_SHA256)
        index['codeartsCli'] = record(bundle, cli)
    image = bundle / 'ai.oci.tar'
    image_dest = 'oci-archive:' + str(image)
    try:
        subprocess.run(['skopeo', 'copy', 'docker://docker.io/library/node@' + image_digest, image_dest], check=True)
    except subprocess.CalledProcessError:
        image.unlink(missing_ok=True)
        print('Docker Hub 下载失败，改从 Amazon ECR Public 获取同一摘要的官方镜像', flush=True)
        subprocess.run(['skopeo', 'copy', 'docker://public.ecr.aws/docker/library/node@' + image_digest,
                        image_dest], check=True)
    image_record = record(bundle, image)
    manifest = bundle / 'ai.json'
    write_json(manifest, {'version': 1, 'sha256': image_record['sha256'], 'imageId': image_id,
                          'platform': {'os': 'linux', 'architecture': arch}})
    index['aiRuntime'] = {'manifest': record(bundle, manifest), 'archive': image_record}
    write_json(bundle / 'bundle-index.json', index)


def source_inputs(base, args, commit):
    bundle = base / 'source-inputs'
    receipt = {'commit': commit, 'cltSHA256': args.clt_sha256}
    # Historical receipts describe the managed amd64 path.
    arch = runtime_materials(platform.machine())[0]
    if arch != 'amd64': receipt['architecture'] = arch
    if getattr(args, 'proxy_origin', None): receipt['ingress'] = 'existing-proxy'
    if arch == 'amd64' and getattr(args, 'skip_codearts_bundle', False): receipt['skipCodeartsBundle'] = True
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
        raise ValueError('已有材料与当前选择不同。请核对源码提交、SDK、架构、代理和码道预置选项，按原配置续跑')
    return bundle, index_sha


def run(args, execute=False):
    host = module('host-prerequisites')
    if sys.platform != 'linux' or os.geteuid() != 0:
        raise ValueError('安装服务需要在 Linux 宿主机使用 root；环境探测可用普通用户运行')
    runtime_materials(platform.machine())
    setup = module('setup-node')
    if any(path.exists() or path.is_symlink() for path in (*host.MARKERS, setup.INTENT)):
        raise ValueError('检测到已有工作室。中断安装请用原 setup-manifest.json 续跑')
    checks = setup.host_checks()
    if not checks['systemd'] or not checks['python310']:
        raise ValueError('请在实际宿主机确认 systemd 可用且 /usr/bin/python3 为 3.10+')
    if not hasattr(tarfile, 'data_filter'):
        raise ValueError('源码制备需要带 tarfile.data_filter 的 Python，请通过本机软件源更新 Python 安全补丁。')
    if not host.ubuntu_2404():
        plan = host.prepare(with_containers=True, with_https=not args.proxy_origin)
        if not plan['ok']:
            raise ValueError(plan['next'] + ' ' + ', '.join(plan['missing']))
    occupied = module('inspect-host').listens()
    if occupied is None: raise ValueError('无法读取 TCP 监听表，请在实际服务宿主机运行。')
    needed = {8765, 8766, 7101, 9100}
    if not args.proxy_origin: needed.update((80, 443, 9443))
    conflicts = sorted(needed.intersection(occupied))
    if conflicts:
        raise ValueError(f'所选模式需要的端口已占用：{conflicts}。已有 HTTPS 入口时请指定 --proxy-origin；内部端口冲突需先确认服务归属。')
    if not args.proxy_origin and not args.agree_acme_terms:
        raise ValueError('阅读并接受 ACME 条款后再传入 --agree-acme-terms')
    if not re.fullmatch('[a-f0-9]{64}', args.clt_sha256):
        raise ValueError('请提供华为编译工具的 64 位 SHA-256')
    for command in ('git', 'skopeo'):
        if not shutil.which(command):
            raise ValueError('缺少系统工具：' + command)
    subprocess.run([sys.executable, '-m', 'pip', '--version'], check=True)
    setup.input_path(str(ROOT), True, directory=True)
    origin, browser = module('bootstrap-node').normalize_origins(args.origin, args.proxy_origin)
    if not args.proxy_origin: module('public-https').validate_config({'identifier': urlsplit(origin).hostname,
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
                           args.acme_email, False, args.agree_acme_terms, proxy_origin=args.proxy_origin)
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
    return None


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


def print_completion_banner(browser_origin, existing_proxy=False):
    console_url = browser_origin.rstrip('/') + '/console/'
    print('\n' + '=' * 60)
    print('  长庚开物（HesperCraft）云端工作室安装完成')
    print('=' * 60)
    print(f'  管理台地址 : {console_url}')
    if existing_proxy:
        print('  请将 /etc/harmony-node/nginx-console-public.snippet 和 nginx-console-private.snippet')
        print('  分别接入手机和管理域名，检查配置并重载已有代理，再从各自网络验证 HTTPS 和 Relay TCP 9100。')
    print('  初始密码   : 666666（首次登录后请立即修改）')
    print('  下一步操作 :')
    print('    1. 用浏览器打开上方管理台地址，完成改密；')
    print('    2. 跟随页面六步向导配置 AGC 签名与 AI 工具；')
    print('    3. 在手机安装「快递员」并扫码配对即可使用。')
    print('=' * 60 + '\n', flush=True)


def interactive_wizard(proxy_origin=None, skip_codearts_bundle=False, clt=None):
    """Choose an ingress after inspecting the actual host."""
    print('\n' + '=' * 60)
    print('  长庚开物（HesperCraft）云端工作室 · 一键部署向导')
    print('=' * 60)

    manifest_path = BASE / 'output' / 'setup-manifest.json'
    inventory = module('inspect-host').inspect()
    print(f"服务器架构：{inventory['architecture']}，剩余磁盘空间：{inventory['diskFreeGiB']} GB。")
    for note in inventory['notes']:
        print('·', note)
    if inventory['route'] == 'review-existing':
        raise ValueError(f'已有工作室或安装记录，请先检查服务。仅确认中断且原清单匹配时，用 setup-node.py --config {manifest_path} --execute 续跑。')
    if manifest_path.is_file():
        print(f'\n检测到已准备的安装清单：{manifest_path}')
        if prompt_yes_no('是否按原清单执行安装？', default=False):
            data = json.loads(manifest_path.read_text(encoding='utf-8'))
            _, browser_origin = module('bootstrap-node').normalize_origins(data['origin'], data.get('browserOrigin') or None)
            subprocess.run([sys.executable, str(HERE / 'setup-node.py'), '--config',
                            str(manifest_path), '--execute'], check=True)
            if browser_origin:
                print_completion_banner(browser_origin, 'publicHttps' not in data)
            return

    if inventory['aiCliOnPath']:
        print('当前账号已有 AI CLI：' + '、'.join(inventory['aiCliOnPath']))
        print('安装完成后，可在管理台「连接 AI」中检查并接入系统命令目录中的工具。')
        if not skip_codearts_bundle and platform.machine() in ('x86_64','amd64'):
            skip_codearts_bundle = prompt_yes_no('只使用已有工具，跳过码道安装包？首次搭建建议保留安装包。', default=False)

    if inventory['ingress'] == 'existing-proxy' and not proxy_origin:
        print('检测到 Web 端口已占用，建议使用已有反向代理。')
    reuse = bool(proxy_origin) or prompt_yes_no('复用已有域名、证书和反向代理？',
                                                 default=inventory['ingress'] == 'existing-proxy')

    print('\n[1/4] 服务器与网络设置')
    print('  使用手机可达的 HTTPS 地址；Relay 需要 TCP 9100。管理入口仅向管理员开放。')
    detected_ip = detect_public_ipv4()
    if detected_ip:
        print(f'  已探测到服务器 IPv4：{detected_ip}')

    def validate_host(value):
        cleaned = re.sub(r'^https?://', '', value).strip().rstrip('/')
        if not cleaned or '/' in cleaned:
            raise ValueError('请只填写公网 IPv4 或域名（例如 1.2.3.4 或 node.example.com）')
        return 'https://' + cleaned

    origin = prompt_line('请输入工作室公网 IPv4 或域名', default=detected_ip, validator=validate_host)
    if reuse and not proxy_origin:
        proxy_origin = prompt_line('已有反代的管理员 HTTPS 地址（与手机入口不同，可用独立子域名）',
                                   validator=lambda value: module('bootstrap-node').normalize_origins(origin,value)[1])

    print('\n[2/4] 华为 Linux Command Line Tools（CLT）')
    print('  下载地址：https://developer.huawei.com/consumer/cn/download/')

    def validate_clt(value):
        p = Path(value).expanduser()
        if not p.is_file():
            raise ValueError(f'找不到文件：{p}')
        clt_root(p)
        return p

    clt_path = validate_clt(clt) if clt else prompt_line('请输入华为 Linux CLT 归档路径', validator=validate_clt)
    computed_sha = digest(clt_path)
    print(f'  本机计算 SHA-256：{computed_sha}')

    def validate_sha(value):
        normalized = value.lower().strip()
        if not re.fullmatch(r'[a-f0-9]{64}', normalized):
            raise ValueError('SHA-256 必须是 64 位十六进制字符')
        if normalized != computed_sha:
            raise ValueError('与本机计算的文件 SHA-256 不一致，请核对归档文件是否完整或与官网一致')
        return normalized

    clt_sha256 = prompt_line('请输入华为官网或可信制备记录中的 SHA-256', validator=validate_sha)

    print('\n[3/4] HTTPS 证书配置')

    def validate_email(value):
        if '@' not in value or '.' not in value.split('@', 1)[1]:
            raise ValueError('请输入有效的电子邮箱地址')
        return value

    acme_email = None if reuse else prompt_line('请输入用于 Let\'s Encrypt 证书通知的邮箱', validator=validate_email)
    if not reuse and not prompt_yes_no('是否同意 Let\'s Encrypt / ACME 服务条款以自动签发 HTTPS 证书？', default=True):
        raise ValueError('未同意 ACME 服务条款，安装已取消')

    print('\n[4/4] 配置确认')
    print(f'  工作室地址 : {origin}')
    print(f'  CLT 归档   : {clt_path}')
    print(f'  CLT SHA256 : {clt_sha256}')
    print(f'  反向代理管理入口：{proxy_origin}' if reuse else f'  证书邮箱：{acme_email}')
    if not prompt_yes_no('\n确认以上信息无误并开始安装工作室？', default=True):
        raise ValueError('已取消安装')

    print('\n正在准备依赖并运行环境预检...', flush=True)
    args = argparse.Namespace(
        clt=clt_path,
        clt_sha256=clt_sha256,
        origin=origin,
        acme_email=acme_email,
        agree_acme_terms=not reuse, proxy_origin=proxy_origin, skip_codearts_bundle=skip_codearts_bundle,
    )
    _, browser = run(args, execute=True)
    print_completion_banner(browser, reuse)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--interactive', action='store_true', help='启动交互式一键部署向导')
    parser.add_argument('--inspect', action='store_true', help='只读检查当前宿主机，输出 JSON')
    parser.add_argument('--skip-codearts-bundle', action='store_true', help='跳过可选的 x64 码道离线安装包')
    parser.add_argument('--proxy-origin', help='复用已有 HTTPS 反代；指定独立管理入口，如 https://admin.example.com')
    parser.add_argument('--execute', action='store_true', help='在准备与预检通过后直接执行安装')
    parser.add_argument('--clt', type=Path)
    parser.add_argument('--clt-sha256', type=str.lower)
    parser.add_argument('--origin')
    parser.add_argument('--acme-email')
    parser.add_argument('--agree-acme-terms', action='store_true')
    parsed = parser.parse_args()
    try:
        if parsed.inspect:
            print(json.dumps(module('inspect-host').inspect(), ensure_ascii=False, indent=2))
        elif parsed.interactive or not any((parsed.clt, parsed.clt_sha256, parsed.origin, parsed.acme_email)):
            interactive_wizard(parsed.proxy_origin, parsed.skip_codearts_bundle, parsed.clt)
        else:
            missing = [flag for flag, val in (
                ('--clt', parsed.clt), ('--clt-sha256', parsed.clt_sha256),
                ('--origin', parsed.origin), ('--acme-email 或 --proxy-origin', parsed.acme_email or parsed.proxy_origin),
            ) if not val]
            if missing:
                parser.error('非交互模式缺少必要参数：' + ', '.join(missing))
            _, browser_origin = run(parsed, execute=parsed.execute)
            if parsed.execute:
                print_completion_banner(browser_origin, bool(parsed.proxy_origin))
    except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError) as error:
        sys.exit(str(error))
