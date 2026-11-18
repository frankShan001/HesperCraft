"""Provision one short-lived enrollment ticket into an already managed Courier.

This command uses the existing SSH/HDC management connection. No user enters a
code. The random ticket is never printed, passed in argv, included in a HAP, or
saved locally. Relay retains only its hash and expires it after fifteen minutes.
"""
from __future__ import annotations

import hashlib
import json
import secrets
import sys

from . import ssh
from .enroll_device import BUNDLE, _hdc, _read_state, _registry_mutation, _write_exclusive
from .upgrade_courier import _probe_device

PHONE_TICKET = 'data/storage/el2/base/haps/entry/files/factory-bootstrap-ticket.json'
PRIVATE = '/opt/harmony-factory/relay/private'
TTL_SECONDS = 15 * 60


def provision(client):
    _probe_device(client)
    token = secrets.token_urlsafe(32)
    ticket_hash = hashlib.sha256(token.encode('ascii')).hexdigest()
    ticket_file = PRIVATE + '/bootstrap-ticket-' + secrets.token_hex(12) + '.json'
    sftp = None
    committed = False
    try:
        sftp = client.open_sftp()
        state = _read_state(sftp)
        proxy = state['proxy']
        _registry_mutation(client, {'op': 'ticket', 'ownerId': proxy['ownerId'], 'deviceId': proxy['deviceId'],
                                    'hash': ticket_hash, 'ttlSeconds': TTL_SECONDS})
        committed = True
        payload = json.dumps({'version': 1, 'code': token,
                              'ownerId': proxy['ownerId'], 'deviceId': proxy['deviceId']},
                             separators=(',', ':')).encode('ascii')
        _write_exclusive(sftp, ticket_file, payload)
        _hdc(client, ['file', 'send', '-b', BUNDLE, ticket_file, PHONE_TICKET])
        return {'status': 'ticket_delivered', 'expiresInSeconds': TTL_SECONDS}
    except Exception:
        # A failed delivery leaves only an expiring unused hash, never a credential.
        raise RuntimeError('E_BOOTSTRAP_DELIVERY' if committed else 'E_BOOTSTRAP_STATE') from None
    finally:
        if sftp is not None:
            cleanup_failed = False
            for path in (ticket_file,):
                try: sftp.remove(path)
                except FileNotFoundError: pass
                except Exception: cleanup_failed = True
            try: sftp.close()
            except Exception: cleanup_failed = True
            if cleanup_failed:
                raise RuntimeError('E_BOOTSTRAP_CLEANUP') from None


def main():
    client = None
    try:
        client = ssh.connect()
        print(json.dumps(provision(client)))
        return 0
    except Exception:
        print('E_BOOTSTRAP_DELIVERY: 自动初始化票据未送达；请检查现有设备管理连接。', file=sys.stderr)
        return 1
    finally:
        if client is not None:
            client.close()


if __name__ == '__main__':
    raise SystemExit(main())
