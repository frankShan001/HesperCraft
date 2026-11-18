import hashlib
import io
import json
from pathlib import Path
import shlex
import tempfile
import unittest
from unittest.mock import patch
from harmony_delivery import ssh_install as subject


class FakeSFTP:
    def __init__(self,root): self.root=Path(root); self.writes=[]; self.closed=False
    def path(self,p): return self.root/p.lstrip('/')
    def mkdir(self,p,mode): self.path(p).mkdir(mode=mode,parents=True)
    def chmod(self,p,mode): self.path(p).chmod(mode)
    def open(self,p,mode): self.writes.append(p); return self.path(p).open('xb')
    def remove(self,p): self.path(p).unlink()
    def rmdir(self,p): self.path(p).rmdir()
    def close(self): self.closed=True
class InStream:
    def __init__(self): self.text=''; self.closed=False
    def write(self,value): self.text+=value
    def flush(self): pass
    def close(self): self.closed=True
class Channel:
    def __init__(self,code): self.code=code; self.closed=False
    def recv_exit_status(self): return self.code
    def close(self): self.closed=True
class OutStream:
    def __init__(self,records,stdin,code):self.records=iter(records);self.stdin=stdin;self.channel=Channel(code);self.count=0
    def readline(self,limit):
        self.count+=1
        if self.count==2: assert self.stdin.text=='OK\n'
        if self.count==3: assert self.stdin.text=='OK\nOK\n'
        return next(self.records,'')
class Client:
    def __init__(self,sftp,records,code=0):self.sftp=sftp;self.input=InStream();self.records=records;self.code=code;self.command=None;self.closed=False
    def open_sftp(self): return self.sftp
    def exec_command(self,command,timeout):
        self.command=command;self.timeout=timeout
        return self.input,OutStream(self.records,self.input,self.code),io.BytesIO(b'private-stderr-never-emit')
    def close(self): self.closed=True

class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name);self.sftp=FakeSFTP(self.root)
        self.hap=self.root/'input-signed.hap';self.hap.write_bytes(b'signed fake hap');self.sha=hashlib.sha256(self.hap.read_bytes()).hexdigest()
        self.bundle='com.example.app';self.result={'receivedSha256':self.sha,'installedBundleName':self.bundle,'installedVersionCode':2,'installedVersionName':'1.0.2'}
        self.lines=[json.dumps({'stage':'installing','evidence':{'private':'hidden'}})+'\n',json.dumps({'stage':'verifying'})+'\n',json.dumps({'result':self.result})+'\n']
        self.client=Client(self.sftp,self.lines);self.events=[];self.acknowledgements=[]
    def run_install(self,**overrides):
        args={'sha256':self.sha,'bundle':self.bundle,'version_code':2,'version_name':'1.0.2','emit':self.events.append,'acknowledge':self.ack,'connector':lambda:self.client};args.update(overrides)
        return subject.install(self.hap,**args)
    def ack(self): self.acknowledgements.append(self.events[-1]['stage']);return 'OK'
    def test_two_stage_ack_and_verified_result_cleanup(self):
        result=self.run_install();self.assertEqual(result,self.result)
        self.assertEqual(self.events,[{'stage':'installing'},{'stage':'verifying'}]);self.assertEqual(self.acknowledgements,['installing','verifying'])
        argv=shlex.split(self.client.command);self.assertIn('--require-ack',argv);self.assertEqual(argv[argv.index('--target')+1],subject.REMOTE_TARGET);self.assertEqual(argv[argv.index('--connect-target')+1],subject.REMOTE_TARGET);self.assertEqual(argv[argv.index('--sha256')+1],self.sha)
        self.assertEqual(argv[argv.index('--hdc')+1],subject.REMOTE_HDC);self.assertNotIn('private-stderr-never-emit',str(self.events));self.assertTrue(self.client.closed)
        parent=self.sftp.path(subject.REMOTE_PARENT);self.assertEqual(list(parent.iterdir()),[])
    def test_phone_local_mode_uploads_only_helper_and_passes_fixed_path(self):
        phone='./data/storage/el2/base/haps/entry/files/install-packages/'+'a'*64+'.hap'
        self.assertEqual(self.run_install(phone_hap_path=phone,phone_size_bytes=self.hap.stat().st_size),self.result)
        argv=shlex.split(self.client.command)
        self.assertEqual(argv[argv.index('--phone-hap')+1],phone)
        self.assertEqual(int(argv[argv.index('--phone-bytes')+1]),self.hap.stat().st_size)
        self.assertNotIn('--hap',argv)
        self.assertEqual(len(self.sftp.writes),1)
    def test_phone_local_mode_rejects_bad_size_or_path_before_remote_execution(self):
        phone='./data/storage/el2/base/haps/entry/files/install-packages/'+'a'*64+'.hap'
        with self.assertRaisesRegex(subject.BridgeError,'E_INSTALL_ARTIFACT'):
            self.run_install(phone_hap_path=phone,phone_size_bytes=self.hap.stat().st_size+1)
        self.assertIsNone(self.client.command)
        with self.assertRaisesRegex(subject.BridgeError,'E_INSTALL_ARTIFACT'):
            self.run_install(phone_hap_path='/data/local/tmp/other.hap',phone_size_bytes=self.hap.stat().st_size)
        self.assertIsNone(self.client.command)
        with self.assertRaisesRegex(subject.BridgeError,'E_INSTALL_ARTIFACT'):
            self.run_install(phone_hap_path='./data/storage/el2/base/files/install-packages/'+'a'*64+'.hap',phone_size_bytes=self.hap.stat().st_size)
        self.assertIsNone(self.client.command)
    def test_hash_mismatch_fails_before_remote_execution(self):
        with self.assertRaisesRegex(subject.BridgeError,'E_DEVICE_HASH'): self.run_install(sha256='0'*64)
        self.assertIsNone(self.client.command);self.assertTrue(self.client.closed)
    def test_no_ack_stops_at_installation(self):
        with self.assertRaisesRegex(subject.BridgeError,'E_TASK_PERSIST'):self.run_install(acknowledge=lambda:'NO')
        self.assertEqual(self.client.input.text,'');self.assertEqual(self.events,[{'stage':'installing'}])
    def test_wrong_version_and_broken_channel_fail_closed(self):
        bad=dict(self.result,installedVersionCode=3);self.client.records=self.lines[:2]+[json.dumps({'result':bad})+'\n']
        with self.assertRaisesRegex(subject.BridgeError,'E_INSTALL_VERIFY'):self.run_install()
        self.client=Client(self.sftp,[json.dumps({'stage':'installing'})+'\n'],code=1)
        with self.assertRaisesRegex(subject.BridgeError,'E_DEVICE_CHANNEL'):self.run_install()
    def test_remote_errors_sanitized_and_unknown_rejected(self):
        self.client.records=[json.dumps({'errorCode':'E_DEVICE_COMMAND','message':'private-data'})+'\n']
        with self.assertRaisesRegex(subject.BridgeError,'E_DEVICE_CHANNEL') as error:self.run_install()
        self.assertNotIn('private-data',str(error.exception))
        self.client=Client(self.sftp,[json.dumps({'stage':'verifying'})+'\n'])
        with self.assertRaisesRegex(subject.BridgeError,'E_DEVICE_CHANNEL'):self.run_install()
        self.client=Client(self.sftp,[json.dumps({'errorCode':'E_DEVICE_OFFLINE'})+'\n'])
        with self.assertRaisesRegex(subject.BridgeError,'E_DEVICE_OFFLINE'):self.run_install()

if __name__=='__main__':unittest.main()
