"""Private, explicit-target device identity IPC for application signing.

There is no device enumeration or global HDC restart. The SSH transport uses
the same fixed project-owned HDC endpoint as the existing installation bridge.
The returned identifier is for the calling process, never a user-facing log.
"""
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys

from .secure_install import _connect_target, InstallError, TARGET_RE


class IdentityError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def parse_udid(output):
    if not isinstance(output, str) or len(output) > 4096 or re.search(r'(?i)\[fail\]|permission\s+denied', output):
        raise IdentityError('E_DEVICE_IDENTITY')
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    matches = [line for line in lines if re.fullmatch(r'[A-Fa-f0-9]{8,128}', line)]
    if len(matches) != 1 or lines[-1] != matches[0]:
        raise IdentityError('E_DEVICE_IDENTITY')
    return matches[0]


def _execute(arguments):
    return subprocess.run(arguments, capture_output=True, text=True, encoding='utf-8',
                          errors='replace', timeout=10, shell=False, check=False)


def query_local(hdc, target, *, runner=_execute):
    if not isinstance(hdc, str) or not Path(hdc).is_absolute() or not TARGET_RE.fullmatch(target or ''):
        raise IdentityError('E_DEVICE_CONFIG')
    try:
        if re.fullmatch(r'127\.(?:\d{1,3}\.){2}\d{1,3}:\d{1,5}', target):
            _connect_target(hdc, target, runner)
        result = runner([hdc, '-t', target, 'shell', 'bm', 'get', '--udid'])
        if result.returncode:
            raise IdentityError('E_DEVICE_OFFLINE')
        return parse_udid(result.stdout)
    except IdentityError:
        raise
    except (OSError, subprocess.SubprocessError, InstallError):
        raise IdentityError('E_DEVICE_OFFLINE') from None


def query_ssh(*, connector=None, target=None):
    from . import ssh
    from .ssh_install import REMOTE_HDC, REMOTE_TARGET
    client = None
    try:
        client = (connector or ssh.connect)()
        selected=target or REMOTE_TARGET
        if selected!=REMOTE_TARGET and not re.fullmatch(r'127\.0\.0\.1:12(?:0\d\d|1[01]\d|12[0-7])',selected):
            raise IdentityError('E_DEVICE_TARGET')
        # Only the already configured project loopback target is connected.
        ssh.run(client, shlex.join([REMOTE_HDC, 'tconn', selected]), timeout=12)
        output, _ = ssh.run(client, shlex.join([REMOTE_HDC, '-t', selected,
                                              'shell', 'bm', 'get', '--udid']), timeout=12)
        return parse_udid(output)
    except IdentityError:
        raise
    except Exception:
        raise IdentityError('E_DEVICE_OFFLINE') from None
    finally:
        if client is not None:
            client.close()


def main():
    try:
        raw = sys.stdin.buffer.read(8193)
        if len(raw) > 8192:
            raise IdentityError('E_DEVICE_CONFIG')
        value = json.loads(raw)
        if not isinstance(value, dict) or value.get('op') != 'identity':
            raise IdentityError('E_DEVICE_CONFIG')
        if value.get('transport') == 'local' and set(value) == {'op', 'transport', 'hdc', 'target'}:
            udid = query_local(value['hdc'], value['target'])
        elif value.get('transport') == 'ssh' and set(value) in ({'op', 'transport'},{'op','transport','target'}):
            udid = query_ssh(target=value.get('target'))
        else:
            raise IdentityError('E_DEVICE_CONFIG')
        facts=query_facts(value)
        print(json.dumps({'ok': True, 'udid': udid, **facts}, separators=(',', ':')))
        return 0
    except Exception as error:
        code = error.code if isinstance(error, IdentityError) else 'E_DEVICE_CONFIG'
        print(json.dumps({'ok': False, 'code': code}, separators=(',', ':')))
        return 1


def query_facts(value, *, runner=_execute, connector=None):
    client=None
    try:
        if value['transport']=='ssh':
            from . import ssh
            from .ssh_install import REMOTE_HDC, REMOTE_TARGET
            client=(connector or ssh.connect)()
            def get(key):
                output,_=ssh.run(client,shlex.join([REMOTE_HDC,'-t',value.get('target') or REMOTE_TARGET,'shell','param','get',key]),timeout=12)
                return output.strip()[:256]
        else:
            def get(key):
                result=runner([value['hdc'],'-t',value['target'],'shell','param','get',key])
                return result.stdout.strip()[:256] if result.returncode==0 else ''
        model=get('const.product.model');api=get('const.ohos.apiversion');kind=get('const.product.devicetype');abis=get('const.product.cpu.abilist')
        return {'type':'emulator' if 'emulator' in model.lower() else 'phone',
                'deviceType':kind if kind in ('phone','tablet','2in1','wearable','tv') else None,
                'apiVersion':int(api) if re.fullmatch(r'[0-9]{1,3}',api) else None,
                'abis':[a for a in re.split(r'[,;\s]+',abis) if re.fullmatch(r'[A-Za-z0-9_-]{1,40}',a)]}
    except Exception:
        raise IdentityError('E_DEVICE_OFFLINE') from None
    finally:
        if client is not None:client.close()


if __name__ == '__main__':
    sys.exit(main())
