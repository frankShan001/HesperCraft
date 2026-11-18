#!/usr/bin/env python3
"""Install separately verified offline Node, JDK and Harmony CLT archives."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile
try:
    import fcntl
except ImportError:
    fcntl = None

KINDS = ('node', 'jdk', 'harmony-clt')
MAX_ENTRIES = 150000
MAX_BYTES = 12 * 1024 ** 3
MARKER = '.harmony-runtime-receipt.json'


def error(code):
    raise ValueError(code)


def digest_file(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def safe_path(name, root):
    if not isinstance(name, str) or '\\' in name or any(ord(c) < 32 or ord(c) == 127 for c in name) or name.startswith('/'):
        error('E_ARCHIVE_PATH')
    parts = name.rstrip('/').split('/')
    if not parts or parts[0] != root or any(part in ('', '.', '..') for part in parts):
        error('E_ARCHIVE_PATH')
    return '/'.join(parts[1:])


def tree_hash(path):
    h = hashlib.sha256()
    for item in sorted(path.rglob('*'), key=lambda x: x.relative_to(path).as_posix()):
        name = item.relative_to(path).as_posix()
        if name == MARKER:
            continue
        st = item.lstat()
        if stat.S_ISLNK(st.st_mode):
            desc = 'L:' + os.readlink(item)
        elif stat.S_ISDIR(st.st_mode):
            desc = 'D'
        elif stat.S_ISREG(st.st_mode) and st.st_nlink == 1:
            desc = 'F:' + str(stat.S_IMODE(st.st_mode)) + ':' + digest_file(item)
        else:
            error('E_RUNTIME_UNSAFE')
        h.update((name + '\0' + desc + '\n').encode())
    return h.hexdigest()


def software_directories(dest, parts):
    """Create only new archive directories as readable software, regardless of umask."""
    current = dest
    for part in parts:
        current = current / part
        try:
            current.mkdir(mode=0o755)
        except FileExistsError:
            st = current.lstat()
            if not stat.S_ISDIR(st.st_mode) or stat.S_ISLNK(st.st_mode): error('E_ARCHIVE_PATH')
        else:
            current.chmod(0o755)


def unpack(archive, root, dest):
    entries = []
    total = 0
    if zipfile.is_zipfile(archive):
        source = zipfile.ZipFile(archive)
        for item in source.infolist():
            mode = item.external_attr >> 16
            typ = stat.S_IFMT(mode)
            if typ not in (0, stat.S_IFREG, stat.S_IFDIR):
                error('E_ARCHIVE_TYPE')
            kind = 'dir' if item.is_dir() else 'file'
            entries.append((item.filename, kind, item.file_size, mode, item, None))
    else:
        source = tarfile.open(archive, 'r:*')
        for item in source:
            kind = 'dir' if item.isdir() else 'file' if item.isfile() else 'link' if item.issym() else None
            if kind is None:
                error('E_ARCHIVE_TYPE')
            entries.append((item.name, kind, item.size, item.mode, item, item.linkname))
    try:
        if len(entries) > MAX_ENTRIES:
            error('E_ARCHIVE_LIMIT')
        seen, links, parsed = set(), set(), []
        for name, kind, size, mode, item, target in entries:
            rel = safe_path(name, root)
            if not rel:
                if kind != 'dir': error('E_ARCHIVE_PATH')
                continue
            if rel == MARKER or rel in seen or size < 0:
                error('E_ARCHIVE_DUPLICATE')
            seen.add(rel)
            total += size
            if total > MAX_BYTES: error('E_ARCHIVE_LIMIT')
            if kind == 'link':
                if not target or target.startswith('/') or '\\' in target or '\x00' in target:
                    error('E_ARCHIVE_LINK')
                import posixpath
                resolved = posixpath.normpath(posixpath.join(posixpath.dirname(rel), target))
                if resolved == '..' or resolved.startswith('../') or resolved == '.':
                    error('E_ARCHIVE_LINK')
                links.add(rel)
            parsed.append((rel, kind, mode, item, target))
        for rel, kind, mode, item, target in parsed:
            parts = rel.split('/')
            if any('/'.join(parts[:i]) in links for i in range(1, len(parts))):
                error('E_ARCHIVE_LINK')
        # The metadata pass has reached EOF. Reopen once so compressed tar
        # members are read in archive order without repeatedly inflating from
        # the beginning. Symlinks remain deferred until all files are created.
        is_zip = isinstance(source, zipfile.ZipFile)
        source.close()
        source = zipfile.ZipFile(archive) if is_zip else tarfile.open(archive, 'r:*')
        for rel, kind, mode, item, target in parsed:
            if kind == 'link':
                continue
            out = dest.joinpath(*rel.split('/'))
            software_directories(dest, rel.split('/')[:-1])
            if kind == 'dir':
                software_directories(dest, rel.split('/'))
            else:
                with (source.open(item) if is_zip else source.extractfile(item)) as stream, out.open('xb') as output:
                    shutil.copyfileobj(stream, output, 1024 * 1024)
                out.chmod(0o755 if mode & 0o111 else 0o644)
        for rel, kind, mode, item, target in parsed:
            if kind != 'link':
                continue
            out = dest.joinpath(*rel.split('/'))
            software_directories(dest, rel.split('/')[:-1])
            out.symlink_to(target)
    finally:
        source.close()


def probe(kind, path):
    if kind == 'node':
        node = path / 'bin/node'
        npm = path / 'lib/node_modules/npm/bin/npm-cli.js'
        if not node.is_file() or not npm.is_file(): error('E_RUNTIME_LAYOUT')
        env = {'PATH': str(node.parent) + ':/usr/bin:/bin', 'HOME': '/nonexistent', 'npm_config_userconfig': '/dev/null', 'npm_config_globalconfig': '/nonexistent/harmony-npm-global.conf'}
        output = subprocess.check_output([str(node), '--version'], text=True, timeout=20, env=env, stderr=subprocess.DEVNULL).strip()
        if not re.fullmatch(r'v24\.\d+\.\d+', output): error('E_NODE_VERSION')
        version = subprocess.check_output([str(node), str(npm), '--version'], text=True, timeout=20, env=env, stderr=subprocess.DEVNULL).strip()
        if not re.fullmatch(r'\d+\.\d+\.\d+', version): error('E_NPM_VERSION')
    elif kind == 'jdk':
        java = path / 'bin/java'
        if not java.is_file(): error('E_RUNTIME_LAYOUT')
        result = subprocess.run([str(java), '-version'], capture_output=True, text=True, timeout=20, check=True, env={'PATH': '/usr/bin:/bin', 'HOME': '/nonexistent'})
        if not re.search(r'version "17(?:[.\-+"\s])', result.stderr + result.stdout): error('E_JAVA_VERSION')
    else:
        for item in ('hvigor/bin/hvigorw.js', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar', 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar'):
            if not (path / item).is_file(): error('E_RUNTIME_LAYOUT')


def run(args):
    manifest = json.loads(Path(args.manifest).read_text(encoding='utf-8'))
    if not isinstance(manifest, dict) or set(manifest) != {'version', 'artifacts'} or manifest['version'] != 1 or not isinstance(manifest['artifacts'], list): error('E_MANIFEST')
    items = {}
    for item in manifest['artifacts']:
        if not isinstance(item, dict) or set(item) != {'kind', 'path', 'sha256', 'archiveRoot'}: error('E_MANIFEST')
        kind, name, sha, root = (item[k] for k in ('kind', 'path', 'sha256', 'archiveRoot'))
        if kind not in KINDS or kind in items or not isinstance(name, str) or not Path(name).is_absolute() or not isinstance(sha, str) or not re.fullmatch('[a-f0-9]{64}', sha) or not isinstance(root, str) or not re.fullmatch('[A-Za-z0-9_.+-]+', root) or root in ('.', '..'): error('E_MANIFEST')
        archive = Path(name)
        if any(p.is_symlink() for p in (archive, *archive.parents)) or not archive.is_file() or digest_file(archive) != sha: error('E_ARTIFACT_HASH_OR_PATH')
        items[kind] = item
    if not items: error('E_MANIFEST')
    root = Path(args.target)
    if not root.is_absolute() or any(p.is_symlink() for p in (root, *root.parents)): error('E_TARGET')
    for parent in (root.parent, *root.parent.parents):
        st = parent.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid not in (0, os.geteuid()): error('E_TARGET_OWNER')
        if st.st_mode & 0o022 and not (st.st_uid == 0 and st.st_mode & stat.S_ISVTX): error('E_TARGET_OWNER')
    try:
        root.mkdir(mode=0o755)
    except FileExistsError:
        pass
    else:
        root.chmod(0o755)
    st = root.stat()
    if st.st_uid != os.geteuid() or st.st_mode & 0o022: error('E_TARGET_OWNER')
    if st.st_mode & 0o055 != 0o055: error('E_TARGET_PRIVATE')
    lock = root / '.install-runtime.lock'
    if fcntl is None: error('E_INSTALL_PLATFORM')
    fd = None
    try:
        fd = os.open(lock, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        lock_stat = os.fstat(fd)
        if (not stat.S_ISREG(lock_stat.st_mode) or lock_stat.st_uid != os.geteuid() or
                lock_stat.st_nlink != 1 or lock_stat.st_mode & 0o077):
            os.close(fd); error('E_INSTALL_BUSY')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        if fd is not None: os.close(fd)
        error('E_INSTALL_BUSY')
    installed = []
    try:
        for kind in KINDS:
            if kind not in items: continue
            item = items[kind]
            target = root / kind
            if target.is_symlink(): error('E_RUNTIME_CONFLICT')
            if target.exists():
                marker = target / MARKER
                if not marker.is_file() or marker.is_symlink(): error('E_RUNTIME_CONFLICT')
                try: receipt = json.loads(marker.read_text(encoding='utf-8'))
                except (ValueError, OSError): error('E_RUNTIME_CONFLICT')
                if receipt != {'version': 1, 'kind': kind, 'archiveSHA256': item['sha256'], 'treeSHA256': tree_hash(target)}: error('E_RUNTIME_CONFLICT')
                probe(kind, target)
            else:
                with tempfile.TemporaryDirectory(prefix='.runtime-stage-', dir=root) as staging:
                    stage = Path(staging) / 'runtime'
                    stage.mkdir(mode=0o755)
                    stage.chmod(0o755)
                    unpack(Path(item['path']), item['archiveRoot'], stage)
                    probe(kind, stage)
                    receipt = {'version': 1, 'kind': kind, 'archiveSHA256': item['sha256'], 'treeSHA256': tree_hash(stage)}
                    (stage / MARKER).write_text(json.dumps(receipt, sort_keys=True) + '\n', encoding='utf-8')
                    stage.rename(target)
            installed.append(kind)
        paths = {'runtimeBin': str(root / 'node'), 'javaHome': str(root / 'jdk'), 'sdkHome': str(root / 'harmony-clt')}
        complete = all((root / k / MARKER).is_file() for k in KINDS) and set(items) == set(KINDS)
        print(json.dumps({'installed': installed, 'bootstrapPaths': paths if complete else None, 'ready': False, 'next': 'Run bootstrap with these paths; AI, pairing, signing and device verification are separate.' if complete else 'Provide all three artifacts in one manifest and rerun to validate the complete runtime.'}, indent=2))
    finally:
        os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', required=True)
    parser.add_argument('--target', required=True)
    args = parser.parse_args()
    try: run(args)
    except (ValueError, OSError, subprocess.SubprocessError, tarfile.TarError, zipfile.BadZipFile) as exc:
        code = str(exc) if re.fullmatch('E_[A-Z_]+', str(exc)) else 'E_INSTALL_FAILED'
        next_step = ('已有目标目录不允许其他用户读取和进入；请使用新的软件安装目录，或由管理员核对后调整权限；本程序未更改原目录。'
                     if code == 'E_TARGET_PRIVATE' else
                     'Inspect trusted materials, archive layout and target permissions; existing runtimes were not overwritten.')
        print(json.dumps({'error': code, 'next': next_step}, ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__': sys.exit(main())
