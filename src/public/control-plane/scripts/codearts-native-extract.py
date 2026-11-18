#!/usr/bin/env python3
"""Extract one hash-pinned official CodeArts ELF, never its unsafe launcher."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile
import tempfile

ROOT = Path('/var/lib/harmony-node/offline-native-cli')
WORK = Path('/var/lib/harmony-node/offline-cli-work')
ARCHIVE = ROOT / 'codearts-cn-linux-x64-native.tar.gz'
ARCHIVE_SHA256 = '3542be848b3ffe5cf8b02a71e6689d47689f7e2634edcc3d74caed9869bd6615'
ELF_SHA256 = '51d763f7b937211c76648096b3c9c6607197cde5f92ff08616bfe844cb3ab299'
ELF_SIZE = 169646208


def secure(path, directory=False):
    for part in (path, *path.parents):
        stat = part.lstat()
        if part.is_symlink() or stat.st_uid != 0 or stat.st_mode & 0o022:
            raise ValueError('E_OFFLINE_PATH')
    stat = path.lstat()
    if directory:
        if not path.is_dir() or stat.st_mode & 0o077:
            raise ValueError('E_OFFLINE_PATH')
    elif not path.is_file() or stat.st_nlink != 1 or stat.st_size != 76507661:
        raise ValueError('E_OFFLINE_PATH')


def extract(expected=ARCHIVE_SHA256, root=ROOT, work=WORK):
    if expected != ARCHIVE_SHA256:
        raise ValueError('E_OFFLINE_HASH')
    archive = root / ARCHIVE.name
    secure(archive)
    secure(work, directory=True)
    with archive.open('rb') as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
        if digest.hexdigest() != expected:
            raise ValueError('E_OFFLINE_HASH')
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode='r:gz') as tar:
            members = tar.getmembers()
            if len(members) != 2 or {m.name for m in members} != {'agentkernel', 'codearts'}:
                raise ValueError('E_OFFLINE_ARCHIVE')
            if any(not m.isfile() for m in members):
                raise ValueError('E_OFFLINE_ARCHIVE')
            elf = next(m for m in members if m.name == 'agentkernel')
            if elf.size != ELF_SIZE:
                raise ValueError('E_OFFLINE_ARCHIVE')
            directory = Path(tempfile.mkdtemp(prefix='.extract-', dir=work))
            os.chmod(directory, 0o700)
            try:
                bin_dir = directory / 'bin'
                bin_dir.mkdir(mode=0o700)
                target = bin_dir / 'codearts'
                digest = hashlib.sha256()
                with tar.extractfile(elf) as source, target.open('xb') as output:
                    for block in iter(lambda: source.read(1024 * 1024), b''):
                        digest.update(block)
                        output.write(block)
                with target.open('rb') as source:
                    header = source.read(20)
                if (digest.hexdigest() != ELF_SHA256 or header[:6] != b'\x7fELF\x02\x01'
                        or int.from_bytes(header[18:20], 'little') != 62):
                    raise ValueError('E_OFFLINE_ARCHIVE')
                target.chmod(0o555)
                return directory
            except BaseException:
                shutil.rmtree(directory)
                raise


if __name__ == '__main__':
    try:
        if os.geteuid() != 0 or len(sys.argv) != 2 or not re.fullmatch('[a-f0-9]{64}', sys.argv[1]):
            raise ValueError('E_OFFLINE_INPUT')
        print(extract(sys.argv[1]))
    except (OSError, ValueError, tarfile.TarError) as error:
        code = str(error)
        print(code if re.fullmatch('E_OFFLINE_[A-Z]+', code) else 'E_OFFLINE_FAILED', file=sys.stderr)
        sys.exit(1)
