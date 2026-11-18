"""One-time scoped AGC debug identity preparation with durable uncertainty gates.

This module never creates or changes an identity for a previously signed project.
The caller supplies the selected AGC project and an already registered device UDID.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil

from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import pkcs12

from ..profile_check import check_profile, _payload
from ..sdk_layout import sdk_layout
from .agc_crypto import ensure_material, material_key, encrypt_password, decrypt_password, new_key_and_csr, bind_certificate, normalize_certificate, identity_lock
from .agc_http import AGCClient, AGCError, _valid_id, _remote_id, check_config
from .factory import FactorySigningService
from .project import read_json5
from .naming import agc_app_name, agc_profile_name
from . import managed_ledger

APP = re.compile(r'^app-[a-f0-9]{16}$')


def _matches_device(state, udid):
    digest = _digest(udid.encode())
    return digest == state.get('udidSha256') or digest in state.get('deviceUdidSha256s', [])


def _expected_bundle(app_id, bundle_name, required_bundle):
    if required_bundle:
        return required_bundle
    own = 'com.hespercraft.generated.a' + app_id[4:]
    return own if bundle_name == own else 'com.harmonyfactory.app.a' + app_id[4:]


def _digest(value):
    return hashlib.sha256(value).hexdigest()


def _file(path, *, limit=4 * 1024 * 1024):
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
            raise ValueError()
        data = path.read_bytes()
        if not data or len(data) > limit:
            raise ValueError()
        return data
    except (OSError, ValueError):
        raise AGCError('E_AGC_STORAGE') from None


def _write(path, data, *, exclusive=False):
    temp = path.with_name('.' + path.name + '-' + secrets.token_hex(8) + '.tmp')
    try:
        if path.is_symlink() or (exclusive and path.exists()):
            raise ValueError()
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data); stream.flush(); os.fsync(stream.fileno())
        if exclusive:
            os.link(temp, path)
            temp.unlink()
        else:
            os.replace(temp, path)
        try:
            fd = os.open(path.parent, os.O_RDONLY)
            try: os.fsync(fd)
            finally: os.close(fd)
        except OSError:
            if os.name == 'posix': raise
    except (OSError, ValueError):
        try: temp.unlink(missing_ok=True)
        except OSError: pass
        raise AGCError('E_AGC_STORAGE') from None


def _state(path, state):
    _write(path, json.dumps(state, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))


def _copy_material(source, destination):
    source = Path(source) / 'material'
    try:
        if source.is_symlink() or not source.is_dir() or destination.exists():
            raise ValueError()
        for base, dirs, files in os.walk(source, followlinks=False):
            for name in dirs:
                item = Path(base) / name
                if item.is_symlink() or not item.is_dir(): raise ValueError()
            for name in files:
                _file(Path(base) / name, limit=4096)
        shutil.copytree(source, destination, symlinks=False)
        if os.name != 'nt':
            for base, dirs, files in os.walk(destination):
                os.chmod(base, 0o700)
                for name in files: os.chmod(Path(base) / name, 0o600)
    except (OSError, ValueError):
        raise AGCError('E_SIGNING_MATERIAL') from None


def _private_directory(path):
    import stat
    info=path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or path.is_symlink() or
        (os.name=='posix' and (info.st_uid!=os.geteuid() or stat.S_IMODE(info.st_mode)!=0o700))):
        raise AGCError('E_AGC_STORAGE')


def _private_file(path, limit=4 * 1024 * 1024):
    import stat
    info=path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or
        (os.name=='posix' and (info.st_uid!=os.geteuid() or stat.S_IMODE(info.st_mode)!=0o600))):
        raise AGCError('E_AGC_STORAGE')
    return _file(path,limit=limit)


def _private_material(root):
    material=Path(root)/'material'
    _private_directory(material)
    for base, dirs, files in os.walk(material,followlinks=False):
        for name in dirs: _private_directory(Path(base)/name)
        for name in files: _private_file(Path(base)/name,4096)
    return material_key(root)


def _sync_directory(path):
    if os.name=='posix':
        fd=os.open(path,os.O_RDONLY)
        try: os.fsync(fd)
        finally: os.close(fd)


def _verify_csr_key(p12, password, csr):
    try:
        private, cert, _=pkcs12.load_key_and_certificates(p12,password.encode())
        request=x509.load_pem_x509_csr(csr)
        if private is None or not request.is_signature_valid: raise ValueError()
        def public(key): return key.public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)
        if public(private.public_key())!=public(request.public_key()): raise ValueError()
        return cert
    except Exception: raise AGCError('E_AGC_IDENTITY_CONFLICT') from None


def _shared_certificate(root, crypto_dir, client_id, service):
    """One persistent key/certificate per trusted client identity; never replay a create."""
    client_hash=_digest(client_id.encode('utf-8'))
    parent=Path(root)/'shared-certificates'; folder=parent/client_hash
    try:
        parent.mkdir(mode=0o700,exist_ok=True);_private_directory(parent)
        folder.mkdir(mode=0o700,exist_ok=True);_private_directory(folder)
        _sync_directory(Path(root));_sync_directory(parent)
        with identity_lock(folder/'.lock','E_AGC_SHARED_CERT_BUSY'):
            journal=folder/'identity.json';state=None
            if journal.exists() or journal.is_symlink():
                state=json.loads(_private_file(journal,16384))
            if state is None:
                if any(p.name!='.lock' for p in folder.iterdir()): raise AGCError('E_AGC_IDENTITY_CONFLICT')
                state={'version':1,'clientHash':client_hash,'stage':'key_pending'}
                _state(journal,state);_sync_directory(folder)
                password=secrets.token_urlsafe(24)
                encoded=encrypt_password(material_key(crypto_dir),password)
                p12,csr=new_key_and_csr(password)
                _copy_material(crypto_dir,folder/'material')
                _write(folder/'key.p12',p12,exclusive=True);_write(folder/'request.csr',csr,exclusive=True)
                csr_hash=_digest(csr)
                state.update(stage='key_ready',password=encoded,p12Sha256=_digest(p12),csrSha256=csr_hash,
                    certName='factory-'+client_hash[:12]+'-'+csr_hash[:16])
                _state(journal,state);_sync_directory(folder)
            if not isinstance(state,dict) or state.get('version')!=1 or state.get('clientHash')!=client_hash:
                raise AGCError('E_AGC_IDENTITY_CONFLICT')
            if state.get('stage') not in ('key_ready','cert_download_pending','ready'):
                # A read-only lookup may establish that a named request is visible,
                # but cannot prove its private key or authorize another create.
                if state.get('stage')=='cert_pending':
                    try: service.certificates()
                    except Exception: pass
                raise AGCError('E_AGC_UNCERTAIN')
            p12=_private_file(folder/'key.p12');csr=_private_file(folder/'request.csr')
            if (_digest(csr)!=state.get('csrSha256') or
                (state['stage']!='cert_download_pending' and _digest(p12)!=state.get('p12Sha256'))):
                raise AGCError('E_AGC_IDENTITY_CONFLICT')
            password=decrypt_password(_private_material(folder),state['password'])
            embedded=_verify_csr_key(p12,password,csr)
            old_name='factory-'+client_hash[:32]
            new_name='factory-'+client_hash[:12]+'-'+state['csrSha256'][:16]
            name=state.get('certName',old_name)
            imported=state.get('origin')=='imported'
            if (state.get('origin') not in (None,'imported') or
                (imported and (state.get('stage')!='ready' or not isinstance(name,str) or
                  not 1<=len(name)<=100 or name!=name.strip() or any(ord(c)<32 or ord(c)==127 for c in name))) or
                (not imported and (name not in (old_name,new_name) or ('certName' in state and name!=new_name)))):
                raise AGCError('E_AGC_IDENTITY_CONFLICT')
            cert_bytes=None
            if state['stage']=='key_ready':
                existing=service.certificates().get('certList')
                if not isinstance(existing,list): raise AGCError('E_AGC_RESPONSE')
                if any(isinstance(item,dict) and item.get('certName')==name for item in existing):
                    raise AGCError('E_AGC_IDENTITY_EXISTS')
                state['stage']='cert_pending';_state(journal,state);_sync_directory(folder)
                try: response=service.create_certificate(name,csr.decode('ascii'))
                except AGCError as error:
                    if error.code=='E_AGC_REJECTED': raise AGCError('E_AGC_CERT_CREATE_REJECTED') from None
                    raise
                cert=response.get('certInfo') or {};cert_id=_remote_id(cert.get('id'))
                if not cert_id or not isinstance(cert.get('certDownloadUrl'),str): raise AGCError('E_AGC_UNCERTAIN')
                state.update(stage='cert_download_pending',certId=cert_id);_state(journal,state);_sync_directory(folder)
                cert_bytes=service.download(cert['certDownloadUrl'])
            elif state['stage']=='cert_download_pending':
                existing=service.certificates().get('certList')
                if not isinstance(existing,list) or not _remote_id(state.get('certId')): raise AGCError('E_AGC_UNCERTAIN')
                matches=[item for item in existing if isinstance(item,dict) and _remote_id(item.get('id'))==state['certId']]
                if (len(matches)!=1 or matches[0].get('certName')!=name or
                    type(matches[0].get('certType')) is not int or matches[0]['certType']!=1 or
                    not isinstance(matches[0].get('certDownloadUrl'),str)):
                    raise AGCError('E_AGC_UNCERTAIN')
                cert_bytes=service.download(matches[0]['certDownloadUrl'])
            if state['stage']=='cert_download_pending':
                cert_bytes=normalize_certificate(p12,password,cert_bytes)
                bound=bind_certificate(p12,password,cert_bytes)
                cert_path=folder/'certificate.cer'
                if cert_path.exists() or cert_path.is_symlink():
                    if _private_file(cert_path)!=cert_bytes: raise AGCError('E_AGC_IDENTITY_CONFLICT')
                else: _write(cert_path,cert_bytes,exclusive=True)
                if _digest(p12)!=state.get('p12Sha256'):
                    cert_obj=x509.load_pem_x509_certificate(cert_bytes) if cert_bytes.startswith(b'-----BEGIN') else x509.load_der_x509_certificate(cert_bytes)
                    if embedded is None or embedded.fingerprint(hashes.SHA256())!=cert_obj.fingerprint(hashes.SHA256()):
                        raise AGCError('E_AGC_IDENTITY_CONFLICT')
                else:
                    _write(folder/'key.p12',bound);p12=bound
                state.update(stage='ready',p12Sha256=_digest(p12),certSha256=_digest(cert_bytes))
                _state(journal,state);_sync_directory(folder)
            cert_bytes=_private_file(folder/'certificate.cer')
            if _digest(cert_bytes)!=state.get('certSha256') or not _remote_id(state.get('certId')):
                raise AGCError('E_AGC_IDENTITY_CONFLICT')
            bind_certificate(p12,password,cert_bytes) # recheck key, certificate and validity on every use
            registered=service.certificates().get('certList')
            if not isinstance(registered,list): raise AGCError('E_AGC_RESPONSE')
            if not any(isinstance(item,dict) and _remote_id(item.get('id'))==state['certId'] and item.get('certType')==1 for item in registered):
                # A locally valid certificate may have been removed remotely.
                # Fail before creating another app; never replace its key here.
                raise AGCError('E_AGC_SHARED_CERT_MISSING')
            return {'folder':folder,'clientHash':client_hash,'password':state['password'],
                'p12':p12,'csr':csr,'cert':cert_bytes,'certId':state['certId']}
    except AGCError: raise
    except Exception: raise AGCError('E_AGC_STORAGE') from None


def _verify_profile(profile_path, bundle, udid, cert_bytes):
    try:
        check_profile(profile_path, bundle, [])
        value = json.loads(_payload(_file(profile_path)).decode('utf-8'))
        if udid not in value.get('debug-info', {}).get('device-ids', []):
            raise ValueError()
        embedded = value.get('bundle-info', {}).get('development-certificate', '')
        first = x509.load_pem_x509_certificate(embedded.encode('ascii'))
        second = (x509.load_pem_x509_certificate(cert_bytes) if cert_bytes.startswith(b'-----BEGIN')
                  else x509.load_der_x509_certificate(cert_bytes))
        if first.fingerprint(hashes.SHA256()) != second.fingerprint(hashes.SHA256()):
            raise ValueError()
    except Exception:
        raise AGCError('E_AGC_PROFILE_MISMATCH') from None


def _find_device(service, udid):
    """Read the complete bounded list before concluding a device is absent."""
    page_number=1; seen=0; total=None; matches=[]
    while True:
        page=service.devices(page=page_number,limit=100)
        items=page.get('deviceList'); count=page.get('totalCount')
        if items is None and count == 0:
            items=[]
        if not isinstance(items,list) or type(count) is not int or count<0 or count>10000 or (total is not None and count!=total):
            raise AGCError('E_AGC_DEVICE_LIST_UNCERTAIN')
        total=count
        if len(items) != min(100, total-seen):
            raise AGCError('E_AGC_DEVICE_LIST_UNCERTAIN')
        matches.extend(item for item in items if isinstance(item,dict) and isinstance(item.get('udid'),str) and item['udid'].lower()==udid.lower())
        seen+=len(items)
        if seen==total: break
        page_number+=1
    if len(matches)>1 or (matches and not _remote_id(matches[0].get('id'))):
        raise AGCError('E_AGC_DEVICE_LIST_UNCERTAIN')
    return _remote_id(matches[0]['id']) if matches else None


def _registered_device(service, udid, client_id, private_root, allowed):
    found=_find_device(service,udid)
    if found: return found
    if not allowed: raise AGCError('E_AGC_DEVICE_NOT_FOUND')
    if not re.fullmatch(r'[A-Fa-f0-9]{8,128}',udid): raise AGCError('E_AGC_INPUT')
    root=Path(private_root)/'device-registration'
    # Key by device alone: credential rotation must not replay an uncertain add.
    key=_digest(udid.lower().encode())
    try:
        root.mkdir(mode=0o700,exist_ok=True)
        folder=root/key;folder.mkdir(mode=0o700,exist_ok=True)
        for item in (root,folder):
            if item.is_symlink() or not item.is_dir() or (os.name=='posix' and
               (item.stat().st_uid!=os.geteuid() or item.stat().st_mode & 0o777!=0o700)): raise ValueError()
        if os.name=='posix':
            for parent in (Path(private_root),root):
                descriptor=os.open(parent,os.O_RDONLY)
                try: os.fsync(descriptor)
                finally: os.close(descriptor)
        with identity_lock(folder/'.lock','E_AGC_DEVICE_BUSY'):
            found=_find_device(service,udid)
            if found: return found
            journal=folder/'request.json'
            if journal.exists() or journal.is_symlink():
                state=json.loads(_file(journal,limit=4096))
                if state!={'version':1,'identity':key,'stage':'pending'}: raise ValueError()
                raise AGCError('E_AGC_DEVICE_REGISTRATION_UNCERTAIN')
            _write(journal,json.dumps({'version':1,'identity':key,'stage':'pending'},separators=(',',':')).encode(),exclusive=True)
            try: response=service.add_device(udid)
            except AGCError: raise AGCError('E_AGC_DEVICE_REGISTRATION_UNCERTAIN') from None
            if (type(response.get('successedCount')) is not int or response['successedCount']!=1 or
                type(response.get('failedCount')) is not int or response['failedCount']!=0):
                raise AGCError('E_AGC_DEVICE_REGISTRATION_UNCERTAIN')
            found=_find_device(service,udid)
            if not found: raise AGCError('E_AGC_DEVICE_REGISTRATION_UNCERTAIN')
            return found
    except AGCError: raise
    except Exception: raise AGCError('E_AGC_DEVICE_REGISTRATION_UNCERTAIN') from None


def _required_profile_acls(path, bundle, required_acls):
    if required_acls:
        try:
            check_profile(path, bundle, required_acls)
        except Exception:
            raise AGCError('E_AGC_REQUIRED_ACL') from None


def _atomic_project(project, provisional, actual=None, *, repair=False):
    """Validate both declarations before replaying a journal-bound package assignment."""
    paths = (project/'app-definition.json', project/'AppScope/app.json5', project/'entry/src/main/module.json5')
    if any(p.is_symlink() or not p.is_file() or any(q.is_symlink() for q in p.parents) for p in paths):
        raise AGCError('E_AGC_IDENTITY_CONFLICT')
    definition, app, module = (read_json5(p) for p in paths)
    allowed = {provisional} | ({actual} if actual else set())
    if (definition.get('bundleType') != 'atomicService' or app.get('app', {}).get('bundleType') != 'atomicService' or
        module.get('module', {}).get('installationFree') is not True or definition.get('bundleName') not in allowed or
        app.get('app', {}).get('bundleName') not in allowed):
        raise AGCError('E_AGC_IDENTITY_CONFLICT')
    if repair and actual:
        for path, value, section in ((paths[0], definition, definition), (paths[1], app, app['app'])):
            if section['bundleName'] != actual:
                section['bundleName'] = actual
                _write(path, (json.dumps(value, ensure_ascii=False, indent=2)+'\n').encode('utf8'))
    return definition, app


def recover(project, *, app_id, bundle_name, project_id, device_udid, deveco_home,
            private_root, workspace_root, client_id=None, validator_factory=FactorySigningService,
            required_bundle=None, required_acls=(), bundle_type='app', source=None):
    """Prove local recovery state without network calls or identity changes."""
    project, root, workspace = Path(project), Path(private_root), Path(workspace_root)
    try:
        expected_bundle = _expected_bundle(app_id, bundle_name, required_bundle)
        if (bundle_type not in ('app','atomicService') or not APP.fullmatch(app_id) or (bundle_name != expected_bundle and not (bundle_type == 'atomicService' and re.fullmatch(r'com\.atomicservice\.[0-9]+', bundle_name))) or
            not _valid_id(project_id) or not all(p.is_absolute() for p in (project,root,workspace)) or
            project != workspace/'apps'/app_id or workspace.resolve(strict=True).parent not in root.parents or
            any(p.is_symlink() for p in (project,*project.parents,root,*root.parents))): raise ValueError()
        validator=validator_factory(project,deveco_home,workspace_root=workspace,node='unused')
        if bundle_type == 'app':
            validator._lab(unsigned=False)
        definition=read_json5(project/'app-definition.json')
        if definition.get('appId')!=app_id or definition.get('bundleType','app') != bundle_type: raise ValueError()
        if bundle_type == 'app' and definition.get('bundleName')!=bundle_name: raise ValueError()
        folder=root/app_id
        def fresh():
            validator._lab(unsigned=True)
            config=read_json5(project/'build-profile.json5')
            if ((project/'.certs').exists() or (project/'.certs').is_symlink() or
                config['app'].get('signingConfigs') or config['app']['products'][0].get('signingConfig')): raise ValueError()
            return {'status':'fresh', 'bundleName':bundle_name, 'bundleType':bundle_type}
        if not folder.exists(): return fresh()
        if folder.is_symlink() or not folder.is_dir(): raise ValueError()
        with identity_lock(folder/'.lock','E_AGC_BUSY'):
            journal=folder/'identity.json'
            if not journal.exists():
                if any(p.name!='.lock' for p in folder.iterdir()): raise ValueError()
                return fresh()
            state=json.loads(_file(journal,limit=16384))
            if (not isinstance(state,dict) or state.get('version')!=1 or state.get('appId')!=app_id or
                (state.get('bundleName')!=bundle_name and not (bundle_type == 'atomicService' and bundle_name == expected_bundle and state.get('provisionalBundle') == expected_bundle)) or state.get('bundleType','app') != bundle_type or state.get('projectId')!=project_id or
                not _matches_device(state, device_udid)): raise ValueError()
            if 'sharedClientHash' in state and (not isinstance(client_id,str) or state['sharedClientHash']!=_digest(client_id.encode())): raise ValueError()
            stage=state.get('stage')
            if bundle_type == 'atomicService':
                actual = state.get('bundleName') if state.get('bundleName') != expected_bundle else None
                if actual and (not re.fullmatch(r'com\.atomicservice\.[0-9]+', actual) or actual != 'com.atomicservice.' + str(state.get('remoteAppId'))): raise ValueError()
                definition, app = _atomic_project(project, expected_bundle, actual)
                if definition.get('appId') != app_id: raise ValueError()
                needs_repair = actual is not None and (definition.get('bundleName') != actual or app.get('app',{}).get('bundleName') != actual)
                if not needs_repair:
                    validator._lab(unsigned=actual is None)
                bundle_name = actual or expected_bundle
            if stage not in ('key_ready','app_ready','cert_ready','atomic_profile_ready','profile_ready','config_pending','complete'):
                raise AGCError('E_AGC_UNCERTAIN')
            if (_digest(_file(folder/'request.csr'))!=state.get('csrSha256') or
                _digest(_file(folder/'key.p12'))!=state.get('p12Sha256')): raise ValueError()
            decrypt_password(_private_material(folder),state['password'])
            if 'sharedClientHash' in state:
                cert_bytes=_private_file(folder/'certificate.cer')
                if _digest(cert_bytes)!=state.get('certSha256') or not _remote_id(state.get('certId')): raise ValueError()
                bind_certificate(_private_file(folder/'key.p12'),decrypt_password(material_key(folder),state['password']),cert_bytes)
            if stage in ('cert_ready','profile_ready','config_pending','complete') and _digest(_file(folder/'certificate.cer'))!=state.get('certSha256'): raise ValueError()
            if stage in ('atomic_profile_ready','profile_ready','config_pending','complete'):
                cert=_file(folder/'certificate.cer')
                if _digest(_file(folder/'profile.p7b'))!=state.get('profileSha256'): raise ValueError()
                _verify_profile(folder/'profile.p7b',bundle_name,device_udid,cert)
                _required_profile_acls(folder/'profile.p7b',bundle_name,required_acls)
            if stage in ('config_pending','complete'):
                if _digest(_file(folder/'profile-config.json'))!=state.get('configAfter'): raise ValueError()
                current=_digest(_file(project/'build-profile.json5'))
                if current not in ((state.get('configAfter'),) if stage=='complete' else (state.get('configBefore'),state.get('configAfter'))): raise ValueError()
            return {'status':'prepared' if stage=='complete' and not (bundle_type == 'atomicService' and needs_repair) else 'resumable', 'bundleName':bundle_name, 'bundleType':bundle_type}
    except AGCError:
        raise
    except Exception:
        raise AGCError('E_AGC_IDENTITY_CONFLICT') from None


def prepare(project, *, app_id, bundle_name, project_id, device_udid, deveco_home,
            private_root, encryption_config_dir, client_id, client_secret, workspace_root,
            client=None, profile_verifier=_verify_profile, allow_device_registration=False,
            validator_factory=FactorySigningService, required_bundle=None, required_acls=(), bundle_type='app', source=None):
    """Prepare one new identity. Raises code-only AGCError; never logs secrets.

    Remote create calls are never retried after an ambiguous outcome. An incomplete
    intent remains on disk for explicit operator reconciliation.
    """
    if not isinstance(app_id, str) or not APP.fullmatch(app_id):
        raise AGCError('E_AGC_INPUT')
    if source is not None:
        try: managed_ledger.validate_source(source)
        except ValueError: raise AGCError('E_AGC_INPUT') from None
    expected_bundle = _expected_bundle(app_id, bundle_name, required_bundle)
    if (
            (bundle_name != expected_bundle and not (bundle_type == 'atomicService' and re.fullmatch(r'com\.atomicservice\.[0-9]+', bundle_name))) or bundle_type not in ('app','atomicService') or not _valid_id(project_id) or
            not isinstance(device_udid, str) or not 8 <= len(device_udid) <= 256 or any(ord(c)<32 for c in device_udid) or
            not isinstance(client_id, str) or not client_id or not isinstance(client_secret, str) or not client_secret):
        raise AGCError('E_AGC_INPUT')
    try:
        if not all(Path(value).is_absolute() for value in (project, workspace_root, private_root, encryption_config_dir, deveco_home)):
            raise ValueError()
        workspace_root = Path(workspace_root).absolute()
        project = Path(project).absolute()
        private_root = Path(private_root).absolute()
        crypto_dir=Path(encryption_config_dir)
        if any(p.is_symlink() for p in (project, *project.parents, private_root, *private_root.parents, crypto_dir, *crypto_dir.parents)):
            raise ValueError()
        if workspace_root.resolve(strict=True).parent not in private_root.parents:
            raise ValueError()
        if project.name != app_id:
            raise ValueError()
        sdk_layout(deveco_home, required=('hvigor', 'sign'))
        validator = validator_factory(project, deveco_home, workspace_root=workspace_root, node='unused')
        if bundle_type == 'app': validator._lab(unsigned=False)
        definition = read_json5(project / 'app-definition.json')
        if definition.get('bundleType','app') != bundle_type or definition.get('appId') != app_id: raise ValueError()
        name_type = 'courier' if source is not None and source.get('kind') == 'courier' else bundle_type
        agc_app_name(app_id, definition.get('name'), name_type)
        config_path = project / 'build-profile.json5'
        config = read_json5(config_path)
    except Exception:
        raise AGCError('E_AGC_PROJECT') from None
    service = client or AGCClient(client_id, client_secret)
    try:
        private_root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if private_root.is_symlink() or not private_root.is_dir(): raise ValueError()
        ensure_material(Path(encryption_config_dir),private_root)
        folder = private_root / app_id
        folder.mkdir(mode=0o700, exist_ok=True)
        if folder.is_symlink() or not folder.is_dir(): raise ValueError()
        _private_directory(folder)
        lock = identity_lock(folder / '.lock', 'E_AGC_BUSY')
        lock.__enter__()
    except (OSError, ValueError):
        raise AGCError('E_AGC_STORAGE') from None
    try:
        journal = folder / 'identity.json'
        state = json.loads(_file(journal, limit=16384)) if journal.exists() else None
        if state is None:
            if bundle_type == 'atomicService' and bundle_name != expected_bundle: raise AGCError('E_AGC_IDENTITY_CONFLICT')
            # Refuse to adopt any pre-existing keys or an already configured app.
            try:
                validator._lab(unsigned=True)
            except Exception:
                raise AGCError('E_AGC_IDENTITY_EXISTS') from None
            if (project / '.certs').exists() or (project / '.certs').is_symlink():
                raise AGCError('E_AGC_IDENTITY_EXISTS')
            if [p for p in folder.iterdir() if p.name != '.lock'] or config['app'].get('signingConfigs') or config['app']['products'][0].get('signingConfig'):
                raise AGCError('E_AGC_IDENTITY_EXISTS')
            projects = service.projects().get('projectList')
            certificates = service.certificates().get('certList')
            if not isinstance(certificates, list): raise AGCError('E_AGC_RESPONSE')
            if not isinstance(projects, list) or not any(_remote_id(item.get('projectId')) == project_id for item in projects if isinstance(item, dict)):
                raise AGCError('E_AGC_PROJECT_NOT_FOUND')
            device_id=_registered_device(service,device_udid,client_id,private_root,allow_device_registration is True)
            existing = service.app_ids(bundle_name).get('appids')
            if not isinstance(existing, list): raise AGCError('E_AGC_RESPONSE')
            if existing: raise AGCError('E_AGC_APP_EXISTS')
            shared=_shared_certificate(private_root,encryption_config_dir,client_id,service)
            state = {'version':1,'appId':app_id,'bundleName':bundle_name,'projectId':project_id,
                     'deviceId':device_id,'udidSha256':_digest(device_udid.encode()),'stage':'key_pending'}
            if bundle_type == 'atomicService': state.update(bundleType=bundle_type, provisionalBundle=expected_bundle)
            state['sharedClientHash']=shared['clientHash']
            _state(journal, state)
            _copy_material(shared['folder'], folder / 'material')
            _write(folder / 'key.p12', shared['p12'], exclusive=True)
            _write(folder / 'request.csr', shared['csr'], exclusive=True)
            _write(folder / 'certificate.cer', shared['cert'], exclusive=True)
            state.update(stage='key_ready', password=shared['password'], csrSha256=_digest(shared['csr']),
                p12Sha256=_digest(shared['p12']),certSha256=_digest(shared['cert']),certId=shared['certId'])
            _state(journal, state)
        if not isinstance(state, dict) or state.get('version') != 1 or state.get('appId') != app_id or (state.get('bundleName') != bundle_name and not (bundle_type == 'atomicService' and bundle_name == expected_bundle and state.get('provisionalBundle') == expected_bundle)) or state.get('bundleType','app') != bundle_type or state.get('projectId') != project_id or not _matches_device(state, device_udid):
            raise AGCError('E_AGC_IDENTITY_CONFLICT')
        if 'sharedClientHash' in state and state['sharedClientHash']!=_digest(client_id.encode()):
            raise AGCError('E_AGC_IDENTITY_CONFLICT')
        if state.get('stage') in ('key_pending','app_pending','cert_pending','profile_pending'):
            raise AGCError('E_AGC_UNCERTAIN')
        key = _private_material(folder)
        if _digest(_file(folder / 'request.csr')) != state.get('csrSha256') or _digest(_file(folder / 'key.p12')) != state.get('p12Sha256'):
            raise AGCError('E_AGC_IDENTITY_CONFLICT')
        password = decrypt_password(key, state['password'])
        if 'sharedClientHash' in state:
            cert_bytes=_private_file(folder/'certificate.cer')
            if _digest(cert_bytes)!=state.get('certSha256') or not _remote_id(state.get('certId')): raise AGCError('E_AGC_IDENTITY_CONFLICT')
            bind_certificate(_private_file(folder/'key.p12'),password,cert_bytes)
        if bundle_type == 'atomicService':
            actual = state.get('bundleName') if state.get('bundleName') != expected_bundle else None
            if actual and (not re.fullmatch(r'com\.atomicservice\.[0-9]+', actual) or actual != 'com.atomicservice.' + str(state.get('remoteAppId'))): raise AGCError('E_AGC_IDENTITY_CONFLICT')
            _atomic_project(project, expected_bundle, actual, repair=True)
            validator._lab(unsigned=actual is None)
            bundle_name = actual or expected_bundle
        if state['stage'] == 'key_ready':
            existing = service.app_ids(bundle_name).get('appids')
            if not isinstance(existing, list): raise AGCError('E_AGC_RESPONSE')
            if existing: raise AGCError('E_AGC_APP_EXISTS')
            state['agcName'] = agc_app_name(app_id, definition['name'], name_type)
            state['stage']='app_pending'; _state(journal,state)
            response=(service.create_app(project_id, state['agcName'], bundle_name, bundle_type='atomicService') if bundle_type == 'atomicService' else service.create_app(project_id, state['agcName'], bundle_name))
            remote_app_id=_remote_id(response.get('appId'))
            if not remote_app_id: raise AGCError('E_AGC_UNCERTAIN')
            state.update(stage='app_ready',remoteAppId=remote_app_id); _state(journal,state)
        if state['stage'] == 'app_ready' and bundle_type == 'atomicService' and bundle_name == expected_bundle:
            remote = state.get('remoteAppId')
            if not isinstance(remote,str) or not re.fullmatch(r'[0-9]+',remote): raise AGCError('E_AGC_RESPONSE')
            actual = 'com.atomicservice.' + remote
            state['bundleName']=actual; _state(journal,state)
            _atomic_project(project, expected_bundle, actual, repair=True)
            validator._lab(unsigned=False)
            bundle_name=actual
        if state['stage'] == 'app_ready':
          if 'sharedClientHash' in state:
            cert_bytes=_private_file(folder/'certificate.cer')
            if _digest(cert_bytes)!=state.get('certSha256') or not _remote_id(state.get('certId')): raise AGCError('E_AGC_IDENTITY_CONFLICT')
            bind_certificate(_private_file(folder/'key.p12'),password,cert_bytes)
            state['stage']='cert_ready';_state(journal,state)
          else:
            existing = service.certificates().get('certList')
            if not isinstance(existing, list): raise AGCError('E_AGC_RESPONSE')
            if any(isinstance(item,dict) and item.get('certName')==app_id for item in existing):
                raise AGCError('E_AGC_IDENTITY_EXISTS')
            state['stage']='cert_pending'; _state(journal,state)
            response=service.create_certificate(app_id, _file(folder / 'request.csr').decode('ascii'))
            cert=response.get('certInfo') or {}
            cert_id=_remote_id(cert.get('id'))
            if not cert_id or not isinstance(cert.get('certDownloadUrl'),str): raise AGCError('E_AGC_UNCERTAIN')
            state.update(stage='cert_download_pending',certId=cert_id); _state(journal,state)
            cert_bytes=service.download(cert['certDownloadUrl'])
            cert_bytes=normalize_certificate(_file(folder / 'key.p12'),password,cert_bytes)
            p12=bind_certificate(_file(folder / 'key.p12'), password, cert_bytes)
            _write(folder / 'certificate.cer',cert_bytes,exclusive=True)
            _write(folder / 'key.p12',p12)
            state.update(stage='cert_ready',certSha256=_digest(cert_bytes),p12Sha256=_digest(p12)); _state(journal,state)
        if state['stage'] == 'cert_ready':
            if _digest(_file(folder / 'certificate.cer')) != state.get('certSha256'): raise AGCError('E_AGC_IDENTITY_CONFLICT')
            existing = service.profiles(state['remoteAppId']).get('provisionList')
            if not isinstance(existing, list): raise AGCError('E_AGC_RESPONSE')
            profile_name = agc_profile_name(app_id)
            if any(isinstance(item,dict) and item.get('provisionName')==profile_name for item in existing):
                raise AGCError('E_AGC_IDENTITY_EXISTS')
            state['profileName'] = profile_name
            state['stage']='profile_pending'; _state(journal,state)
            acl_options = {'acl_permissions': required_acls} if required_acls else {}
            response=service.create_profile(profile_name,state['remoteAppId'],state['certId'],state['deviceId'],**acl_options)
            profile=response.get('provisionInfo') or {}
            profile_id=_remote_id(profile.get('id'))
            if not profile_id or not isinstance(profile.get('provisionDownloadUrl'),str): raise AGCError('E_AGC_UNCERTAIN')
            state.update(stage='profile_download_pending',profileId=profile_id); _state(journal,state)
            data=service.download(profile['provisionDownloadUrl'])
            _write(folder / 'profile.p7b',data,exclusive=True)
            profile_verifier(folder / 'profile.p7b',bundle_name,device_udid,_file(folder / 'certificate.cer'))
            _required_profile_acls(folder/'profile.p7b',bundle_name,required_acls)
            state.update(stage='profile_ready',profileSha256=_digest(data)); _state(journal,state)
        if state['stage'] == 'atomic_profile_ready':
            if _digest(_file(folder/'profile.p7b')) != state.get('profileSha256'): raise AGCError('E_AGC_IDENTITY_CONFLICT')
            profile_verifier(folder/'profile.p7b',bundle_name,device_udid,_file(folder/'certificate.cer'))
            _required_profile_acls(folder/'profile.p7b',bundle_name,required_acls)
            state['stage']='profile_ready'; _state(journal,state)
        if state['stage'] in ('profile_ready','config_pending','complete'):
            if _digest(_file(folder / 'profile.p7b')) != state.get('profileSha256') or _digest(_file(folder / 'certificate.cer')) != state.get('certSha256'):
                raise AGCError('E_AGC_IDENTITY_CONFLICT')
            profile_verifier(folder / 'profile.p7b',bundle_name,device_udid,_file(folder / 'certificate.cer'))
            _required_profile_acls(folder/'profile.p7b',bundle_name,required_acls)
            if state['stage']=='profile_ready':
                if config['app'].get('signingConfigs') or config['app']['products'][0].get('signingConfig'):
                    raise AGCError('E_AGC_IDENTITY_EXISTS')
                config['app']['signingConfigs']=[{'name':'default','type':'HarmonyOS','material':{
                    'storeFile':str(folder / 'key.p12'),'storePassword':state['password'],'keyAlias':'app',
                    'keyPassword':state['password'],'signAlg':'SHA256withECDSA',
                    'profile':str(folder / 'profile.p7b'),'certpath':str(folder / 'certificate.cer')}}]
                config['app']['products'][0]['signingConfig']='default'
                content=(json.dumps(config,ensure_ascii=False,indent=2)+'\n').encode('utf-8')
                state.update(stage='config_pending',configBefore=_digest(_file(config_path)),configAfter=_digest(content))
                _write(folder / 'profile-config.json',content,exclusive=True); _state(journal,state)
            if state['stage']=='config_pending':
                content=_file(folder / 'profile-config.json')
                if _digest(content)!=state.get('configAfter'): raise AGCError('E_AGC_IDENTITY_CONFLICT')
                current=_digest(_file(config_path))
                if current==state.get('configBefore'): _write(config_path,content)
                elif current!=state.get('configAfter'): raise AGCError('E_AGC_IDENTITY_CONFLICT')
                state['stage']='complete'; _state(journal,state)
            if _digest(_file(config_path)) != state.get('configAfter'): raise AGCError('E_AGC_IDENTITY_CONFLICT')
            previous = managed_ledger.read(private_root)['entries'].get(app_id, {})
            entry = {'internalAppId':app_id, 'displayName':definition['name'],
                     'agcName':state.get('agcName', previous.get('agcName', definition['name'])),
                     'bundleType':bundle_type, 'bundleName':bundle_name, 'projectId':project_id,
                     'remoteAppId':state['remoteAppId'], 'source':source if source is not None else previous.get('source', {'kind':'legacy'})}
            for field in ('profileId', 'certId'):
                if state.get(field): entry[field] = str(state[field])
            if state.get('profileName'): entry['profileName'] = state['profileName']
            elif not previous: entry['profileName'] = app_id
            if state.get('certSha256'):
                certificate = _file(folder / 'certificate.cer')
                parsed = (x509.load_pem_x509_certificate(certificate) if certificate.startswith(b'-----BEGIN')
                          else x509.load_der_x509_certificate(certificate))
                entry['certFingerprint'] = parsed.fingerprint(hashes.SHA256()).hex()
            managed_ledger.upsert(private_root, entry)
            return {'status':'prepared','buildProfilePath':str(config_path),'bundleName':bundle_name,'bundleType':bundle_type}
        raise AGCError('E_AGC_UNCERTAIN')
    except AGCError:
        raise
    except Exception:
        raise AGCError('E_AGC_STORAGE') from None
    finally:
        lock.__exit__(None, None, None)
