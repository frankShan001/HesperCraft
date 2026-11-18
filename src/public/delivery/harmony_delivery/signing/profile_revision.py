"""Extend an existing debug profile without replacing its application or keys.

Every remote intent is durable before mutation. A lost create response remains
uncertain; a downloaded and verified revision can finish committing after restart.
"""
from pathlib import Path
import hashlib
import json
import os
import re
import subprocess
from .agc import (_file, _write, _state, _digest, _verify_profile, _registered_device,
                  _required_profile_acls, APP)
from .agc_crypto import identity_lock
from .agc_http import AGCClient, AGCError, _remote_id
from ..profile_check import _payload
from ..sdk_layout import sdk_layout


def verified_profile(profile, home):
    layout = sdk_layout(home, required=('java', 'sign'))
    result = subprocess.run([str(layout['java']), '-jar', str(layout['sign']), 'verify-profile',
                             '-inFile', str(profile), '-outFile', str(profile.with_suffix('.verified.json'))],
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            timeout=60, shell=False)
    if result.returncode:
        raise AGCError('E_AGC_PROFILE_MISMATCH')


def expand(*, app_id, private_root, config, udids, deveco_home, client=None, verifier=verified_profile):
    if not APP.fullmatch(app_id or '') or not isinstance(udids, list) or not 1 <= len(udids) <= 100 or any(
            not isinstance(u, str) or not re.fullmatch(r'[A-Fa-f0-9]{8,128}', u) for u in udids):
        raise AGCError('E_AGC_INPUT')
    root = Path(private_root)
    if not root.is_absolute() or any(p.is_symlink() for p in (root, *root.parents)):
        raise AGCError('E_AGC_STORAGE')
    folder = root / app_id
    with identity_lock(folder / '.lock', 'E_AGC_BUSY'):
        state = json.loads(_file(folder / 'identity.json', limit=16384))
        if state.get('appId') != app_id or state.get('stage') != 'complete' or state.get('projectId') != config['projectId']:
            raise AGCError('E_AGC_IDENTITY_CONFLICT')
        cert = _file(folder / 'certificate.cer')
        if _digest(cert) != state.get('certSha256'):
            raise AGCError('E_AGC_IDENTITY_CONFLICT')
        profile = folder / 'profile.p7b'
        active_bytes = _file(profile)
        # A ready revision may have replaced the active profile immediately before
        # the journal write. Its own verified digest is the only allowed recovery.
        revisions = folder / 'profile-revisions'
        revisions.mkdir(mode=0o700, exist_ok=True)
        if revisions.is_symlink():
            raise AGCError('E_AGC_STORAGE')
        current = json.loads(_payload(active_bytes))
        desired = sorted(set(udids) | set(current.get('debug-info', {}).get('device-ids', [])))
        if len(desired)>100:raise AGCError('E_AGC_DEVICE_LIMIT')
        revision_id = hashlib.sha256(json.dumps(desired).encode()).hexdigest()
        revision = revisions / revision_id
        revision.mkdir(mode=0o700, exist_ok=True)
        if revision.is_symlink():
            raise AGCError('E_AGC_STORAGE')
        journal = revision / 'revision.json'
        pending = json.loads(_file(journal)) if journal.exists() else None
        if _digest(active_bytes) != state.get('profileSha256') and not (pending and pending.get('stage') == 'ready' and
                _digest(active_bytes) == pending.get('profileSha256')):
            raise AGCError('E_AGC_IDENTITY_CONFLICT')
        current = json.loads(_payload(active_bytes))
        current_udids = current.get('debug-info', {}).get('device-ids', [])
        if all(u in current_udids for u in desired):
            try:
                for u in desired:
                    _verify_profile(profile, state['bundleName'], u, cert)
                if pending and pending.get('stage') == 'ready':
                    state.update(profileSha256=pending['profileSha256'], profileId=pending['profileId'],
                                 deviceUdidSha256s=[_digest(u.encode()) for u in desired], profileRevision=revision_id)
                    _state(folder / 'identity.json', state)
                return {'status': 'prepared', 'revision': state.get('profileRevision'), 'deviceCount': len(desired)}
            except AGCError:
                if pending:
                    raise
        # Preserve the original profile and identity evidence before any mutation.
        if not pending:
            _write(revision / 'previous-profile.p7b', active_bytes, exclusive=True)
            pending = {'version': 1, 'appId': app_id, 'devices': desired, 'stage': 'intent',
                       'beforeSha256': state['profileSha256'], 'profileName': 'multi-' + revision_id[:32]}
            _state(journal, pending)
        if pending.get('appId') != app_id or pending.get('devices') != desired:
            raise AGCError('E_AGC_IDENTITY_CONFLICT')
        service = client or AGCClient(config['clientId'], config['clientSecret'])
        if pending['stage'] == 'intent':
            device_ids = [_registered_device(service, u, config['clientId'], root,
                          config.get('allowDeviceRegistration') is True) for u in desired]
            acl = current.get('acls', {}).get('allowed-acls', [])
            pending.update(stage='request_pending', deviceIds=device_ids, acl=acl)
            _state(journal, pending)
            response = service.create_profile(pending['profileName'], state['remoteAppId'], state['certId'],
                                              device_ids, acl_permissions=acl)
            info = response.get('provisionInfo', {})
            profile_id = _remote_id(info.get('id'))
            if not profile_id or not isinstance(info.get('provisionDownloadUrl'), str):
                raise AGCError('E_AGC_UNCERTAIN')
            pending.update(stage='download_pending', profileId=profile_id, downloadUrl=info['provisionDownloadUrl'])
            _state(journal, pending)
        if pending['stage'] == 'request_pending':
            # Do not repeat a create whose response may have been lost.
            raise AGCError('E_AGC_UNCERTAIN')
        candidate = revision / 'profile.p7b'
        if pending['stage'] == 'download_pending':
            data = service.download(pending['downloadUrl'])
            if not candidate.exists():
                _write(candidate, data, exclusive=True)
            elif _file(candidate) != data:
                raise AGCError('E_AGC_IDENTITY_CONFLICT')
            verifier(candidate, deveco_home)
            for u in desired:
                _verify_profile(candidate, state['bundleName'], u, cert)
            _required_profile_acls(candidate, state['bundleName'], pending['acl'])
            new_payload = json.loads(_payload(_file(candidate)))
            if new_payload.get('bundle-info', {}).get('app-identifier') != current.get('bundle-info', {}).get('app-identifier'):
                raise AGCError('E_AGC_IDENTITY_CONFLICT')
            pending.update(stage='ready', profileSha256=_digest(_file(candidate)))
            pending.pop('downloadUrl', None)
            _state(journal, pending)
        if pending['stage'] != 'ready':
            raise AGCError('E_AGC_UNCERTAIN')
        data = _file(candidate)
        if _digest(data) != pending['profileSha256']:
            raise AGCError('E_AGC_IDENTITY_CONFLICT')
        _write(profile, data)
        state.update(profileSha256=pending['profileSha256'], profileId=pending['profileId'],
                     deviceUdidSha256s=[_digest(u.encode()) for u in desired], profileRevision=revision_id)
        _state(folder / 'identity.json', state)
        return {'status': 'prepared', 'revision': revision_id, 'deviceCount': len(desired)}
