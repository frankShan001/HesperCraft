"""Structured AGC bridge; input is bounded JSON on stdin, never command arguments."""
import json
import hashlib
import os
from pathlib import Path
import stat
import sys

from .agc_http import AGCError, check_config

_RETRYABLE = {'E_APP_SIGNING_NOT_READY','E_AGC_DEPENDENCY','E_AGC_CREDENTIALS','E_AGC_AUTH','E_AGC_NETWORK',
              'E_AGC_PROJECT_NOT_FOUND','E_AGC_DEVICE_NOT_FOUND','E_AGC_PROJECT','E_SIGNING_MATERIAL',
              'E_AGC_DEVICE_REGISTRATION_UNCERTAIN','E_AGC_DEVICE_LIST_UNCERTAIN','E_AGC_DEVICE_BUSY',
              'E_AGC_SHARED_CERT_BUSY'}


def _device_allowed(config, udid):
    return (config.get('allowDeviceRegistration') is True and isinstance(udid,str) and
            config.get('allowedDeviceSha256')==hashlib.sha256(udid.lower().encode()).hexdigest())


def _read_config(value):
    try:
        configured = os.environ.get('FACTORY_AGC_CONFIG', '/etc/harmony-node/agc-signing.json')
        path, expected = Path(value), Path(configured)
        if not path.is_absolute() or not expected.is_absolute() or path != expected or any(p.is_symlink() for p in (path,*path.parents)):
            raise ValueError()
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 16384:
            raise ValueError()
        if os.name != 'nt' and (stat.S_IMODE(info.st_mode) != 0o600 or info.st_uid != os.geteuid()):
            raise ValueError()
        descriptor=os.open(path,os.O_RDONLY | getattr(os,'O_NOFOLLOW',0))
        with os.fdopen(descriptor,'rb') as source:
            opened=os.fstat(source.fileno())
            if (not stat.S_ISREG(opened.st_mode) or opened.st_nlink!=1 or
                    opened.st_dev!=info.st_dev or opened.st_ino!=info.st_ino or
                    (os.name!='nt' and (stat.S_IMODE(opened.st_mode)!=0o600 or opened.st_uid!=os.geteuid()))):
                raise ValueError()
            raw=source.read(16385)
        if len(raw)>16384: raise ValueError()
        config=json.loads(raw.decode('utf-8'),object_pairs_hook=_object)
        if (not isinstance(config,dict) or not {'version','clientId','clientSecret','projectId'}<=set(config) or
            not set(config)<={'version','clientId','clientSecret','projectId','allowDeviceRegistration','allowedDeviceSha256'} or
            type(config['version']) is not int or config['version']!=1 or
            type(config.get('allowDeviceRegistration',False)) is not bool):
            raise ValueError()
        if config.get('allowDeviceRegistration') is True:
            import re
            if not isinstance(config.get('allowedDeviceSha256'),str) or not re.fullmatch(r'[a-f0-9]{64}',config['allowedDeviceSha256']): raise ValueError()
        elif 'allowedDeviceSha256' in config: raise ValueError()
        limits={'clientId':256,'clientSecret':2048,'projectId':128}
        if any(not isinstance(config[k],str) or not config[k].strip() or len(config[k])>limits[k] or any(ord(c)<32 for c in config[k]) for k in limits):
            raise ValueError()
        from .agc_http import _valid_id
        if not _valid_id(config['projectId']): raise ValueError()
        return config
    except Exception:
        raise AGCError('E_APP_SIGNING_NOT_READY') from None


def _can_retry(code,value):
    if code not in _RETRYABLE or not isinstance(value,dict): return False
    try:
        import re
        app_id=value.get('appId'); root=Path(value.get('privateRoot',''))
        if not isinstance(app_id,str) or not re.fullmatch(r'app-[a-f0-9]{16}',app_id) or not root.is_absolute(): return False
        folder=root/app_id
        if any(p.is_symlink() for p in (folder,*folder.parents)): return False
        try:
            root_info=root.lstat()
        except FileNotFoundError:
            # A completely fresh node may not have created local/signing yet.
            # Missing ancestors cannot contain a prior app identity; existing
            # ancestors must still be real directories, never links or files.
            return all(not p.exists() or p.is_dir() for p in root.parents)
        if not stat.S_ISDIR(root_info.st_mode): return False
        try:
            folder_info=folder.lstat()
        except FileNotFoundError:
            return True
        if not stat.S_ISDIR(folder_info.st_mode): return False
        from .agc_crypto import identity_lock
        with identity_lock(folder/'.lock','E_AGC_BUSY'):
            return not any(p.name!='.lock' for p in folder.iterdir())
    except Exception:
        return False


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError()
        result[key] = value
    return result


def main():
    value = None
    try:
        raw = sys.stdin.buffer.read(32769)
        if len(raw) > 32768: raise ValueError()
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=_object)
        if not isinstance(value, dict): raise ValueError()
        op = value.get('op')
        if op == 'check' and set(value) <= {'op','clientId','clientSecret','projectId'}:
            result = check_config(value.get('clientId'),value.get('clientSecret'),value.get('projectId'))
        elif op == 'preflight' and set(value) == {'op','configPath','appId','privateRoot'}:
            _read_config(value['configPath'])
            result = {'status':'configured'}
        elif op == 'expand' and set(value) == {'op','configPath','appId','privateRoot','deviceUdids','devecoHome'}:
            config=_read_config(value['configPath'])
            from .profile_revision import expand
            result=expand(app_id=value['appId'],private_root=value['privateRoot'],config=config,
                udids=value['deviceUdids'],deveco_home=value['devecoHome'])
        elif op == 'recover' and set(value) - {'bundleType','source'} == {'op','project','appId','bundleName','configPath','deviceUdid',
                                                'devecoHome','privateRoot','workspaceRoot'}:
            config=_read_config(value['configPath'])
            from .agc import recover
            result=recover(value['project'],app_id=value['appId'],bundle_name=value['bundleName'],
                project_id=config['projectId'],device_udid=value['deviceUdid'],deveco_home=value['devecoHome'],
                private_root=value['privateRoot'],workspace_root=value['workspaceRoot'],client_id=config['clientId'], bundle_type=value.get('bundleType','app'), source=value.get('source'))
        elif op == 'prepare' and set(value) - {'bundleType','source','authorizedDevices'} == {'op','project','appId','bundleName','configPath','deviceUdid',
                                                'devecoHome','privateRoot','encryptionConfigDir','workspaceRoot'}:
            config=_read_config(value['configPath'])
            try:
                from .agc import prepare
            except ImportError:
                raise AGCError('E_AGC_DEPENDENCY') from None
            allowed=value.get('authorizedDevices',[])
            if not isinstance(allowed,list) or len(allowed)>100 or any(not isinstance(u,str) or not __import__('re').fullmatch(r'[A-Fa-f0-9]{8,128}',u) for u in allowed):raise ValueError()
            result = prepare(value['project'],app_id=value['appId'],bundle_name=value['bundleName'],
                project_id=config['projectId'],device_udid=value['deviceUdid'],deveco_home=value['devecoHome'],
                private_root=value['privateRoot'],encryption_config_dir=value['encryptionConfigDir'],
                workspace_root=value['workspaceRoot'],client_id=config['clientId'],client_secret=config['clientSecret'],
                allow_device_registration=_device_allowed(config,value['deviceUdid']) or config.get('allowDeviceRegistration') is True and value['deviceUdid'] in allowed, bundle_type=value.get('bundleType','app'), source=value.get('source'))
        else:
            raise ValueError()
        print(json.dumps({'ok':True,'data':result},ensure_ascii=False,separators=(',',':')))
        return 0
    except AGCError as exc:
        print(json.dumps({'ok':False,'code':exc.code,'canRetry':_can_retry(exc.code,value)},separators=(',',':')))
        return 1
    except Exception:
        print('{"ok":false,"code":"E_AGC_INPUT"}')
        return 1


if __name__ == '__main__':
    sys.exit(main())
