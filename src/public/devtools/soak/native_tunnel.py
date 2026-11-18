"""Explicit emulator-only signed Courier and real Relay stream transfer test.

This replaces the authorized personal-lab test app on the selected emulator.
No production server, phone, private key download, or AI provider is used.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import socketserver
import subprocess
import sys
import threading
import time

from tests.integration.support import ROOT, Relay, Wire

# These are module-owned emulator fixtures, never production import aliases.
sys.path.insert(0, str(ROOT / 'src/public/courier/tests'))
from native_bootstrap_emulator import (BUNDLE, FILES_RELATIVE, build_signed,
    receive_public_key, signed_project, wait_for_debug_mount)
from tls_emulator_smoke import temporary_fixture
from ui_driver import Emulator
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from harmony_delivery.enroll_device import enroll, STATE


class FixedEmulator(Emulator):
    def __init__(self, hdc, target):
        self.hdc = hdc; self.target = target; self.rows = []
        if self.shell('param get const.product.model').strip() != 'emulator':
            raise RuntimeError('E_NOT_EMULATOR')


class RegistryFiles:
    """Filesystem SFTP test adapter restricted to the isolated Relay state.

    Management SSH is a fixture here. The public-key collection, sealed envelope
    delivery, application import and subsequent TLS AUTH all use the real device.
    """
    def __init__(self, directory): self.directory = directory
    def path(self, name):
        if not name.startswith(STATE) or '/' in name[len(STATE):]:
            raise RuntimeError('E_NATIVE_REGISTRY_FIXTURE_PATH')
        return self.directory / ('relay-state.json' + name[len(STATE):])
    def lstat(self, name): return self.path(name).lstat()
    def open(self, name, mode): return self.path(name).open('x+b' if mode == 'wx' else mode)
    def chmod(self, name, mode): self.path(name).chmod(mode)
    def posix_rename(self, source, target): os.replace(self.path(source), self.path(target))
    def remove(self, name): self.path(name).unlink()
    def close(self): pass


class RegistryClient:
    def __init__(self, directory): self.directory = directory
    def open_sftp(self): return RegistryFiles(self.directory)
    def close(self): pass


def hdc(hdc_path, arguments, timeout=30):
    result = subprocess.run([hdc_path, *arguments], capture_output=True,
        text=True, encoding='utf-8', errors='replace', timeout=timeout)
    if result.returncode or '[Fail]' in result.stdout or '[Fail]' in result.stderr:
        raise RuntimeError('E_NATIVE_HDC')
    return result.stdout


def digest(device, path):
    value = device.shell('sha256sum ' + path)
    match = re.match(r'\s*([a-fA-F0-9]{64})\s', value)
    if not match: raise RuntimeError('E_NATIVE_SHA')
    return match.group(1).lower()


class EchoServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class EchoHandler(socketserver.BaseRequestHandler):
    def handle(self):
        digest = hashlib.sha256(); total = 0
        while True:
            data = self.request.recv(32768)
            if not data: break
            if not total and data.startswith(b'COURIER_FIXTURE_CLOSE_STREAM\n'):
                self.server.forcedCloses += 1
                return
            digest.update(data); total += len(data)
            self.request.sendall(data)
            self.server.observedBytes = total
            self.server.observedSha = digest.hexdigest()


def echo_transfer(relay, device, hdc_path, amount, verify_close=False, rate_kib=192):
    if 'tcp:50001 ' in device.run('fport','ls'):
        raise RuntimeError('E_NATIVE_FIXTURE_PORT_BUSY')
    # This explicitly simulates the device-local stream service through a reverse
    # mapping. It tests native socket/TLS framing, not HDCD's authentication RPC.
    server = EchoServer(('127.0.0.1',0),EchoHandler)
    server.observedBytes = 0; server.observedSha = None
    server.forcedCloses = 0
    threading.Thread(target=server.serve_forever,daemon=True).start()
    port = server.server_address[1]
    mapping = f'tcp:50001 tcp:{port}'
    peer = None
    try:
        device.run('rport','tcp:50001',f'tcp:{port}')
        # HDC may acknowledge the forwarding request before its device listener
        # is bound. Verify readiness rather than racing OPEN against setup.
        deadline=time.monotonic()+8
        while time.monotonic()<deadline:
            rows=device.shell('cat /proc/net/tcp /proc/net/tcp6').splitlines()
            if any(len(row.split())>3 and row.split()[1].upper().endswith(':C351')
                   and row.split()[3]=='0A' for row in rows):break
            time.sleep(.1)
        else:raise RuntimeError('E_NATIVE_FIXTURE_NOT_LISTENING')
        peer = socket.create_connection(('127.0.0.1',relay.proxy_port),timeout=15)
        peer.settimeout(20)
        raw = os.urandom(amount); expected = hashlib.sha256(raw).hexdigest()
        sender_errors = []
        def send():
            try:
                for offset in range(0,amount,24*1024):
                    peer.sendall(raw[offset:offset+24*1024])
                    time.sleep(min(24*1024,amount-offset)/(rate_kib*1024))
            except Exception: sender_errors.append('E_NATIVE_SEND')
        sender = threading.Thread(target=send,daemon=True)
        beginning=time.monotonic();sender.start();received=0;actual=hashlib.sha256()
        while received < amount:
            data=peer.recv(min(32768,amount-received))
            if not data:
                failure=RuntimeError('E_NATIVE_STREAM_CLOSED')
                failure.observations={'receivedBytes':received,'echoReceivedBytes':server.observedBytes,
                    'endpointForcedCloses':server.forcedCloses,'senderErrorCount':len(sender_errors)}
                if verify_close:
                    failure.observations['newSessionRecoveredAfterClose']=False
                    deadline=time.monotonic()+10
                    while time.monotonic()<deadline:
                        try:
                            with socket.create_connection(('127.0.0.1',relay.proxy_port),timeout=2) as recovery:
                                recovery.settimeout(2);sample=os.urandom(16384)
                                recovery.sendall(sample);returned=b''
                                while len(returned)<len(sample):
                                    part=recovery.recv(len(sample)-len(returned))
                                    if not part:break
                                    returned+=part
                                if returned==sample:
                                    failure.observations['newSessionRecoveredAfterClose']=True
                                    break
                        except Exception:pass
                        time.sleep(.25)
                raise failure
            actual.update(data);received+=len(data)
        sender.join(timeout=10)
        if sender.is_alive() or sender_errors or actual.hexdigest()!=expected or \
                server.observedBytes!=amount or server.observedSha!=expected:
            raise RuntimeError('E_NATIVE_ROUNDTRIP_SHA')
        close_verified = False
        if verify_close:
            peer.close();peer=None
            with socket.create_connection(('127.0.0.1',relay.proxy_port),timeout=10) as dropped:
                dropped.settimeout(5)
                dropped.sendall(b'COURIER_FIXTURE_CLOSE_STREAM\n')
                if dropped.recv(1) != b'': raise RuntimeError('E_NATIVE_ENDPOINT_CLOSE')
            if server.forcedCloses != 1: raise RuntimeError('E_NATIVE_ENDPOINT_CLOSE')
            with socket.create_connection(('127.0.0.1',relay.proxy_port),timeout=10) as restored:
                restored.settimeout(10)
                sample=os.urandom(24576);restored.sendall(sample);returned=b''
                while len(returned)<len(sample):
                    part=restored.recv(len(sample)-len(returned))
                    if not part:raise RuntimeError('E_NATIVE_ENDPOINT_RECOVERY')
                    returned+=part
                if returned!=sample:raise RuntimeError('E_NATIVE_ENDPOINT_RECOVERY')
            close_verified = True
        return {'status':'passed','device':'emulator','bytesEachWay':amount,
            'blocks':(amount+24*1024-1)//(24*1024),'blockBytes':24*1024,
            'fullHashesMatched':True,'deviceLocalEndpoint':'reverse_mapped_echo_fixture',
            'realHdcdProtocolTested':False,'appTunnelAliveAfterTransfer':True,
            'endpointCloseAndNewSessionVerified':close_verified,
            'senderRateKiBPerSecond':rate_kib,
            'transferSeconds':round(time.monotonic()-beginning,3),'productionPhoneTested':False}
    finally:
        if peer: peer.close()
        server.shutdown();server.server_close()
        try: device.run('fport','rm',*mapping.split())
        except Exception: pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hdc', required=True)
    parser.add_argument('--target', required=True)
    parser.add_argument('--replace-lab-app', required=True, action='store_true')
    parser.add_argument('--bytes', type=int, default=2*1024*1024)
    parser.add_argument('--rate-kib',type=int,default=192,
                        help='Echo fixture payload rate; default 192 KiB/s, overload can trigger bounded queues')
    parser.add_argument('--loopback-echo-fixture',action='store_true',
                        help='Use an explicit simulated loopback stream service instead of HDCD RPC')
    parser.add_argument('--verify-endpoint-close',action='store_true')
    parser.add_argument('--enroll-via-local-hdc',action='store_true',
                        help='Exercise production local HDC enrollment with a Registry filesystem adapter')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    if not output.is_relative_to((ROOT/'local').resolve()) or not 1024*1024 < args.bytes <= 8*1024*1024 or \
            not 16<=args.rate_kib<=8192 or (args.verify_endpoint_close and not args.loopback_echo_fixture):
        raise RuntimeError('E_NATIVE_CONFIG')
    output.mkdir(parents=True, exist_ok=True)
    device = FixedEmulator(args.hdc, args.target)
    phone = '/data/local/tmp/courier-bulk-' + secrets.token_hex(10)
    installed = False; mapping = None; proxy_target = None
    started = time.monotonic()
    with temporary_fixture() as directory, Relay(event_log_path=output/'relay-events.log') as relay:
        try:
            trust = {**relay.trust, 'host':'127.0.0.1', 'port':relay.reg_port}
            hap = build_signed(signed_project(directory, trust))
            fixture_hap_sha = hashlib.sha256(hap.read_bytes()).hexdigest()
            if 'success' not in device.run('install','-r',str(hap)).lower():
                raise RuntimeError('E_NATIVE_INSTALL')
            installed = True
            device.run('rport', f'tcp:{relay.reg_port}', f'tcp:{relay.reg_port}')
            mapping = f'tcp:{relay.reg_port} tcp:{relay.reg_port}'
            device.shell(f'aa start -b {BUNDLE} -a EntryAbility')
            wait_for_debug_mount(device)
            public_der, public_key = receive_public_key(device, directory)
            if args.enroll_via_local_hdc:
                def local_runner(arguments):
                    if 'recv' in arguments and any('private' in value or 'key.der' in value and 'public' not in value for value in arguments):
                        raise RuntimeError('E_NATIVE_PRIVATE_KEY_DOWNLOAD')
                    return subprocess.run(arguments,capture_output=True,text=True,encoding='utf-8',
                                          errors='replace',timeout=45)
                initialized=enroll(args.hdc,device.target,bundle=BUNDLE,
                    connector=lambda:RegistryClient(relay.directory),runner=local_runner)
                if initialized.get('status')!='envelope_delivered':raise RuntimeError('E_NATIVE_ENROLL')
                state=json.loads((relay.directory/'relay-state.json').read_text(encoding='utf-8'))
                if any('token' in value for value in state['credentials']):raise RuntimeError('E_NATIVE_RAW_CREDENTIAL')
            else:
                with Wire(relay) as enrollment:
                    credential = enrollment.pair(relay.invite())
                plaintext = json.dumps(credential,separators=(',',':')).encode('ascii')
                encrypted = public_key.encrypt(plaintext,padding.OAEP(
                    mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=None))
                envelope = directory/'factory-bootstrap-envelope.json'
                envelope.write_text(json.dumps({'version':1,'keyId':hashlib.sha256(public_der).hexdigest(),
                    'ciphertext':base64.b64encode(encrypted).decode('ascii')}),encoding='utf-8')
                device.run('file','send','-b',BUNDLE,str(envelope),FILES_RELATIVE+'factory-bootstrap-envelope.json')
            device.click('nav-connection')
            device.wait(device.contains('设备通道已连接'),timeout=25)
            if args.loopback_echo_fixture:
                result=echo_transfer(relay,device,args.hdc,args.bytes,args.verify_endpoint_close,args.rate_kib)
                result['initialization']='local_hdc_with_registry_filesystem_fixture' if args.enroll_via_local_hdc else 'temporary_invitation_fixture'
                result['privateKeyDownloaded']=False
                result['fixtureHapSha256']=fixture_hap_sha
                result['totalSeconds']=round(time.monotonic()-started,3)
                (output/'result.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
                print(json.dumps(result),flush=True)
                return
            proxy_target = f'127.0.0.1:{relay.proxy_port}'
            for attempt in range(20):
                try:
                    hdc(args.hdc,['tconn',proxy_target],timeout=10)
                    value=hdc(args.hdc,['-t',proxy_target,'shell','echo','NATIVE_TUNNEL_READY'],timeout=10)
                    if 'NATIVE_TUNNEL_READY' in value: break
                except RuntimeError: pass
                time.sleep(.5)
            else: raise RuntimeError('E_NATIVE_TUNNEL_AUTH')
            tunnel = FixedEmulator(args.hdc,proxy_target)
            tunnel.shell('mkdir ' + phone)
            raw = os.urandom(args.bytes); expected = hashlib.sha256(raw).hexdigest()
            transfer_start = time.monotonic(); blocks = 0
            for offset in range(0,len(raw),24*1024):
                data = raw[offset:offset+24*1024]
                local = directory/'part.bin';local.write_bytes(data)
                remote = phone+'/part-%06d'%blocks
                tunnel.run('file','send',str(local),remote)
                if digest(tunnel,remote) != hashlib.sha256(data).hexdigest():
                    raise RuntimeError('E_NATIVE_BLOCK_SHA')
                blocks += 1
            combined = phone+'/combined.bin'
            tunnel.shell('cat '+phone+'/part-* > '+combined)
            if digest(tunnel,combined) != expected: raise RuntimeError('E_NATIVE_FULL_SHA')
            received = directory/'received.bin'
            tunnel.run('file','recv',combined,str(received))
            if received.stat().st_size != args.bytes or hashlib.sha256(received.read_bytes()).hexdigest()!=expected:
                raise RuntimeError('E_NATIVE_ROUNDTRIP_SHA')
            if 'NATIVE_TUNNEL_STILL_READY' not in tunnel.shell('echo NATIVE_TUNNEL_STILL_READY'):
                raise RuntimeError('E_NATIVE_TUNNEL_LOST')
            result = {'status':'passed','device':'emulator','bytesEachWay':args.bytes,
                'blocks':blocks,'blockBytes':24*1024,'blockHashesMatched':True,'fullHashesMatched':True,
                'appTunnelAliveAfterTransfer':True,'transferSeconds':round(time.monotonic()-transfer_start,3),
                'totalSeconds':round(time.monotonic()-started,3),'productionPhoneTested':False}
            (output/'result.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
            print(json.dumps(result),flush=True)
        except Exception as error:
            codes=[]
            try:
                codes=sorted(set(code for row in device.layout()
                    for code in re.findall(r'E_[A-Z0-9_]+',row.get('text',''))))
            except Exception:pass
            try:
                pid=device.shell('pidof '+BUNDLE).strip()
                if re.fullmatch(r'[0-9]+',pid):
                    log=device.shell('hilog -x -T HDC_TUNNEL -P '+pid)
                    codes=sorted(set(codes+re.findall(r'E_[A-Z0-9_]{1,64}',log)))
            except Exception:pass
            code=str(error)
            failure={'status':'failed','code':code if re.fullmatch(r'E_[A-Z0-9_]+',code) else 'E_NATIVE_TUNNEL_TEST',
                'courierIssueCodes':codes,'observations':getattr(error,'observations',{}),
                'senderRateKiBPerSecond':args.rate_kib,
                'fixtureHapSha256':locals().get('fixture_hap_sha'),
                'totalSeconds':round(time.monotonic()-started,3),'productionPhoneTested':False}
            (output/'failure.json').write_text(json.dumps(failure,indent=2)+'\n',encoding='utf-8')
            print(json.dumps(failure),flush=True)
            raise
        finally:
            try: device.shell('rm -r '+phone)
            except Exception: pass
            if proxy_target:
                try: hdc(args.hdc,['tconn',proxy_target,'-remove'])
                except Exception: pass
            if mapping:
                try: device.run('fport','rm',*mapping.split())
                except Exception: pass
            if installed:
                try: device.run('uninstall',BUNDLE)
                except Exception: pass


if __name__=='__main__':
    try: main()
    except Exception as error:
        code=str(error)
        print(code if re.fullmatch(r'E_[A-Z0-9_]+',code) else 'E_NATIVE_TUNNEL_TEST',file=sys.stderr)
        raise SystemExit(1)
