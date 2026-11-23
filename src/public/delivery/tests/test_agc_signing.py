import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
import subprocess
import sys
import stat
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from datetime import datetime, timedelta, timezone

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.x509.oid import NameOID

from harmony_delivery.signing.agc import prepare, recover, check_config, _find_device, _registered_device, _shared_certificate, _copy_material
from harmony_delivery.signing.agc_crypto import _COMPONENT, material_key, encrypt_password, decrypt_password, ensure_material, identity_lock, new_key_and_csr, bind_certificate, normalize_certificate
from harmony_delivery.signing.agc_http import AGCClient, AGCError
from harmony_delivery.signing.agc_cli import _read_config, _can_retry, _device_allowed
from harmony_delivery.environment import inspect_environment


def tlv(tag, value):
    size=len(value); length=bytes([size]) if size<128 else bytes([0x80|((size.bit_length()+7)//8)])+size.to_bytes((size.bit_length()+7)//8,'big')
    return bytes([tag])+length+value


def cms(payload):
    signed=tlv(6,bytes.fromhex('2a864886f70d010702'));data=tlv(6,bytes.fromhex('2a864886f70d010701'))
    inner=tlv(0x30,data+tlv(0xa0,tlv(4,payload)));algorithm=tlv(0x30,tlv(6,bytes.fromhex('608648016503040201')))
    signer=tlv(0x30,tlv(2,b'\x01')+tlv(0x30,tlv(0x30,b'')+tlv(2,b'\x01'))+algorithm+algorithm+tlv(4,b'\x01'))
    return tlv(0x30,signed+tlv(0xa0,tlv(0x30,tlv(2,b'\x01')+tlv(0x31,algorithm)+inner+tlv(0x31,signer))))


def make_material(config):
    root=config/'material'; a=bytes(range(16)); b=bytes(range(16,32)); c=bytes(range(32,48));salt=b'fixture-salt'
    for name,value in [('fd/a/x',a),('fd/b/x',b),('fd/c/x',c),('ac/x',salt)]:
        item=root/name;item.parent.mkdir(parents=True,exist_ok=True);item.write_bytes(value)
    merged=bytes(w^x^y^z for w,x,y,z in zip(a,b,c,_COMPONENT))
    derived=hashlib.pbkdf2_hmac('sha256',merged.decode('utf-8',errors='replace').encode(),salt,10000,16)
    nonce=b'1'*12; cipher=AESGCM(derived).encrypt(nonce,b'fixture-key-1234',None)
    item=root/'ce'/'x';item.parent.mkdir();item.write_bytes(len(cipher).to_bytes(4,'big')+nonce+cipher)


class FakeAGC:
    def __init__(self,bundle,udid): self.bundle=bundle;self.udid=udid;self.calls=[];self.cert=None;self.cert_name=None;self.timeout_app=False;self.fail_stage=None
    def projects(self): return {'projectList':[{'projectId':'project-1','name':'专用项目'}]}
    def devices(self,*,page=1,limit=100): return {'deviceList':[{'id':'device-1','udid':self.udid}],'totalCount':1}
    def certificates(self): return {'certList':[{'id':'cert-1','certName':self.cert_name,'certType':1,'certDownloadUrl':'https://fixture/cert'}] if self.cert else []}
    def profiles(self,_app_id): return {'provisionList':[]}
    def app_ids(self,bundle): self.calls.append('lookup');return {'appids':[]}
    def create_app(self,*args):
        self.calls.append('app')
        if self.timeout_app: raise AGCError('E_AGC_UNCERTAIN')
        return {'appId':'12346' if self.bundle.endswith('fedcba9876543210') else '12345'}
    def create_certificate(self,name,csr):
        self.calls.append('cert')
        self.cert_name=name
        if self.fail_stage=='cert': raise AGCError('E_AGC_UNCERTAIN')
        request=x509.load_pem_x509_csr(csr.encode('ascii'));key=ec.generate_private_key(ec.SECP256R1());now=datetime.now(timezone.utc)
        cert=(x509.CertificateBuilder().subject_name(request.subject).issuer_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'fixture CA')]))
            .public_key(request.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=1))
            .not_valid_after(now+timedelta(days=1)).sign(key,hashes.SHA256()))
        self.cert=cert.public_bytes(serialization.Encoding.PEM)
        return {'certInfo':{'id':'cert-1','certDownloadUrl':'https://fixture/cert'}}
    def create_profile(self,*args):
        self.calls.append('profile')
        if self.fail_stage=='profile': raise AGCError('E_AGC_UNCERTAIN')
        return {'provisionInfo':{'id':'profile-1','provisionDownloadUrl':'https://fixture/profile'}}
    def download(self,url):
        if url.endswith('/cert'): return self.cert
        now=int(datetime.now(timezone.utc).timestamp())
        return cms(json.dumps({'type':'debug','validity':{'not-before':now-60,'not-after':now+3600},
            'bundle-info':{'bundle-name':self.bundle,'development-certificate':self.cert.decode()},
            'debug-info':{'device-ids':[self.udid]},'acls':{'allowed-acls':[]}}).encode())


class AGCSigningTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name); self.workspace=self.root/'local'/'workspaces';self.apps=self.workspace/'apps';self.apps.mkdir(parents=True)
        self.app_id='app-0123456789abcdef';self.bundle='com.harmonyfactory.app.a0123456789abcdef';self.project=self.apps/self.app_id
        (self.project/'AppScope').mkdir(parents=True)
        (self.project/'entry'/'src'/'main').mkdir(parents=True)
        (self.project/'entry'/'src'/'main'/'module.json5').write_text('{"module":{}}',encoding='utf8')
        (self.project/'AppScope'/'app.json5').write_text('{"app":{}}',encoding='utf8')
        (self.project/'build-profile.json5').write_text('{"app":{"signingConfigs":[],"products":[{"name":"default"}]}}',encoding='utf8')
        (self.project/'app-definition.json').write_text(json.dumps({'version':1,'appId':self.app_id,'bundleName':self.bundle,'name':'计时器','createdAt':'2026-01-01T00:00:00Z'}),encoding='utf8')
        app=self.project/'AppScope'/'app.json5';value=json.loads(app.read_text(encoding='utf8'));value['app']['bundleName']=self.bundle;app.write_text(json.dumps(value),encoding='utf8')
        self.sdk=self.root/'sdk-home';(self.sdk/'tools/hvigor/bin').mkdir(parents=True);(self.sdk/'tools/hvigor/bin/hvigorw.js').write_text('fixture')
        sign=self.sdk/'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar';sign.parent.mkdir(parents=True);sign.write_text('fixture')
        self.private=self.root/'local'/'signing'/'agc';self.config=self.private/'crypto'
        if os.name=='nt':
            make_material(self.config)
            fixture_patch=patch('harmony_delivery.signing.agc.ensure_material',return_value=self.config)
            fixture_patch.start();self.addCleanup(fixture_patch.stop)
        elif sys.platform.startswith('linux') and 'microsoft' in os.uname().release.lower():
            def publish(source,target):
                if target.exists(): raise AGCError('E_SIGNING_MATERIAL_UNCERTAIN')
                os.rename(source,target)
            fixture_patch=patch('harmony_delivery.signing.agc_crypto._rename_noreplace',side_effect=publish)
            fixture_patch.start();self.addCleanup(fixture_patch.stop)
        self.udid='fixture-device-udid';self.client=FakeAGC(self.bundle,self.udid)
        self.args=dict(app_id=self.app_id,bundle_name=self.bundle,project_id='project-1',device_udid=self.udid,
            deveco_home=self.sdk,private_root=self.private,encryption_config_dir=self.config,workspace_root=self.workspace,
            client_id='fixture-client',client_secret='fixture-secret',client=self.client)

    def recovery(self):
        return recover(self.project,**{k:self.args[k] for k in ('app_id','bundle_name','project_id','device_udid','deveco_home','private_root','workspace_root','client_id')})

    def test_atomic_assignment_and_recovery(self):
        definition=self.project/'app-definition.json'; value=json.loads(definition.read_text(encoding='utf8')); value['bundleType']='atomicService'; definition.write_text(json.dumps(value),encoding='utf8')
        app=self.project/'AppScope'/'app.json5'; value=json.loads(app.read_text(encoding='utf8')); value['app']['bundleType']='atomicService'; app.write_text(json.dumps(value),encoding='utf8')
        module=self.project/'entry'/'src'/'main'/'module.json5'; module.write_text('{"module":{"installationFree":true}}',encoding='utf8')
        self.client.bundle='com.atomicservice.12345'
        original=self.client.create_app
        self.client.create_app=lambda *args, **kwargs: original(*args)
        args={**self.args,'bundle_type':'atomicService'}
        from harmony_delivery.signing import agc
        original_write=agc._write
        interrupted=[False]
        def interrupt(path, data, **kwargs):
            if path == app and not interrupted[0]:
                interrupted[0]=True
                raise OSError('simulated interruption')
            return original_write(path,data,**kwargs)
        with patch('harmony_delivery.signing.agc._write',side_effect=interrupt):
            with self.assertRaises(AGCError): prepare(self.project,**args)
        recovered=recover(self.project,**{k:args[k] for k in ('app_id','bundle_name','project_id','device_udid','deveco_home','private_root','workspace_root','client_id','bundle_type')})
        self.assertEqual(recovered['status'],'resumable')
        result=prepare(self.project,**args)
        self.assertEqual(result['bundleName'],'com.atomicservice.12345')
        self.assertEqual(json.loads(definition.read_text(encoding='utf8'))['bundleName'], result['bundleName'])
        self.assertEqual(json.loads(app.read_text(encoding='utf8'))['app']['bundleName'], result['bundleName'])
        self.assertEqual(prepare(self.project,**args)['bundleName'],result['bundleName'])
        self.assertEqual(self.client.calls.count('app'),1)
        self.assertEqual(recover(self.project,**{k:args[k] for k in ('app_id','bundle_name','project_id','device_udid','deveco_home','private_root','workspace_root','client_id','bundle_type')})['bundleName'],result['bundleName'])

    def test_recovery_fresh_completed_and_tampered(self):
        self.assertEqual(self.recovery()['status'],'fresh')
        prepare(self.project,**self.args)
        journal = self.private/self.app_id/'identity.json'
        journal_before = journal.read_bytes()
        calls=list(self.client.calls)
        self.assertEqual(self.recovery()['status'],'prepared')
        self.assertEqual(prepare(self.project,**self.args)['status'],'prepared')
        self.assertEqual(self.client.calls,calls)
        self.assertEqual(journal.read_bytes(), journal_before)
        from harmony_delivery.signing.managed_ledger import read
        record = read(self.private)['entries'][self.app_id]
        self.assertEqual(record['displayName'], '计时器')
        self.assertTrue(record['agcName'].startswith('HC-应用-'))
        self.assertTrue(record['profileName'].startswith('hc-'))
        self.assertEqual(record['source'], {'kind':'legacy'})
        (self.private/self.app_id/'key.p12').write_bytes(b'tampered')
        with self.assertRaises(AGCError): self.recovery()

    def test_new_namespace_and_invalid_source(self):
        from harmony_delivery.signing.agc import _expected_bundle
        own = 'com.hespercraft.generated.a' + self.app_id[4:]
        self.assertEqual(_expected_bundle(self.app_id, own, None), own)
        self.assertEqual(_expected_bundle(self.app_id, self.bundle, None), self.bundle)
        with self.assertRaises(AGCError):
            prepare(self.project, **{**self.args, 'source': {'kind':'external', 'repository':'http://example.org/repo'}})
        self.assertEqual(self.client.calls, [])

    def test_courier_management_name_and_original_display_name(self):
        from harmony_delivery.signing.managed_ledger import read
        with patch.object(self.client, 'create_app', wraps=self.client.create_app) as create_app:
            prepare(self.project, **{**self.args, 'source': {'kind':'courier'}})
        self.assertTrue(create_app.call_args.args[1].startswith('HC-Courier-计时器-'))
        record = read(self.private)['entries'][self.app_id]
        self.assertEqual(record['displayName'], '计时器')
        self.assertEqual(record['source'], {'kind':'courier'})

    def test_two_applications_share_certificate_but_not_profile(self):
        other_id='app-fedcba9876543210';other_bundle='com.harmonyfactory.app.afedcba9876543210'
        other=self.apps/other_id;shutil.copytree(self.project,other)
        definition=other/'app-definition.json';data=json.loads(definition.read_text(encoding='utf8'))
        data.update(appId=other_id,bundleName=other_bundle);definition.write_text(json.dumps(data),encoding='utf8')
        app_file=other/'AppScope/app.json5';app=json.loads(app_file.read_text(encoding='utf8'))
        app['app']['bundleName']=other_bundle;app_file.write_text(json.dumps(app),encoding='utf8')
        prepare(self.project,**self.args)
        self.client.bundle=other_bundle
        prepare(other,**{**self.args,'app_id':other_id,'bundle_name':other_bundle})
        first=self.private/self.app_id;second=self.private/other_id
        self.assertEqual((first/'key.p12').read_bytes(),(second/'key.p12').read_bytes())
        self.assertEqual((first/'certificate.cer').read_bytes(),(second/'certificate.cer').read_bytes())
        self.assertNotEqual((first/'profile.p7b').read_bytes(),(second/'profile.p7b').read_bytes())
        self.assertEqual(self.client.calls.count('cert'),1)
        self.assertEqual(self.client.calls.count('profile'),2)

    def test_different_client_does_not_reuse_shared_identity(self):
        other_id='app-fedcba9876543210';other_bundle='com.harmonyfactory.app.afedcba9876543210'
        other=self.apps/other_id;shutil.copytree(self.project,other)
        definition=other/'app-definition.json';data=json.loads(definition.read_text(encoding='utf8'))
        data.update(appId=other_id,bundleName=other_bundle);definition.write_text(json.dumps(data),encoding='utf8')
        app_file=other/'AppScope/app.json5';app=json.loads(app_file.read_text(encoding='utf8'))
        app['app']['bundleName']=other_bundle;app_file.write_text(json.dumps(app),encoding='utf8')
        prepare(self.project,**self.args)
        other_client=FakeAGC(other_bundle,self.udid)
        prepare(other,**{**self.args,'app_id':other_id,'bundle_name':other_bundle,'client_id':'other-client','client':other_client})
        self.assertNotEqual((self.private/self.app_id/'key.p12').read_bytes(),(self.private/other_id/'key.p12').read_bytes())
        self.assertEqual(other_client.calls.count('cert'),1)
        with self.assertRaises(AGCError): recover(self.project,**{**{k:self.args[k] for k in ('app_id','bundle_name','project_id','device_udid','deveco_home','private_root','workspace_root')},'client_id':'other-client'})

    def test_legacy_prepared_material_is_not_migrated(self):
        self.private.mkdir(parents=True,exist_ok=True,mode=0o700)
        if os.name!='nt': ensure_material(self.config,self.private)
        folder=self.private/self.app_id;folder.mkdir(mode=0o700)
        _copy_material(self.config,folder/'material')
        password='fixture-password-only';p12,csr=new_key_and_csr(password)
        (folder/'key.p12').write_bytes(p12);(folder/'request.csr').write_bytes(csr)
        if os.name!='nt':
            (folder/'key.p12').chmod(0o600);(folder/'request.csr').chmod(0o600)
        state={'version':1,'appId':self.app_id,'bundleName':self.bundle,'projectId':'project-1',
            'deviceId':'device-1','udidSha256':hashlib.sha256(self.udid.encode()).hexdigest(),
            'stage':'app_ready','remoteAppId':'legacy-app','password':encrypt_password(material_key(folder),password),
            'csrSha256':hashlib.sha256(csr).hexdigest(),'p12Sha256':hashlib.sha256(p12).hexdigest()}
        (folder/'identity.json').write_text(json.dumps(state))
        self.assertEqual(prepare(self.project,**self.args)['status'],'prepared')
        self.assertFalse((self.private/'shared-certificates').exists())
        final=json.loads((folder/'identity.json').read_text())
        self.assertNotIn('sharedClientHash',final)
        self.assertEqual(self.client.calls.count('cert'),1)

    def test_shared_certificate_rejection_does_not_reapply(self):
        other_id='app-fedcba9876543210';other_bundle='com.harmonyfactory.app.afedcba9876543210'
        other=self.apps/other_id;shutil.copytree(self.project,other)
        definition=other/'app-definition.json';data=json.loads(definition.read_text(encoding='utf8'))
        data.update(appId=other_id,bundleName=other_bundle);definition.write_text(json.dumps(data),encoding='utf8')
        app_file=other/'AppScope/app.json5';app=json.loads(app_file.read_text(encoding='utf8'))
        app['app']['bundleName']=other_bundle;app_file.write_text(json.dumps(app),encoding='utf8')
        def reject(name,csr): self.client.calls.append('cert');raise AGCError('E_AGC_REJECTED')
        self.client.create_certificate=reject
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_CERT_CREATE_REJECTED')
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        with self.assertRaises(AGCError) as error: prepare(other,**{**self.args,'app_id':other_id,'bundle_name':other_bundle})
        self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        self.assertEqual(self.client.calls.count('cert'),1)

    @unittest.skipUnless(os.name=='posix','requires POSIX directory fsync')
    def test_directory_fsync_failure_blocks_certificate_create_and_replay(self):
        from harmony_delivery.signing import agc
        original=os.fsync
        journal=self.private/'shared-certificates'/hashlib.sha256(self.args['client_id'].encode()).hexdigest()/'identity.json'
        def fail_pending(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode) and journal.exists():
                if json.loads(journal.read_text()).get('stage')=='cert_pending': raise OSError('fixture fsync failure')
            return original(fd)
        with patch.object(agc.os,'fsync',side_effect=fail_pending):
            with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_STORAGE')
        self.assertEqual(self.client.calls.count('cert'),0)
        key=journal.parent/'key.p12';before=key.read_bytes()
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        self.assertEqual(key.read_bytes(),before)
        self.assertEqual(self.client.calls.count('cert'),0)

    def shared_list(self):
        return {'certList':([{'id':'cert-1','certName':self.client.cert_name,'certType':1,
            'certDownloadUrl':'https://fixture/cert'}] if self.client.cert else [])}

    def test_removed_shared_certificate_stops_before_app_creation_and_preserves_material(self):
        self.private.mkdir(parents=True, exist_ok=True, mode=0o700)
        if os.name != 'nt':
            ensure_material(self.config, self.private)
        _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        folder=self.private/'shared-certificates'/hashlib.sha256(self.args['client_id'].encode()).hexdigest()
        before={p.relative_to(folder).as_posix():p.read_bytes() for p in folder.rglob('*') if p.is_file()}
        calls=list(self.client.calls);self.client.certificates=lambda:{'certList':[]}
        with self.assertRaises(AGCError) as error:prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_SHARED_CERT_MISSING')
        self.assertEqual(self.client.calls.count('app'),calls.count('app'))
        self.assertEqual(self.client.calls.count('cert'),calls.count('cert'))
        self.assertEqual({p.relative_to(folder).as_posix():p.read_bytes() for p in folder.rglob('*') if p.is_file()},before)

    def test_certificate_download_interruption_recovers_without_create(self):
        self.client.certificates=self.shared_list
        original=self.client.download;count={'n':0}
        def interrupted(url):
            if url.endswith('/cert') and count['n']==0:
                count['n']+=1;raise AGCError('E_AGC_NETWORK')
            return original(url)
        self.client.download=interrupted
        with self.assertRaises(AGCError): prepare(self.project,**self.args)
        self.assertEqual(prepare(self.project,**self.args)['status'],'prepared')
        self.assertEqual(self.client.calls.count('cert'),1)

    def test_root_first_chain_is_validated_and_recovered_without_new_key(self):
        if os.name != 'nt':
            self.private.mkdir(parents=True, mode=0o700)
            ensure_material(self.config, self.private)
        self.client.certificates=self.shared_list
        original_create=self.client.create_certificate
        captured={}
        def create(name, csr):
            result=original_create(name,csr)
            request=x509.load_pem_x509_csr(csr.encode())
            now=datetime.now(timezone.utc)
            root_key=ec.generate_private_key(ec.SECP256R1());inter_key=ec.generate_private_key(ec.SECP256R1())
            root_name=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'Root')])
            inter_name=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'Intermediate')])
            def cert(subject,issuer,pub,signer,ca):
                return (x509.CertificateBuilder().subject_name(subject).issuer_name(issuer).public_key(pub)
                    .serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=1))
                    .not_valid_after(now+timedelta(days=1)).add_extension(x509.BasicConstraints(ca=ca,path_length=None),critical=True)
                    .sign(signer,hashes.SHA256()))
            root=cert(root_name,root_name,root_key.public_key(),root_key,True)
            inter=cert(inter_name,root_name,inter_key.public_key(),root_key,True)
            leaf=cert(request.subject,inter_name,request.public_key(),inter_key,False)
            pem=lambda c:c.public_bytes(serialization.Encoding.PEM)
            captured.update(root=pem(root),inter=pem(inter),leaf=pem(leaf))
            self.client.cert=pem(root)+pem(inter)+pem(leaf)
            return result
        self.client.create_certificate=create
        original_download=self.client.download
        self.client.download=lambda url: (_ for _ in ()).throw(AGCError('E_AGC_NETWORK'))
        with self.assertRaises(AGCError): _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        folder=self.private/'shared-certificates'/hashlib.sha256(self.args['client_id'].encode()).hexdigest()
        state=json.loads((folder/'identity.json').read_text())
        password=decrypt_password(material_key(folder),state['password'])
        original_key=pkcs12.load_key_and_certificates((folder/'key.p12').read_bytes(),password.encode())[0].public_key().public_numbers()
        self.client.download=original_download
        result=_shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        self.assertEqual(result['cert'],captured['leaf']+captured['inter']+captured['root'])
        key,leaf,cas=pkcs12.load_key_and_certificates(result['p12'],password.encode())
        self.assertEqual(key.public_key().public_numbers(),original_key)
        self.assertEqual(leaf.public_bytes(serialization.Encoding.PEM),captured['leaf'])
        self.assertEqual(len(cas),2)
        self.assertEqual(self.client.calls.count('cert'),1)
        for bad in (captured['root']+captured['leaf'], captured['root']+captured['inter']+captured['leaf']+captured['leaf'],
                    captured['root']+captured['inter']+captured['leaf']+b'garbage'):
            with self.subTest(bad=hashlib.sha256(bad).hexdigest()):
                with self.assertRaises(AGCError): normalize_certificate(result['p12'],password,bad)
        self.assertEqual(_shared_certificate(self.private,self.config,self.args['client_id'],self.client)['cert'],result['cert'])

    def test_imported_shared_certificate_requires_ready_and_valid_name(self):
        if os.name != 'nt':
            self.private.mkdir(parents=True, mode=0o700)
            ensure_material(self.config, self.private)
        self.client.certificates=self.shared_list
        result=_shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        folder=self.private/'shared-certificates'/hashlib.sha256(self.args['client_id'].encode()).hexdigest()
        journal=folder/'identity.json';state=json.loads(journal.read_text())
        state.update(origin='imported',certName='Existing debug certificate')
        journal.write_text(json.dumps(state));journal.chmod(0o600)
        self.assertEqual(_shared_certificate(self.private,self.config,self.args['client_id'],self.client)['certId'],result['certId'])
        state['certName']='bad\nname';journal.write_text(json.dumps(state));journal.chmod(0o600)
        with self.assertRaises(AGCError): _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        state.update(certName='existing-debug-cert',stage='key_ready');journal.write_text(json.dumps(state));journal.chmod(0o600)
        with self.assertRaises(AGCError): _shared_certificate(self.private,self.config,self.args['client_id'],self.client)

    def test_legacy_pending_certificate_name_is_still_recovered(self):
        self.client.certificates=self.shared_list
        original=self.client.download
        self.client.download=lambda url: (_ for _ in ()).throw(AGCError('E_AGC_NETWORK'))
        with self.assertRaises(AGCError): prepare(self.project,**self.args)
        folder=self.private/'shared-certificates'/hashlib.sha256(self.args['client_id'].encode()).hexdigest()
        journal=folder/'identity.json';state=json.loads(journal.read_text());del state['certName']
        journal.write_text(json.dumps(state));journal.chmod(0o600)
        self.client.cert_name='factory-'+hashlib.sha256(self.args['client_id'].encode()).hexdigest()[:32]
        self.client.download=original
        self.assertEqual(prepare(self.project,**self.args)['status'],'prepared')
        self.assertEqual(self.client.calls.count('cert'),1)

    def test_same_client_on_two_nodes_has_distinct_certificate_names(self):
        self.private.mkdir(parents=True,exist_ok=True,mode=0o700)
        if os.name!='nt': ensure_material(self.config,self.private)
        first=_shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        first_name=self.client.cert_name
        self.assertEqual(_shared_certificate(self.private,self.config,self.args['client_id'],self.client)['certId'],first['certId'])
        other_root=self.root/'other-node';other_root.mkdir(mode=0o700);other_config=other_root/'crypto'
        if os.name=='nt':
            make_material(other_config)
        else: ensure_material(other_config,other_root)
        other_client=FakeAGC(self.bundle,self.udid)
        _shared_certificate(other_root,other_config,self.args['client_id'],other_client)
        self.assertNotEqual(first_name,other_client.cert_name)
        self.assertLessEqual(len(first_name),40);self.assertLessEqual(len(other_client.cert_name),40)
        self.assertEqual(self.client.calls.count('cert'),1);self.assertEqual(other_client.calls.count('cert'),1)

    def test_certificate_commit_interruption_reuses_validated_key(self):
        self.client.certificates=self.shared_list
        from harmony_delivery.signing import agc
        original=agc._state;once={'done':False}
        def interrupted(path,state):
            if state.get('stage')=='ready' and not once['done']:
                once['done']=True;raise AGCError('E_AGC_STORAGE')
            return original(path,state)
        with patch.object(agc,'_state',side_effect=interrupted):
            with self.assertRaises(AGCError): prepare(self.project,**self.args)
        self.assertEqual(prepare(self.project,**self.args)['status'],'prepared')
        self.assertEqual(self.client.calls.count('cert'),1)

    def test_pending_download_rejects_conflicting_list_or_local_certificate(self):
        self.client.certificates=self.shared_list
        original=self.client.download
        self.client.download=lambda url: (_ for _ in ()).throw(AGCError('E_AGC_NETWORK'))
        with self.assertRaises(AGCError): prepare(self.project,**self.args)
        self.client.download=original
        self.client.certificates=lambda:{'certList':[{'id':'cert-1','certName':'wrong','certType':1,'certDownloadUrl':'https://fixture/cert'}]}
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        self.client.certificates=self.shared_list
        folder=self.private/'shared-certificates'/hashlib.sha256(self.args['client_id'].encode()).hexdigest()
        (folder/'certificate.cer').write_bytes(b'conflict')
        if os.name!='nt': (folder/'certificate.cer').chmod(0o600)
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_IDENTITY_CONFLICT')
        self.assertEqual(self.client.calls.count('cert'),1)

    def test_expired_shared_certificate_is_not_adopted_or_reissued(self):
        def expired(name,csr):
            self.client.calls.append('cert');request=x509.load_pem_x509_csr(csr.encode())
            key=ec.generate_private_key(ec.SECP256R1());now=datetime.now(timezone.utc)
            self.client.cert=(x509.CertificateBuilder().subject_name(request.subject).issuer_name(request.subject)
                .public_key(request.public_key()).serial_number(x509.random_serial_number())
                .not_valid_before(now-timedelta(days=2)).not_valid_after(now-timedelta(days=1))
                .sign(key,hashes.SHA256())).public_bytes(serialization.Encoding.PEM)
            return {'certInfo':{'id':'cert-1','certDownloadUrl':'https://fixture/cert'}}
        self.client.create_certificate=expired
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_CERT_MISMATCH')
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        self.assertEqual(self.client.calls.count('cert'),1)

    def test_concurrent_apps_cannot_duplicate_shared_certificate(self):
        self.private.mkdir(parents=True,exist_ok=True,mode=0o700)
        if os.name!='nt': ensure_material(self.config,self.private)
        started=threading.Event();release=threading.Event();original=self.client.create_certificate
        def slow(name,csr):
            started.set()
            if not release.wait(10): raise AssertionError('fixture timeout')
            return original(name,csr)
        self.client.create_certificate=slow
        with ThreadPoolExecutor(max_workers=1) as pool:
            active=pool.submit(_shared_certificate,self.private,self.config,self.args['client_id'],self.client)
            try:
                self.assertTrue(started.wait(10))
                with self.assertRaises(AGCError) as error: _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
                self.assertEqual(error.exception.code,'E_AGC_SHARED_CERT_BUSY')
            finally: release.set()
            active.result(timeout=10)
        _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        self.assertEqual(self.client.calls.count('cert'),1)

    @unittest.skipUnless(os.name=='posix','requires POSIX file mode checks')
    def test_insecure_shared_key_is_rejected_without_reissue(self):
        prepare(self.project,**self.args)
        folder=self.private/'shared-certificates'/hashlib.sha256(self.args['client_id'].encode()).hexdigest()
        key=folder/'key.p12';before=key.read_bytes();key.chmod(0o644)
        with self.assertRaises(AGCError): _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        self.assertEqual(key.read_bytes(),before)
        self.assertEqual(self.client.calls.count('cert'),1)

    @unittest.skipUnless(os.name=='posix','requires POSIX file mode checks')
    def test_unsafe_application_directory_cannot_receive_key(self):
        self.private.mkdir(parents=True,exist_ok=True,mode=0o700)
        ensure_material(self.config,self.private)
        folder=self.private/self.app_id;folder.mkdir(mode=0o755);folder.chmod(0o755)
        with self.assertRaises(AGCError): prepare(self.project,**self.args)
        self.assertFalse((folder/'key.p12').exists())
        self.assertEqual(self.client.calls.count('cert'),0)

    @unittest.skipUnless(sys.platform.startswith('linux'), 'requires native Linux process locks')
    def test_shared_lock_released_after_holder_is_killed(self):
        self.private.mkdir(parents=True,exist_ok=True,mode=0o700)
        ensure_material(self.config,self.private)
        parent=self.private/'shared-certificates';parent.mkdir(mode=0o700)
        folder=parent/hashlib.sha256(self.args['client_id'].encode()).hexdigest();folder.mkdir(mode=0o700)
        lock=folder/'.lock'
        script=('import sys,time; from pathlib import Path; from harmony_delivery.signing.agc_crypto import identity_lock; '
                'c=identity_lock(Path(sys.argv[1]),"E_AGC_BUSY");c.__enter__();print("locked",flush=True);time.sleep(60)')
        child=subprocess.Popen([sys.executable,'-c',script,str(lock)],stdout=subprocess.PIPE,text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(),'locked')
            with self.assertRaises(AGCError) as error: _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
            self.assertEqual(error.exception.code,'E_AGC_SHARED_CERT_BUSY')
            self.assertEqual(self.client.calls.count('cert'),0)
        finally:
            child.kill();child.wait();child.stdout.close()
        _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        _shared_certificate(self.private,self.config,self.args['client_id'],self.client)
        self.assertEqual(self.client.calls.count('cert'),1)

    def test_recovery_rejects_pending_without_replaying(self):
        self.client.timeout_app=True
        with self.assertRaises(AGCError): prepare(self.project,**self.args)
        with self.assertRaises(AGCError) as error: self.recovery()
        self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        self.assertEqual(self.client.calls.count('app'),1)

    def test_recovery_allows_proven_key_ready_without_replacing_key(self):
        original=self.client.app_ids
        def fail_second(bundle):
            if self.client.calls.count('lookup')==1: raise AGCError('E_AGC_NETWORK')
            return original(bundle)
        self.client.app_ids=fail_second
        with self.assertRaises(AGCError): prepare(self.project,**self.args)
        folder=self.private/self.app_id;key=folder/'key.p12'
        state=json.loads((folder/'identity.json').read_text())
        password=decrypt_password(material_key(folder),state['password']).encode()
        before=pkcs12.load_key_and_certificates(key.read_bytes(),password)[0].public_key().public_numbers()
        self.assertEqual(self.recovery()['status'],'resumable')
        self.client.app_ids=original
        prepare(self.project,**self.args)
        # The certificate is bound into the same key, not a freshly generated key.
        state=json.loads((self.private/self.app_id/'identity.json').read_text())
        self.assertEqual(state['stage'],'complete')
        self.assertEqual(pkcs12.load_key_and_certificates(key.read_bytes(),password)[0].public_key().public_numbers(),before)
        self.assertEqual(self.client.calls.count('app'),1)

    @unittest.skipUnless(sys.platform.startswith('linux'), 'requires native Linux process locks')
    def test_killed_lock_holder_releases_kernel_lock(self):
        self.private.mkdir(parents=True,exist_ok=True,mode=0o700)
        ensure_material(self.config,self.private)
        folder=self.private/self.app_id;folder.mkdir(mode=0o700)
        lock=folder/'.lock'
        script=('import sys,time; from pathlib import Path; from harmony_delivery.signing.agc_crypto import identity_lock; '
                'c=identity_lock(Path(sys.argv[1]),"E_AGC_BUSY");c.__enter__();print("locked",flush=True);time.sleep(60)')
        child=subprocess.Popen([sys.executable,'-c',script,str(lock)],stdout=subprocess.PIPE,text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(),'locked')
            with self.assertRaises(AGCError) as error: self.recovery()
            self.assertEqual(error.exception.code,'E_AGC_BUSY')
        finally:
            child.kill();child.wait();child.stdout.close()
        self.assertEqual(self.recovery()['status'],'fresh')
        with identity_lock(lock,'E_AGC_BUSY'): pass
        self.assertEqual(prepare(self.project,**self.args)['status'],'prepared')
        self.assertEqual(self.client.calls.count('app'),1)

    def test_success_and_restart_reuse_same_bytes_without_new_requests(self):
        result=prepare(self.project,**self.args);self.assertEqual(result['status'],'prepared')
        folder=self.private/self.app_id;before={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir() if p.is_file()}
        state=json.loads((folder/'identity.json').read_text());self.assertEqual(state['stage'],'complete')
        self.assertNotIn('fixture-secret',json.dumps(state));self.assertNotIn(self.udid,json.dumps(state))
        self.assertEqual(self.client.calls,['lookup','cert','lookup','app','profile'])
        self.assertEqual(prepare(self.project,**self.args),result)
        self.assertEqual(self.client.calls,['lookup','cert','lookup','app','profile'])
        self.assertEqual(before,{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir() if p.is_file()})

    def test_ambiguous_remote_mutation_never_replays(self):
        self.client.timeout_app=True
        for _ in range(2):
            with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
            self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        self.assertEqual(self.client.calls.count('app'),1)
        self.assertEqual(self.client.calls.count('cert'),1)

    def assert_stage_ambiguity(self,stage):
        self.client.fail_stage=stage
        for _ in range(2):
            with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
            self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        self.assertEqual(self.client.calls.count(stage),1)

    def test_certificate_ambiguity_never_replays(self): self.assert_stage_ambiguity('cert')
    def test_profile_ambiguity_never_replays(self): self.assert_stage_ambiguity('profile')

    def test_missing_device_and_existing_signing_never_create_remote_resources(self):
        self.client.devices=lambda **_:{'deviceList':[],'totalCount':0}
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_DEVICE_NOT_FOUND');self.assertEqual(self.client.calls,[])
        (self.project/'.factory-signing-attempted').write_text('prior')
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_IDENTITY_EXISTS');self.assertEqual(self.client.calls,[])

    def test_missing_create_id_is_uncertain_and_never_replayed(self):
        def no_id(*_args): self.client.calls.append('app');return {'appId':None}
        self.client.create_app=no_id
        for _ in range(2):
            with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
            self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        self.assertEqual(self.client.calls.count('app'),1)

    def test_tampered_key_fails_closed_without_reissue(self):
        prepare(self.project,**self.args);(self.private/self.app_id/'key.p12').write_bytes(b'changed')
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_IDENTITY_CONFLICT')
        self.assertEqual(self.client.calls.count('cert'),1)

    def test_config_commit_is_recoverable_without_cloud_mutation(self):
        config=self.project/'build-profile.json5';before=config.read_bytes()
        prepare(self.project,**self.args);folder=self.private/self.app_id
        journal=folder/'identity.json';state=json.loads(journal.read_text());state['stage']='config_pending'
        journal.write_text(json.dumps(state));config.write_bytes(before)
        result=prepare(self.project,**self.args)
        self.assertEqual(result['status'],'prepared');self.assertEqual(self.client.calls.count('app'),1)
        self.assertEqual(self.client.calls.count('cert'),1);self.assertEqual(self.client.calls.count('profile'),1)

    def test_mismatched_cloud_certificate_is_not_adopted_or_reissued(self):
        def mismatch(name,csr):
            self.client.calls.append('cert');key=ec.generate_private_key(ec.SECP256R1());now=datetime.now(timezone.utc)
            subject=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'wrong fixture')])
            self.client.cert=(x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=1))
                .not_valid_after(now+timedelta(hours=1)).sign(key,hashes.SHA256())).public_bytes(serialization.Encoding.PEM)
            return {'certInfo':{'id':'cert-1','certDownloadUrl':'https://fixture/cert'}}
        self.client.create_certificate=mismatch
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_CERT_MISMATCH')
        with self.assertRaises(AGCError) as error: prepare(self.project,**self.args)
        self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN');self.assertEqual(self.client.calls.count('cert'),1)

    def test_material_encryption_round_trip(self):
        if not self.config.exists():
            self.private.mkdir(parents=True,mode=0o700)
            ensure_material(self.config,self.private)
        key=material_key(self.config);secret='local-fixture-secret';encoded=encrypt_password(key,secret)
        self.assertNotIn(secret,encoded);self.assertEqual(decrypt_password(key,encoded),secret)

    def test_project_check_exposes_only_project_selection(self):
        result=check_config('client','secret',client=self.client)
        self.assertEqual(result,{'status':'selection_required','projects':[{'projectId':'project-1','name':'专用项目'}]})
        with self.assertRaises(AGCError): check_config('client','secret','missing',client=self.client)


class HTTPTests(unittest.TestCase):
    def test_acl_status_accepts_documented_response_and_uses_app_header(self):
        calls=[]
        acl='ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM'
        def transport(method,url,body,headers,timeout,limit):
            if url.endswith('/api/oauth2/v1/token'):
                return b'{"access_token":"fixture","expires_in":3600}'
            calls.append((method,url,headers))
            return json.dumps({'aclPermissionList':[{'name':acl,'status':1}]}).encode()
        client=AGCClient('fixture','fixture',transport=transport)
        self.assertEqual(client.acl_status('fixture-app'),[{'name':acl,'status':1}])
        self.assertEqual(calls[-1][:2],('GET','https://connect-api.cloud.huawei.com/api/provision/v1/user/permission/apply/status'))
        self.assertEqual(calls[-1][2]['appId'],'fixture-app')

    def test_acl_status_does_not_treat_error_or_unknown_state_as_approval(self):
        for response in ({'ret':{'code':1},'aclPermissionList':[]},
                         {'aclPermissionList':[{'name':'fixture','status':True}]},
                         {'aclPermissionList':[{'name':'fixture','status':2}]},
                         {'unexpected':[]}):
            with self.subTest(response=response):
                def transport(method,url,body,headers,timeout,limit):
                    if url.endswith('/api/oauth2/v1/token'):
                        return b'{"access_token":"fixture","expires_in":3600}'
                    return json.dumps(response).encode()
                client=AGCClient('fixture','fixture',transport=transport)
                with self.assertRaises(AGCError): client.acl_status('fixture-app')

    def test_profile_acl_is_explicit_and_not_added_to_ordinary_apps(self):
        calls=[]
        def transport(method,url,body,headers,timeout,limit):
            if url.endswith('/api/oauth2/v1/token'):
                return b'{"access_token":"fixture","expires_in":3600}'
            calls.append(json.loads(body))
            return b'{"ret":{"code":0}}'
        client=AGCClient('fixture','fixture',transport=transport)
        client.create_profile('profile','app','cert','device')
        self.assertNotIn('aclPermissionList',calls[-1])
        acl='ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM'
        client.create_profile('profile','app','cert','device',acl_permissions=[acl])
        self.assertEqual(calls[-1]['aclPermissionList'],[acl])

    def test_official_48_hour_token_is_accepted_and_cached_for_at_most_one_day(self):
        calls=[]
        def transport(method,url,body,headers,timeout,limit):
            calls.append(url)
            if url.endswith('/api/oauth2/v1/token'):
                return b'{"access_token":"fixture-48-hour-token","expires_in":172800}'
            self.assertEqual(headers.get('Authorization'),'Bearer fixture-48-hour-token')
            return b'{"ret":{"code":0},"projectList":[]}'
        client=AGCClient('fixture-client','fixture-secret',transport=transport)
        with patch('harmony_delivery.signing.agc_http.time.monotonic',return_value=1000):
            self.assertEqual(client.projects()['projectList'],[])
            self.assertGreater(client._token_until,1000)
            self.assertLessEqual(client._token_until,1000+86400)
            self.assertEqual(client.projects()['projectList'],[])
        self.assertEqual(sum(url.endswith('/api/oauth2/v1/token') for url in calls),1)

    def test_token_lifetime_rejects_invalid_or_unsupported_values_without_echo(self):
        for expires in (0,-1,172801,172800.5,True,'172800',None):
            with self.subTest(expires=expires):
                def transport(method,url,body,headers,timeout,limit):
                    return json.dumps({'access_token':'do-not-print-token','expires_in':expires}).encode()
                client=AGCClient('fixture-client','fixture-secret',transport=transport)
                with self.assertRaises(AGCError) as raised:
                    client.authenticate()
                self.assertEqual(raised.exception.code,'E_AGC_AUTH')
                self.assertNotIn('do-not-print-token',str(raised.exception))
                self.assertIsNone(client._token)

    def test_authorization_is_bound_to_one_device(self):
        config={'allowDeviceRegistration':True,'allowedDeviceSha256':hashlib.sha256(b'aabbccdd').hexdigest()}
        self.assertTrue(_device_allowed(config,'AABBCCDD'))
        self.assertFalse(_device_allowed(config,'AABBCCEE'))
        self.assertFalse(_device_allowed({},'AABBCCDD'))

    def test_device_add_uses_official_scoped_request(self):
        calls=[]
        def transport(method,url,body,headers,timeout,limit):
            calls.append((method,url,body))
            if url.endswith('/api/oauth2/v1/token'): return b'{"access_token":"fixture","expires_in":3600}'
            return b'{"ret":{"code":0},"successedCount":1,"failedCount":0}'
        client=AGCClient('fixture','fixture',transport=transport)
        client.add_device('AABBCCDD')
        method,url,body=calls[-1]
        self.assertEqual((method,url),('POST','https://connect-api.cloud.huawei.com/api/publish/v2/device'))
        self.assertEqual(json.loads(body),{'deviceList':[{'deviceName':'Harmony Factory Phone','udid':'AABBCCDD','deviceType':4}]})

    def test_device_query_uses_one_based_page_numbers(self):
        calls=[]
        def transport(method,url,body,headers,timeout,limit):
            calls.append((method,url))
            if url.endswith('/api/oauth2/v1/token'): return b'{"access_token":"fixture","expires_in":3600}'
            return b'{"ret":{"code":0},"totalCount":0}'
        client=AGCClient('fixture','fixture',transport=transport)
        self.assertIsNone(_find_device(client,'AABBCCDD'))
        self.assertEqual(calls[-1],('GET','https://connect-api.cloud.huawei.com/api/publish/v2/device/list?fromRecCount=1&maxReqCount=100'))
        with self.assertRaises(AGCError): client.devices(page=0)

    def test_download_accepts_exact_official_bucket_and_preserves_signature(self):
        calls=[]
        def transport(method,url,body,headers,timeout,limit):
            calls.append((method,url,body,headers))
            return b'certificate'
        client=AGCClient('fixture','fixture',transport=transport)
        url='https://nsp-appgallery-agcfs-drcn.obs.cn-north-2.myhuaweicloud.cn/CN/cert.cer?X-Amz-Signature=a%2Bb&X-Amz-Credential=c%2Fd'
        self.assertEqual(client.download(url),b'certificate')
        self.assertEqual(calls,[('GET',url,None,{})])
        for bad in (
            'https://user@nsp-appgallery-agcfs-drcn.obs.cn-north-2.myhuaweicloud.cn/cert',
            'https://nsp-appgallery-agcfs-drcn.obs.cn-north-2.myhuaweicloud.cn:444/cert',
            'https://nsp-appgallery-agcfs-drcn.obs.cn-north-2.myhuaweicloud.cn.evil.example/cert',
            'https://other.obs.cn-north-2.myhuaweicloud.cn/cert',
        ):
            with self.subTest(url=bad):
                with self.assertRaises(AGCError) as raised: client.download(bad)
                self.assertEqual(raised.exception.code,'E_AGC_DOWNLOAD_URL')
        self.assertEqual(len(calls),1)

    def test_device_lookup_reads_pages_and_rejects_incomplete_page(self):
        class Paged:
            def __init__(self, incomplete=False): self.pages=[]; self.incomplete=incomplete
            def devices(self, *, page, limit):
                self.pages.append(page)
                if page == 1:
                    return {'deviceList':[{'id':str(i),'udid':f'{i:08x}'} for i in range(99 if self.incomplete else 100)],'totalCount':101}
                return {'deviceList':[{'id':'target','udid':'AABBCCDD'}],'totalCount':101}
        service=Paged()
        self.assertEqual(_find_device(service,'aabbccdd'),'target')
        self.assertEqual(service.pages,[1,2])
        service=Paged(incomplete=True)
        with self.assertRaises(AGCError) as raised: _find_device(service,'AABBCCDD')
        self.assertEqual(raised.exception.code,'E_AGC_DEVICE_LIST_UNCERTAIN')
        self.assertEqual(service.pages,[1])

    def test_device_registration_requires_opt_in_and_never_replays_pending(self):
        class DeviceService:
            def __init__(self): self.present=False;self.adds=0
            def devices(self,**_):
                return {'deviceList':[{'id':'fixture','udid':'AABBCCDD'}] if self.present else [],'totalCount':int(self.present)}
            def add_device(self,_):
                self.adds+=1;raise AGCError('E_AGC_UNCERTAIN')
        with tempfile.TemporaryDirectory() as directory:
            service=DeviceService();root=Path(directory)
            with self.assertRaises(AGCError) as error: _registered_device(service,'AABBCCDD','client',root,False)
            self.assertEqual(error.exception.code,'E_AGC_DEVICE_NOT_FOUND');self.assertEqual(service.adds,0)
            with self.assertRaises(AGCError): _registered_device(service,'AABBCCDD','client',root,True)
            with self.assertRaises(AGCError): _registered_device(service,'AABBCCDD','rotated-client',root,True)
            self.assertEqual(service.adds,1)
            service.present=True
            self.assertEqual(_registered_device(service,'AABBCCDD','client',root,False),'fixture')
            self.assertEqual(service.adds,1)

    def test_successful_registration_is_confirmed_by_read_only_lookup(self):
        class DeviceService:
            def __init__(self): self.present=False;self.adds=0
            def devices(self,**_):
                return {'deviceList':[{'id':'registered','udid':'aabbccdd'}] if self.present else [],'totalCount':int(self.present)}
            def add_device(self,_):
                self.adds+=1;self.present=True
                return {'successedCount':1,'failedCount':0}
        with tempfile.TemporaryDirectory() as directory:
            service=DeviceService()
            self.assertEqual(_registered_device(service,'AABBCCDD','client',directory,True),'registered')
            self.assertEqual(_registered_device(service,'AABBCCDD','client',directory,True),'registered')
            self.assertEqual(service.adds,1)

    def test_incomplete_device_list_cannot_trigger_registration(self):
        class Incomplete:
            def devices(self,**_): return {'deviceList':[]}
            def add_device(self,_): self.fail('must not add')
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(AGCError) as error: _registered_device(Incomplete(),'AABBCCDD','client',directory,True)
            self.assertEqual(error.exception.code,'E_AGC_DEVICE_LIST_UNCERTAIN')
    def test_endpoints_and_mutation_ambiguity(self):
        calls=[]
        def transport(method,url,body,headers,timeout,limit):
            calls.append((method,url,body,headers))
            if url.endswith('/token'): return b'{"access_token":"local-token","expires_in":3600}'
            if url.endswith('/cert'): raise AGCError('E_AGC_NETWORK')
            return b'{"ret":{"code":0},"projectList":[]}'
        client=AGCClient('client','secret',transport=transport)
        self.assertEqual(client.projects()['projectList'],[])
        self.assertEqual(calls[1][3]['client_id'],'client')
        with self.assertRaises(AGCError) as error: client.create_certificate('cert','-----BEGIN CERTIFICATE REQUEST-----')
        self.assertEqual(error.exception.code,'E_AGC_UNCERTAIN')
        with self.assertRaises(AGCError): client.download('https://evil.example/hap')

    def test_bridge_invalid_input_does_not_echo_secrets(self):
        process=subprocess.run([sys.executable,'-m','harmony_delivery.signing.agc_cli'],
            input=json.dumps({'op':'invalid','clientSecret':'do-not-print'}),capture_output=True,text=True,check=False)
        self.assertEqual(process.returncode,1)
        self.assertEqual(json.loads(process.stdout),{'ok':False,'code':'E_AGC_INPUT'})
        self.assertNotIn('do-not-print',process.stdout+process.stderr)

    def test_config_path_is_pinned_and_retry_requires_absent_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); config=root/'agc.json'; private=root/'signing';private.mkdir()
            config.write_text(json.dumps({'version':1,'clientId':'id','clientSecret':'secret','projectId':'project'}));config.chmod(0o600)
            with patch.dict(os.environ,{'FACTORY_AGC_CONFIG':str(config)}):
                self.assertEqual(_read_config(str(config))['projectId'],'project')
                with self.assertRaises(AGCError): _read_config(str(root/'other.json'))
                config.write_text('{"version":1,"clientId":"id","clientSecret":"secret","projectId":"a","projectId":"b"}')
                with self.assertRaises(AGCError): _read_config(str(config))
                if os.name != 'nt':
                    config.write_text(json.dumps({'version':1,'clientId':'id','clientSecret':'secret','projectId':'project'}));config.chmod(0o644)
                    with self.assertRaises(AGCError): _read_config(str(config))
            request={'appId':'app-0123456789abcdef','privateRoot':str(private)}
            self.assertTrue(_can_retry('E_APP_SIGNING_NOT_READY',request))
            folder=private/request['appId'];folder.mkdir();(folder/'identity.json').write_text('{}')
            self.assertFalse(_can_retry('E_APP_SIGNING_NOT_READY',request))
            self.assertFalse(_can_retry('E_AGC_UNCERTAIN',request))

    def test_fresh_node_preflight_does_not_need_identity_directories_or_device_access(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);config=root/'agc.json'
            private=root/'not-created'/'signing'/'agc'
            value={'op':'preflight','appId':'app-0123456789abcdef','privateRoot':str(private),'configPath':str(config)}
            env={**os.environ,'FACTORY_AGC_CONFIG':str(config)}
            process=subprocess.run([sys.executable,'-m','harmony_delivery.signing.agc_cli'],
                input=json.dumps(value),capture_output=True,text=True,env=env,check=False)
            self.assertEqual(json.loads(process.stdout),{'ok':False,'code':'E_APP_SIGNING_NOT_READY','canRetry':True})
            self.assertFalse(private.exists())
            config.write_text(json.dumps({'version':1,'clientId':'fixture','clientSecret':'no-output','projectId':'project-1'}));config.chmod(0o600)
            process=subprocess.run([sys.executable,'-m','harmony_delivery.signing.agc_cli'],
                input=json.dumps(value),capture_output=True,text=True,env=env,check=False)
            self.assertEqual(json.loads(process.stdout),{'ok':True,'data':{'status':'configured'}})
            self.assertNotIn('no-output',process.stdout+process.stderr)
            self.assertFalse(private.exists())

    def test_default_environment_checks_configuration_only(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); config=root/'agc.json'
            with patch.dict(os.environ,{'FACTORY_AGC_CONFIG':str(config)}):
                checks=inspect_environment(None)['checks']
                self.assertEqual(next(c for c in checks if c['code']=='AGC_CONFIG')['status'],'not_configured')
                self.assertFalse(any(c['code']=='OFFICIAL_AUTH' for c in checks))
                config.write_text(json.dumps({'version':1,'clientId':'id','clientSecret':'secret','projectId':'project'}));config.chmod(0o600)
                checks=inspect_environment(None)['checks']
                self.assertEqual(next(c for c in checks if c['code']=='AGC_CONFIG')['status'],'configured')
                self.assertEqual(next(c for c in checks if c['code']=='AGC_REMOTE')['status'],'not_checked')
                self.assertNotIn('secret',json.dumps(checks))


if __name__=='__main__': unittest.main()
