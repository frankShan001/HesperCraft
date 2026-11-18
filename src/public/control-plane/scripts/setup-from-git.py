#!/usr/bin/env python3
"""Prepare a fresh Ubuntu node directly from a trusted HesperCraft Git checkout."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import platform
import re
import runpy
import shutil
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


def run(args):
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
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        bundle, index_sha = source_inputs(BASE, args, commit)
        output = BASE / 'output'
        output.mkdir(mode=0o700, exist_ok=True)
        prepare['prepare'](bundle, index_sha, output, args.origin,
                           args.acme_email, False, True)
        subprocess.run([sys.executable, HERE / 'setup-node.py', '--config',
                        output / 'setup-manifest.json'], check=True)
    finally:
        os.close(lock)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--clt', type=Path, required=True)
    parser.add_argument('--clt-sha256', type=str.lower, required=True)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--acme-email', required=True)
    parser.add_argument('--agree-acme-terms', action='store_true')
    try:
        run(parser.parse_args())
    except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError) as error:
        sys.exit(str(error))
