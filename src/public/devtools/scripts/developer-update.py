"""Prepare a Courier upstream merge in a separate Git worktree, or record a local revision."""
import argparse
import json
import re
import secrets
import subprocess
import tempfile
from pathlib import Path

UPSTREAM = 'https://gitcode.com/shansjl/HesperCraft.git'
MODULE = Path('src/public/courier')
APP = MODULE / 'AppScope/app.json5'
FORK = MODULE / 'entry/src/main/resources/rawfile/developer-version.json'


def git(root, *args, capture=True):
    result = subprocess.run(['git', '-C', str(root), *args], check=True,
                            stdout=subprocess.PIPE if capture else None, text=True)
    return result.stdout.strip() if capture else ''


def read_app(root, commit):
    return json.loads(git(root, 'show', commit + ':' + APP.as_posix()))['app']


def prepare(root, version, upstream=UPSTREAM):
    if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', version):
        raise ValueError('请输入官方三段版本。')
    if git(root, 'status', '--porcelain'):
        raise ValueError('工作区有未提交改动。请先将要参与合并的改动提交到开发者分支。')
    tag = 'refs/tags/v' + version
    refs = dict((ref, sha) for sha, ref in (line.split() for line in
                git(root, 'ls-remote', '--tags', upstream, tag, tag + '^{}').splitlines()))
    commit = refs.get(tag + '^{}', refs.get(tag, ''))
    if not re.fullmatch('[a-f0-9]{40}', commit):
        raise ValueError('官方仓库没有该版本标签。')
    git(root, 'fetch', '--no-tags', upstream, tag)
    if read_app(root, commit)['versionName'] != version:
        raise ValueError('标签与官方工程版本不一致。')
    dest = Path(tempfile.mkdtemp(prefix='hespercraft-merge-'))
    git(root, 'worktree', 'add', '-b', 'upgrade/' + dest.name, str(dest), 'HEAD')
    print('合并工作区', dest, '官方提交', commit, flush=True)
    git(dest, 'merge', '--no-ff', '--no-commit', commit, capture=False)
    return dest


def revise(root, commit, installed_code, upstream=UPSTREAM):
    if not re.fullmatch('[a-f0-9]{40}', commit) or installed_code < 0:
        raise ValueError('需要完整的官方提交和当前已安装版本码。')
    git(root, 'merge-base', '--is-ancestor', commit, 'HEAD')
    base = read_app(root, commit)
    tag = 'refs/tags/v' + base['versionName']
    refs = dict((ref, sha) for sha, ref in (line.split() for line in
                git(root, 'ls-remote', upstream, tag, tag + '^{}').splitlines()))
    tagged = refs.get(tag + '^{}', refs.get(tag))
    if tagged:
        if commit != tagged:
            raise ValueError('官方标签与给定基线提交不一致。')
    else:
        git(root, 'fetch', '--no-tags', upstream, 'refs/heads/main')
        git(root, 'merge-base', '--is-ancestor', commit, 'FETCH_HEAD')
    official = json.loads((root / MODULE / 'official-version.json').read_text(encoding='utf-8'))
    if (official['version'], official['versionCode']) != (base['versionName'], base['versionCode']):
        raise ValueError('请先完成并提交官方基线的合并。')
    fork_path = root / FORK
    prior = json.loads(fork_path.read_text(encoding='utf-8')) if fork_path.exists() else {}
    path = root / APP
    document = json.loads(path.read_text(encoding='utf-8'))
    app = document['app']
    old_code = max(installed_code, app['versionCode'], read_app(root,'HEAD')['versionCode'],
                   official['versionCode'], prior.get('versionCode', 0))
    if prior and prior['baseCommit'] != commit:
        git(root, 'merge-base', '--is-ancestor', prior['baseCommit'], commit)
    revision = prior['revision'] + 1 if prior.get('baseCommit') == commit else 1
    version = official['version'] + '.' + str(revision)
    # Record first. An interrupted write fails the build gate until explicitly reconciled.
    record = dict(lineage=prior.get('lineage') or secrets.token_hex(16), baseVersion=official['version'], baseCommit=commit, revision=revision, versionCode=old_code+1)
    if old_code >= 2147483647:
        raise ValueError('安装版本码已达到上限。')
    fork_path.parent.mkdir(parents=True, exist_ok=True)
    for target, value in [(fork_path, record), (path, document)]:
        if target == path:
            app.update(versionName=version, versionCode=old_code+1)
        with tempfile.NamedTemporaryFile(mode='w', dir=target.parent, encoding='utf-8', delete=False) as tmp:
            json.dump(value,tmp,ensure_ascii=False,indent=2)
            tmp.write('\n')
        Path(tmp.name).replace(target)
    print(version, old_code+1)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    cmds=parser.add_subparsers(dest='cmd',required=True)
    cmds.add_parser('prepare').add_argument('official_version')
    local=cmds.add_parser('revise')
    local.add_argument('base_commit')
    local.add_argument('installed_code',type=int)
    args=parser.parse_args()
    root=Path(git(Path.cwd(),'rev-parse','--show-toplevel'))
    if args.cmd=='prepare':
        prepare(root,args.official_version)
    else:
        revise(root,args.base_commit,args.installed_code)


if __name__=='__main__':
    try:
        main()
    except (ValueError,OSError,subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
