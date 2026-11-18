"""Bounded Relay registry mutations; the deployed CLI always uses the fixed state path."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import time

PRIVATE = Path('/opt/harmony-factory/relay/private')
MAX_STATE = 1024 * 1024
MAX_INPUT = 4096
ID = re.compile(r'^[A-Za-z0-9_-]{1,128}$')
HEX = re.compile(r'^[a-f0-9]{64}$')


def fail(code: str) -> None:
    raise ValueError(code)


def mutate(directory: Path, request: dict) -> None:
    if not isinstance(request, dict) or request.get('op') not in ('enroll', 'enroll_once', 'ticket'):
        fail('E_REGISTRY_INPUT')
    operation = request['op']
    expected = {'op', 'ownerId', 'deviceId', 'hash'} | ({'credentialId'} if operation in ('enroll', 'enroll_once') else {'ttlSeconds'})
    if set(request) != expected or not all(isinstance(request.get(k), str) and ID.fullmatch(request[k])
                                          for k in ('ownerId', 'deviceId')):
        fail('E_REGISTRY_INPUT')
    if not isinstance(request.get('hash'), str) or not HEX.fullmatch(request['hash']):
        fail('E_REGISTRY_INPUT')
    if operation in ('enroll', 'enroll_once') and (not isinstance(request['credentialId'], str) or not ID.fullmatch(request['credentialId'])):
        fail('E_REGISTRY_INPUT')
    now = int(time.time() * 1000)
    if operation == 'ticket' and (type(request['ttlSeconds']) is not int or not 1 <= request['ttlSeconds'] <= 900):
        fail('E_REGISTRY_INPUT')
    directory = Path(directory)
    state_path = directory / 'relay-state.json'
    lock_path = directory / 'relay-state.json.lock'
    temporary = directory / ('relay-state.json.' + secrets.token_hex(12) + '.tmp')
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0)
    try:
        lock = os.open(lock_path, flags, 0o600)
    except FileExistsError:
        fail('E_REGISTRY_LOCKED')
    try:
        state_fd = os.open(state_path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
        with os.fdopen(state_fd, 'rb') as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size < 1 or info.st_size > MAX_STATE:
                fail('E_REGISTRY_STATE')
            data = file.read(MAX_STATE + 1)
        if len(data) != info.st_size:
            fail('E_REGISTRY_STATE')
        state = json.loads(data)
        if (not isinstance(state, dict) or state.get('version') != 2 or
                not isinstance(state.get('credentials'), list) or not isinstance(state.get('invitations'), list) or
                any(not isinstance(item, dict) for item in state['credentials'] + state['invitations'])):
            fail('E_REGISTRY_STATE')
        if state.get('proxy') != {'ownerId': request['ownerId'], 'deviceId': request['deviceId']}:
            fail('E_REGISTRY_STATE_CHANGED')
        if operation == 'enroll_once':
            active = [item for item in state['credentials'] if item.get('role') == 'courier' and item.get('revoked') is not True]
            same = [item for item in state['credentials'] if item.get('credentialId') == request['credentialId']]
            expected_item = {'credentialId': request['credentialId'], 'tokenHash': request['hash'], 'role': 'courier',
                             'ownerId': request['ownerId'], 'deviceId': request['deviceId'], 'revoked': False}
            if same == [expected_item] and active == [expected_item]:
                return
            if same or active:
                fail('E_REGISTRY_COURIER_EXISTS')
            state['credentials'].append(expected_item)
        elif operation == 'enroll':
            for invitation in state['invitations']:
                invitation['used'] = True
            for item in state['credentials']:
                if item.get('role') == 'courier' and item.get('ownerId') == request['ownerId'] and item.get('deviceId') == request['deviceId']:
                    item['revoked'] = True
            state['credentials'].append({'credentialId': request['credentialId'], 'tokenHash': request['hash'],
                'role': 'courier', 'ownerId': request['ownerId'], 'deviceId': request['deviceId'], 'revoked': False})
        else:
            for invitation in state['invitations']:
                invitation['used'] = True
            state['invitations'].append({'codeHash': request['hash'], 'ownerId': request['ownerId'],
                'deviceId': request['deviceId'], 'role': 'courier', 'used': False, 'expiresAt': now + request['ttlSeconds'] * 1000})
        encoded = json.dumps(state, separators=(',', ':'), ensure_ascii=True).encode('ascii')
        if len(encoded) > MAX_STATE:
            fail('E_REGISTRY_STATE')
        fd = os.open(temporary, flags, 0o600)
        with os.fdopen(fd, 'wb') as file:
            file.write(encoded); file.flush(); os.fsync(file.fileno())
        os.replace(temporary, state_path)
        # Production runs on Linux. Windows supports the pure transaction tests
        # but does not expose directory fsync through os.open.
        if os.name != 'nt':
            directory_fd = os.open(directory, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
            try: os.fsync(directory_fd)
            finally: os.close(directory_fd)
    finally:
        try: temporary.unlink(missing_ok=True)
        finally:
            os.close(lock)
            lock_path.unlink(missing_ok=True)


def main() -> int:
    try:
        import pwd
        try:
            uid = pwd.getpwnam('harmony-relay').pw_uid
        except KeyError:
            fail('E_REGISTRY_UID')
        if os.geteuid() != uid or os.geteuid() == 0:
            fail('E_REGISTRY_UID')
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT:
            fail('E_REGISTRY_INPUT')
        mutate(PRIVATE, json.loads(raw))
        print('REGISTRY_UPDATED')
        return 0
    except Exception as error:
        code = str(error)
        if code not in ('E_REGISTRY_INPUT', 'E_REGISTRY_LOCKED', 'E_REGISTRY_STATE',
                        'E_REGISTRY_STATE_CHANGED', 'E_REGISTRY_UID', 'E_REGISTRY_COURIER_EXISTS'):
            code = 'E_REGISTRY_UPDATE'
        print(code, file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
