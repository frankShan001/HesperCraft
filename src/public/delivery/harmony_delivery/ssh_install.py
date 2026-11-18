"""Install via a trusted SSH node without changing either HDC host identity."""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import re
import secrets
import shlex
import stat
import sys
import threading

from . import ssh

REMOTE_PARENT = '/opt/harmony-factory/relay/private'
REMOTE_HDC = '/opt/command-line-tools/sdk/default/openharmony/toolchains/hdc'
REMOTE_TARGET = '127.0.0.1:7101'
MAX_LINE = 8192
BUNDLE = re.compile(r'^[A-Za-z][A-Za-z0-9_.]{2,255}$')
VERSION = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
SHA = re.compile(r'^[a-f0-9]{64}$')
PHONE_HAP = re.compile(r'^\./data/storage/el2/base/haps/entry/files/install-packages/[a-f0-9]{64}\.hap$')
SAFE_CODES = {'E_DEVICE_HASH','E_DEVICE_TARGET','E_DEVICE_CONFIG','E_INSTALL_IDENTITY',
              'E_DEVICE_OFFLINE','E_INSTALL_ARTIFACT','E_INSTALL_FAILED',
              'E_INSTALL_VERIFY','E_TASK_PERSIST'}


class BridgeError(Exception):
    def __init__(self, code): super().__init__(code); self.code = code


def fail(code): raise BridgeError(code)


def _upload(sftp, source, destination):
    with source.open('rb') as src, sftp.open(destination, 'wx') as dst:
        sftp.chmod(destination, 0o600)
        digest = hashlib.sha256()
        while True:
            block = src.read(65536)
            if not block: break
            digest.update(block); dst.write(block)
        dst.flush()
    return digest.hexdigest()


def _drain(stream):
    try:
        while stream.read(8192): pass
    except Exception: pass


def install(hap_path, *, sha256, bundle, version_code, version_name, emit, acknowledge,
            phone_hap_path=None, phone_size_bytes=None, connector=ssh.connect, target=REMOTE_TARGET):
    if target!=REMOTE_TARGET and not re.fullmatch(r'127\.0\.0\.1:12(?:0\d\d|1[01]\d|12[0-7])',target):fail('E_DEVICE_TARGET')
    if not SHA.fullmatch(sha256 or '') or not BUNDLE.fullmatch(bundle or '') or type(version_code) is not int or version_code < 1 or not VERSION.fullmatch(version_name or ''):
        fail('E_INSTALL_IDENTITY')
    hap = Path(hap_path)
    try:
        details = hap.lstat()
        if not stat.S_ISREG(details.st_mode) or not hap.name.endswith('-signed.hap') or details.st_size < 1: fail('E_INSTALL_ARTIFACT')
    except BridgeError: raise
    except Exception: fail('E_INSTALL_ARTIFACT')
    phone_local = phone_hap_path is not None
    if phone_local:
        if (not isinstance(phone_hap_path,str) or not PHONE_HAP.fullmatch(phone_hap_path)
                or type(phone_size_bytes) is not int or phone_size_bytes != details.st_size):fail('E_INSTALL_ARTIFACT')
        digest=hashlib.sha256()
        with hap.open('rb') as source:
            for block in iter(lambda:source.read(1024*1024),b''):digest.update(block)
        if digest.hexdigest()!=sha256:fail('E_DEVICE_HASH')
    elif phone_size_bytes is not None:fail('E_INSTALL_ARTIFACT')
    client = None; sftp = None; created = False; stdin = None; channel = None
    directory = REMOTE_PARENT + '/ssh-install-' + secrets.token_hex(16)
    remote_hap = directory + '/app-signed.hap'; helper = directory + '/secure_install.py'
    try:
        client = connector(); sftp = client.open_sftp(); sftp.mkdir(directory, mode=0o700); created = True; sftp.chmod(directory,0o700)
        if not phone_local and _upload(sftp, hap, remote_hap) != sha256: fail('E_DEVICE_HASH')
        _upload(sftp, Path(__file__).with_name('secure_install.py'), helper)
        args = ['python3','-u',helper]
        args += ['--phone-hap',phone_hap_path,'--phone-bytes',str(phone_size_bytes)] if phone_local else ['--hap',remote_hap]
        args += ['--hdc',REMOTE_HDC,'--target',target,
                '--connect-target',target,
                '--bundle',bundle,'--version-code',str(version_code),'--version-name',version_name,
                '--sha256',sha256,'--require-ack']
        stdin, stdout, stderr = client.exec_command(shlex.join(args), timeout=600)
        channel = stdout.channel
        threading.Thread(target=_drain,args=(stderr,),daemon=True).start()
        expected = ['installing','verifying']; stages = 0; result = None
        while True:
            line = stdout.readline(MAX_LINE + 1)
            if not line: break
            if len(line) > MAX_LINE: fail('E_DEVICE_CHANNEL')
            try: data = json.loads(line)
            except Exception: fail('E_DEVICE_CHANNEL')
            if not isinstance(data,dict): fail('E_DEVICE_CHANNEL')
            if 'stage' in data:
                if stages >= len(expected) or data['stage'] != expected[stages] or result is not None: fail('E_DEVICE_CHANNEL')
                emit({'stage':data['stage']})
                if acknowledge() != 'OK': fail('E_TASK_PERSIST')
                stdin.write('OK\n'); stdin.flush(); stages += 1
            elif 'result' in data:
                if stages != 2 or result is not None or not isinstance(data['result'],dict): fail('E_DEVICE_CHANNEL')
                value = data['result']
                if value.get('receivedSha256') != sha256 or value.get('installedBundleName') != bundle or value.get('installedVersionCode') != version_code or value.get('installedVersionName') != version_name: fail('E_INSTALL_VERIFY')
                result = {'receivedSha256':sha256,'installedBundleName':bundle,'installedVersionCode':version_code,'installedVersionName':version_name}
            elif 'errorCode' in data:
                code = data['errorCode']; fail(code if code in SAFE_CODES else 'E_DEVICE_CHANNEL')
            else: fail('E_DEVICE_CHANNEL')
        if channel.recv_exit_status() != 0 or result is None: fail('E_DEVICE_CHANNEL')
        return result
    except BridgeError: raise
    except Exception: fail('E_DEVICE_CHANNEL')
    finally:
        if stdin is not None:
            try: stdin.close()
            except Exception: pass
        if channel is not None:
            try: channel.close()
            except Exception: pass
        if sftp is not None:
            if created:
                for remote in (remote_hap,helper):
                    try: sftp.remove(remote)
                    except Exception: pass
                try: sftp.rmdir(directory)
                except Exception: pass
            try: sftp.close()
            except Exception: pass
        if client is not None:
            try: client.close()
            except Exception: pass


def main(argv=None):
    parser=argparse.ArgumentParser(description='Install one verified HAP through the configured SSH node')
    parser.add_argument('--hap',required=True); parser.add_argument('--bundle',required=True)
    parser.add_argument('--version-code',type=int,required=True); parser.add_argument('--version-name',required=True)
    parser.add_argument('--sha256',required=True); parser.add_argument('--require-ack',action='store_true',required=True)
    parser.add_argument('--target',default=REMOTE_TARGET); parser.add_argument('--phone-hap'); parser.add_argument('--phone-bytes',type=int)
    args=parser.parse_args(argv)
    try:
        result=install(args.hap,sha256=args.sha256,bundle=args.bundle,version_code=args.version_code,
                       version_name=args.version_name,emit=lambda item:print(json.dumps(item),flush=True),
                       acknowledge=lambda:sys.stdin.readline().strip(),phone_hap_path=args.phone_hap,
                       phone_size_bytes=args.phone_bytes,target=args.target)
        print(json.dumps({'result':result}),flush=True); return 0
    except BridgeError as error:
        print(json.dumps({'errorCode':error.code}),flush=True); return 1
    except Exception:
        print(json.dumps({'errorCode':'E_DEVICE_CHANNEL'}),flush=True); return 1


if __name__ == '__main__': raise SystemExit(main())
