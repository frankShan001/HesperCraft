import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import unittest

ROOT=Path(__file__).resolve().parents[4]
SCRIPT=ROOT/'src/public/control-plane/scripts/fresh-relay.py'
PAIRING=ROOT/'src/public/relay/scripts/pairing.py'
spec=importlib.util.spec_from_file_location('fresh_relay',SCRIPT)
fresh=importlib.util.module_from_spec(spec);spec.loader.exec_module(fresh)


@unittest.skipUnless(sys.platform=='linux','Linux isolated relay verification')
class FreshRelayTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='fresh-relay-test-')
        self.addCleanup(self.tmp.cleanup)
        self.private=Path(self.tmp.name)/'private'

    def test_new_identity_idempotent_validation_and_conflict(self):
        trust,proxy,profile=fresh.generate(self.private,'127.0.0.1',19101,sys.executable,PAIRING)
        again=fresh.validate(self.private,'127.0.0.1',19101)
        self.assertEqual(again[0],trust);self.assertEqual(again[1],proxy)
        original=(self.private/'relay-state.json').read_bytes()
        with self.assertRaisesRegex(ValueError,'E_RELAY_EXISTS'):
            fresh.generate(self.private,'127.0.0.1',19101,sys.executable,PAIRING)
        self.assertEqual((self.private/'relay-state.json').read_bytes(),original)
        with self.assertRaisesRegex(ValueError,'E_RELAY_MATERIAL'):fresh.validate(self.private,'127.0.0.1',19102)
        value=json.loads((self.private/'trust.json').read_text());value['serverCertSha256']='0'*64
        (self.private/'trust.json').write_text(json.dumps(value))
        with self.assertRaisesRegex(ValueError,'E_RELAY_MATERIAL'):fresh.validate(self.private,'127.0.0.1',19101)

    def test_real_tls_and_foreman_auth_with_public_node(self):
        node=os.environ.get('HARMONY_TEST_LINUX_NODE','')
        loader=Path('/lib64/ld-linux-x86-64.so.2')
        if not node or not loader.is_file():self.skipTest('Linux Node fixture not supplied')
        def freeport():
            with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]
        port,proxyport=freeport(),freeport()
        trust,_,profile=fresh.generate(self.private,'127.0.0.1',port,sys.executable,PAIRING)
        env={'PATH':'/usr/bin:/bin','HOME':'/nonexistent','REG_HOST':'127.0.0.1',
             'REG_PORT':str(port),'PROXY_PORT':str(proxyport),'TLS_CERT_FILE':str(self.private/'server-cert.pem'),
             'TLS_KEY_FILE':str(self.private/'server-key.pem'),'RELAY_STATE_FILE':str(self.private/'relay-state.json')}
        log=Path(self.tmp.name)/'relay-events.log'
        events=log.open('w+')
        process=subprocess.Popen([str(loader),node,str(ROOT/'src/public/relay/src/server.js')],env=env,
                                 stdout=events,stderr=subprocess.DEVNULL)
        try:
            deadline=time.monotonic()+15
            while True:
                if process.poll() is not None:self.fail('E_RELAY_START')
                try:raw=socket.create_connection(('127.0.0.1',port),timeout=1);break
                except OSError:
                    if time.monotonic()>deadline:self.fail('E_RELAY_TIMEOUT')
                    time.sleep(.1)
            context=ssl.create_default_context(cadata=trust['ca'])
            with context.wrap_socket(raw,server_hostname=trust['serverName']) as wire:
                wire.settimeout(8)
                self.assertEqual(hashlib.sha256(wire.getpeercert(binary_form=True)).hexdigest(),trust['serverCertSha256'])
                wire.sendall(('AUTH '+json.dumps({'version':2,'credentialId':profile['credentialId'],'token':profile['token']})+'\n').encode())
                self.assertIn(b'AUTH_OK ',wire.recv(8192))
            # Start the real Foreman with the CLI adapter selected but no account or active profile.
            # This verifies process startup and authenticated transport, not a real AI call.
            work=Path(self.tmp.name)
            foreman_env={'PATH':'/usr/bin:/bin','HOME':str(work),'FACTORY_PAIRING_FILE':str(self.private/'foreman-pairing.json'),
                'FACTORY_TASK_DIR':str(work/'tasks'),'FACTORY_ENV_FILE':str(work/'absent.env'),
                'AI_PROVIDER':'cli','AI_EXECUTABLE':node,'AI_ARGS_JSON':json.dumps([str(ROOT/'src/public/control-plane/scripts/ai-cloud-client.cjs')]),
                'AI_INPUT_MODE':'stdin'}
            foreman=subprocess.Popen([str(loader),node,str(ROOT/'src/public/foreman/src/index.js')],env=foreman_env,
                                     stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                deadline=time.monotonic()+12
                while time.monotonic()<deadline:
                    events.flush()
                    if log.read_text().count('RELAY_AUTH_FOREMAN')>=2:break
                    if foreman.poll() is not None:self.fail('E_FOREMAN_START')
                    time.sleep(.1)
                else:self.fail('E_FOREMAN_AUTH')
                self.assertIsNone(foreman.poll())
            finally:foreman.terminate();foreman.wait(timeout=10)
        finally:
            process.terminate();process.wait(timeout=10);events.close()


if __name__=='__main__':unittest.main()
