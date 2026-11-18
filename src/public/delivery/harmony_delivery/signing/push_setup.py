"""Owner-authorized Push setup; stdin-only, private state, no signing-key changes."""
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
import uuid

from .agc_http import AGCClient, AGCError
from .agc_cli import _read_config
from .agc_crypto import identity_lock
from .push_authorization import ConsoleSession, REDIRECT

BUNDLE = 'com.harmonyfactory.courier.firstconnect'
ROLE = 'com.huawei.connect.role.appmanager'
CONSOLE = 'https://agc-drcn.developer.huawei.com/agc/edge/apios/invokeService/AGCOpenGwOrchestration/'


def read(path, default=None):
    try:
        st = path.lstat()
    except FileNotFoundError:
        return default
    if (not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > 1048576 or
            (os.name == 'posix' and (st.st_uid != os.geteuid() or st.st_mode & 0o077))):
        raise AGCError('E_PUSH_PRIVATE_FILE')
    with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)), 'r', encoding='utf-8') as f:
        return json.load(f)


def save(path, value):
    # Atomic replacement; callers hold the stable setup lock.
    temp = path.with_name('.' + path.name + '-' + uuid.uuid4().hex)
    try:
        with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w', encoding='utf-8') as f:
            json.dump(value, f, separators=(',', ':')); f.flush(); os.fsync(f.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def private_directory(path):
    if not path.is_absolute() or any(p.is_symlink() for p in (path, *path.parents)):
        raise AGCError('E_PUSH_DIRECTORY')
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    st = path.stat()
    if not stat.S_ISDIR(st.st_mode) or (os.name == 'posix' and (st.st_uid != os.geteuid() or st.st_mode & 0o077)):
        raise AGCError('E_PUSH_DIRECTORY')


class PushSetup:
    def __init__(self, directory, config_path, client_factory=AGCClient, session_factory=ConsoleSession):
        self.directory, self.config_path = Path(directory), Path(config_path)
        private_directory(self.directory)
        self.client_factory, self.session_factory = client_factory, session_factory

    def binding(self):
        cfg = _read_config(str(self.config_path))
        return cfg, self.client_factory(cfg['clientId'], cfg['clientSecret'])

    def public_authorization(self, value, folder):
        result = {k: value[k] for k in ('id', 'state', 'expiresAt')}
        if value['state'] in ('waiting_scan', 'waiting_confirmation'):
            qr = read(folder / 'cas-qr-private.json')
            if qr:
                ConsoleSession.checked_url(qr['content']); result['qrContent'] = qr['content']
        if value.get('errorCode'): result['errorCode'] = value['errorCode']
        return result

    def status(self):
        cfg, _ = self.binding()
        value = read(self.directory / 'push-config.json')
        account = read(self.directory / 'service-account.json')
        configured = bool(value and account and value.get('enabled') is True and
                          value.get('projectId') == cfg['projectId'] == account.get('project_id') and
                          value.get('serviceAccountPath') == str(self.directory / 'service-account.json'))
        result = {'configured': configured, 'code': 'PUSH_CONFIGURED_UNVERIFIED' if configured else 'PUSH_SETUP_REQUIRED',
                  'mode': 'test' if not value or value.get('testMessage') is True else 'production',
                  'category': value.get('category', 'MARKETING') if value else 'MARKETING', 'projectId': cfg['projectId']}
        meta = read(self.directory / 'setup-state.json', {})
        result['profileRefreshRequired'] = meta.get('profileRefreshRequired', False)
        result['activationRequired'] = meta.get('applicationRegistered') is False
        auth = read(self.directory / 'authorization.json')
        if auth and auth['projectId'] == cfg['projectId']:
            if auth['state'] in ('waiting_scan', 'waiting_confirmation') and auth['expiresMs'] <= time.time() * 1000:
                auth = {**auth, 'state': 'expired'}
            result['authorization'] = self.public_authorization(auth, self.directory / auth['id'])
        return result

    def start(self):
        if self.status()['configured']:
            raise AGCError('E_PUSH_ALREADY_CONFIGURED')
        cfg, client = self.binding()
        existing = read(self.directory / 'authorization.json')
        if existing and existing['projectId'] == cfg['projectId'] and existing['expiresMs'] > time.time() * 1000:
            if existing['state'] in ('waiting_scan', 'waiting_confirmation', 'authorized'):
                return {'authorization': self.public_authorization(existing, self.directory / existing['id'])}
        projects = client.projects().get('projectList', [])
        selected = next((p for p in projects if str(p.get('projectId')) == cfg['projectId']), None)
        if not selected or not re.fullmatch(r'[0-9]{4,32}', str(selected.get('teamId', ''))):
            raise AGCError('E_PUSH_PROJECT_TEAM')
        identifier = str(uuid.uuid4()); folder = self.directory / identifier
        private_directory(folder)
        expires = int(time.time() * 1000) + 180000
        value = {'id': identifier, 'state': 'starting', 'expiresMs': expires,
                 'expiresAt': datetime.fromtimestamp(expires / 1000, timezone.utc).isoformat(),
                 'projectId': cfg['projectId'], 'teamId': str(selected['teamId'])}
        save(self.directory / 'authorization.json', value)
        try:
            self.session_factory(folder, cfg['projectId'], value['teamId']).start()
            qr = read(folder / 'cas-qr-private.json', {})
            supplied = str(qr.get('expiredTime', ''))
            if supplied.isdigit() and time.time() * 1000 < int(supplied) <= time.time() * 1000 + 600000:
                value['expiresMs'] = int(supplied)
                value['expiresAt'] = datetime.fromtimestamp(int(supplied) / 1000, timezone.utc).isoformat()
            value['state'] = 'waiting_scan'
        except AGCError as e:
            value.update(state='failed', errorCode=e.code)
            save(self.directory / 'authorization.json', value); raise
        save(self.directory / 'authorization.json', value)
        return {'authorization': self.public_authorization(value, folder)}

    def session(self, identifier=None):
        cfg, client = self.binding()
        value = read(self.directory / 'authorization.json')
        if not value or (identifier is not None and value['id'] != identifier) or value['projectId'] != cfg['projectId']:
            raise AGCError('E_PUSH_AUTH_SESSION')
        return value, self.session_factory(self.directory / value['id'], cfg['projectId'], value['teamId']), client

    def poll(self, identifier):
        if not isinstance(identifier, str) or not re.fullmatch(r'[0-9a-f-]{36}', identifier):
            raise AGCError('E_PUSH_AUTH_SESSION')
        value, session, _ = self.session(identifier)
        if value['state'] in ('waiting_scan', 'waiting_confirmation'):
            if value['expiresMs'] <= time.time() * 1000: value['state'] = 'expired'
            else:
                try:
                    value['state'] = session.step()
                    if value['state'] == 'authorized':
                        value['expiresMs'] = int(time.time() * 1000) + 1200000
                        value['expiresAt'] = datetime.fromtimestamp(value['expiresMs'] / 1000, timezone.utc).isoformat()
                except AGCError as e:
                    if e.code in ('E_AUTH_TRANSPORT',): raise
                    value.update(state='failed', errorCode=e.code)
            save(self.directory / 'authorization.json', value)
        return {'authorization': self.public_authorization(value, self.directory / value['id'])}

    def console(self, session, name, params):
        auth = session.read('console-session-private.json')
        _, value = session.call(CONSOLE + name, {'inputParameters': params}, json_body=True,
                                headers={'X-HD-CSRF': auth['csrfToken'], 'agcTeamId': session.team_id,
                                         'Origin': 'https://developer.huawei.com', 'Referer': REDIRECT})
        if (value or {}).get('ret', {}).get('code') != 0: raise AGCError('E_PUSH_CONSOLE_RESPONSE')
        return value.get('body', {})

    def configure(self):
        current = self.status()
        if current['configured']: return current
        # Never overwrite a previous project's configuration or key.
        if read(self.directory / 'push-config.json'):
            raise AGCError('E_PUSH_EXISTING_CONFIGURATION')
        value, session, client = self.session()
        if value['state'] != 'authorized' or value['expiresMs'] <= time.time() * 1000:
            raise AGCError('E_PUSH_AUTH_REQUIRED')
        if not session.query().get('complete'): raise AGCError('E_PUSH_AUTH_REQUIRED')
        project = value['projectId']
        # Resolve ownership before changing any project. A brand-new project can
        # prepare its sender before the first Courier identity has been created.
        apps = client.app_ids(BUNDLE).get('appids', [])
        if not isinstance(apps, list): raise AGCError('E_PUSH_APP_ID')
        app_ids = [str(a['value']) for a in apps if isinstance(a, dict) and a.get('value')]
        if len(app_ids) > 1: raise AGCError('E_PUSH_APP_ID')
        if app_ids:
            info = client._json('GET', '/api/publish/v3/app-info', params={'appId': app_ids[0]}).get('appInfo', {})
            if str(info.get('projectId')) != project: raise AGCError('E_PUSH_APP_PROJECT')
        client._json('POST', '/api/cpms/project-service/v1/services/order', params={'projectId': project},
                     headers={'uid': value['teamId']}, body={'serviceName': 'push'}, mutation=True)
        if app_ids:
            status = client._json('GET', '/api/cpms/project-service/v1/services/order-api',
                                  params={'projectId': project, 'appID': app_ids[0]})
            push = next((s for s in status.get('serviceInfoList', []) if s.get('serviceName') == 'push'), None)
            if not push or push.get('serviceStatus') != 0 or push.get('apiStatus') != 1:
                raise AGCError('E_PUSH_SERVICE_NOT_ENABLED')
        account = read(self.directory / 'service-account.json')
        if account and account.get('project_id') != project: raise AGCError('E_PUSH_ACCOUNT_PROJECT')
        if not account:
            account = self.create_or_recover_account(value, session)
            save(self.directory / 'service-account.json', account)
        save(self.directory / 'setup-state.json', {'profileRefreshRequired': True, 'projectId': project,
                                                 'applicationRegistered': bool(app_ids)})
        save(self.directory / 'push-config.json', {'version': 1, 'enabled': True, 'projectId': project,
             'serviceAccountPath': str(self.directory / 'service-account.json'), 'category': 'MARKETING',
             'entitlementConfirmed': True, 'testMessage': True})
        return self.status()

    def create_or_recover_account(self, value, session):
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.hazmat.primitives import serialization
        project = value['projectId']; key_path = self.directory / 'service-account-key.json'
        key_data = read(key_path)
        if not key_data:
            key = rsa.generate_private_key(public_exponent=65537, key_size=4096)
            key_data = {'privateKey': key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                       serialization.NoEncryption()).decode(),
                        'publicKey': base64.b64encode(key.public_key().public_bytes(serialization.Encoding.DER,
                                                      serialization.PublicFormat.SubjectPublicKeyInfo)).decode()}
            save(key_path, key_data)
        name = 'HC-Courier-Push-' + hashlib.sha256(key_data['publicKey'].encode()).hexdigest()[:12]
        params = {'credentailType': 3, 'level': 0, 'originService': 4, 'projectID': project}
        def accounts():
            r = self.console(session, 'GetProjectCredentialList', params).get('getProjectCredentialListRsp', {})
            if r.get('resultCode') != 0 or not isinstance(r.get('subAccountInfoList'), list):
                raise AGCError('E_PUSH_ACCOUNT_LIST')
            return r['subAccountInfoList']
        def matching(items):
            for a in items:
                if str(a.get('projectID')) != project: continue
                for k in a.get('publicKeyList', []):
                    if k.get('publicKey') == key_data['publicKey']:
                        return str(a['clientID']), str(k['publicKeyID'])
        found = matching(accounts())
        journal = read(self.directory / 'account-create.json')
        if not found:
            if journal: raise AGCError('E_PUSH_ACCOUNT_CREATION_UNCERTAIN')
            save(self.directory / 'account-create.json', {'state': 'pending', 'name': name, 'projectId': project})
            body = self.console(session, 'addSubAccount', {'level': 0, 'name': name,
                'description': 'HesperCraft personal node notification delivery', 'publicKey': key_data['publicKey'],
                'originService': 4, 'serviceDomainID': 4, 'projectID': project, 'roleInfoList': [ROLE]})
            r = body.get('addSubAccountRsp', {})
            if r.get('resultCode') != 0: raise AGCError('E_PUSH_ACCOUNT_CREATE')
            found = matching(accounts())
            if not found: raise AGCError('E_PUSH_ACCOUNT_CREATION_UNCERTAIN')
        save(self.directory / 'account-create.json', {'state': 'verified', 'name': name, 'projectId': project})
        sub, kid = found
        return {'project_id': project, 'key_id': kid, 'sub_account': sub, 'private_key': key_data['privateKey'],
                'auth_uri': 'https://oauth-login.cloud.huawei.com/oauth2/v3/authorize',
                'token_uri': 'https://oauth-login.cloud.huawei.com/oauth2/v3/token'}


def main():
    try:
        value = json.loads(sys.stdin.buffer.read(8193))
        if not isinstance(value, dict) or set(value) - {'op', 'directory', 'configPath', 'id'}:
            raise AGCError('E_PUSH_INPUT')
        setup = PushSetup(value['directory'], value['configPath'])
        with identity_lock(setup.directory / '.setup.lock', 'E_PUSH_BUSY'):
            op = value['op']
            if op == 'status': result = setup.status()
            elif op == 'start': result = setup.start()
            elif op == 'poll': result = setup.poll(value.get('id'))
            elif op == 'configure': result = setup.configure()
            else: raise AGCError('E_PUSH_INPUT')
        print(json.dumps({'ok': True, 'data': result}, separators=(',', ':')))
    except Exception as e:
        print(json.dumps({'ok': False, 'error': {'code': e.code if isinstance(e, AGCError) else 'E_PUSH_SETUP'}}))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
