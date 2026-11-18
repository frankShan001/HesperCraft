"""Private, identity-preserving mapping of managed AGC applications."""
import json
import os
from pathlib import Path
import secrets
import stat
from datetime import datetime, timezone
from urllib.parse import urlsplit

from .agc_crypto import identity_lock

_REQUIRED = {"internalAppId", "displayName", "agcName", "bundleType", "bundleName", "projectId", "remoteAppId", "source"}
_OPTIONAL = {"profileId", "profileName", "certId", "certFingerprint"}
_TIMES = {"createdAt", "updatedAt"}
_SOURCE = {"kind", "repository", "subPath", "commit"}
_IDENTITY = {"internalAppId", "bundleType", "bundleName", "projectId", "remoteAppId"}


def _root(private_root):
    root = Path(private_root)
    if not root.is_absolute() or any(p.is_symlink() or (hasattr(p, 'is_junction') and p.is_junction()) for p in (root, *root.parents)):
        raise ValueError('unsafe ledger root')
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = root.stat()
    if not stat.S_ISDIR(info.st_mode) or (os.name == 'posix' and (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700)):
        raise ValueError('unsafe ledger root permissions')
    return root


def validate_source(source):
    if not isinstance(source, dict) or source.keys() - _SOURCE or source.get('kind') not in ('external', 'created', 'courier', 'legacy'):
        raise ValueError('invalid source')
    for key, value in source.items():
        if not isinstance(value, str) or (not value.strip() and not (key == 'subPath' and value == '')) or any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError('invalid source value')
    if 'repository' in source:
        url = urlsplit(source['repository'])
        if url.scheme != 'https' or not url.hostname or url.username is not None or url.password is not None or url.query or url.fragment:
            raise ValueError('invalid repository URL')


def _validate(entry, *, stored=False):
    if not isinstance(entry, dict) or not _REQUIRED <= entry.keys() or entry.keys() - (_REQUIRED | _OPTIONAL | (_TIMES if stored else set())):
        raise ValueError('invalid ledger fields')
    for key, value in entry.items():
        if key != 'source' and (not isinstance(value, str) or not value.strip() or any(ord(c) < 32 or ord(c) == 127 for c in value)):
            raise ValueError('invalid ledger value')
    if entry['bundleType'] not in ('app', 'atomicService'):
        raise ValueError('invalid bundle type')
    validate_source(entry['source'])
    if stored and not _TIMES <= entry.keys():
        raise ValueError('missing ledger timestamps')


def _read(root):
    path = root / 'managed-apps.json'
    if path.is_symlink():
        raise ValueError('unsafe ledger file')
    if not path.exists():
        return {'schemaVersion': 1, 'entries': {}}
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 4 * 1024 * 1024 or (os.name == 'posix' and (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o600)):
        raise ValueError('unsafe ledger file')
    with path.open(encoding='utf-8') as f:
        data = json.load(f)
    if not isinstance(data, dict) or set(data) != {'schemaVersion', 'entries'} or data['schemaVersion'] != 1 or not isinstance(data['entries'], dict):
        raise ValueError('invalid ledger')
    for key, entry in data['entries'].items():
        _validate(entry, stored=True)
        if key != entry['internalAppId']:
            raise ValueError('invalid ledger identity')
    return data


def read(private_root):
    root = _root(private_root)
    with identity_lock(root / '.managed-apps.lock', 'E_AGC_LEDGER_BUSY'):
        return _read(root)


def upsert(private_root, entry):
    _validate(entry)
    root = _root(private_root)
    with identity_lock(root / '.managed-apps.lock', 'E_AGC_LEDGER_BUSY'):
        data = _read(root)
        old = data['entries'].get(entry['internalAppId'])
        if old and any(old[k] != entry[k] for k in _IDENTITY):
            raise ValueError('managed application identity changed')
        for key, existing in data['entries'].items():
            if key != entry['internalAppId'] and (existing['remoteAppId'] == entry['remoteAppId'] or existing['bundleName'] == entry['bundleName']):
                raise ValueError('managed application identity already assigned')
        now = datetime.now(timezone.utc).isoformat()
        result = {**(old or {}), **entry, 'createdAt': old['createdAt'] if old else now, 'updatedAt': now}
        data['entries'][entry['internalAppId']] = result
        path = root / 'managed-apps.json'
        temp = root / ('.managed-apps-' + secrets.token_hex(12) + '.tmp')
        try:
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
            with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                json.dump(data, stream, ensure_ascii=False, indent=2)
                stream.flush()
                os.fsync(stream.fileno())
            if path.is_symlink():
                raise ValueError('unsafe ledger file')
            os.replace(temp, path)
            if os.name == 'posix':
                fd = os.open(root, os.O_RDONLY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
        finally:
            if temp.exists():
                temp.unlink()
        return result
