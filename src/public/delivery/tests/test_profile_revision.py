import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from harmony_delivery.signing.profile_revision import expand
from harmony_delivery.signing.agc_http import AGCError


class ProfileRevisionTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.app='app-'+'a'*16;self.folder=self.root/self.app;self.folder.mkdir()
        self.old='A'*64;self.new='B'*64
        self.payload={'debug-info':{'device-ids':[self.old]},'bundle-info':{'app-identifier':'unchanged-app'},'acls':{'allowed-acls':[]}}
        self.original=json.dumps(self.payload).encode();(self.folder/'profile.p7b').write_bytes(self.original)
        (self.folder/'certificate.cer').write_bytes(b'unchanged-certificate');(self.folder/'key.p12').write_bytes(b'unchanged-key')
        self.state={'version':1,'appId':self.app,'stage':'complete','projectId':'project','bundleName':'com.example.test',
                    'remoteAppId':'12345678','certId':'23456789','profileId':'34567890',
                    'profileSha256':hashlib.sha256(self.original).hexdigest(),'certSha256':hashlib.sha256(b'unchanged-certificate').hexdigest(),
                    'udidSha256':hashlib.sha256(self.old.encode()).hexdigest()}
        (self.folder/'identity.json').write_text(json.dumps(self.state))
        self.config={'projectId':'project','clientId':'client','clientSecret':'unit-fixture','allowDeviceRegistration':True}
        self.calls=0
        outer=self
        class Service:
            def create_profile(self,*args,**kwargs):
                outer.calls+=1
                if outer.uncertain:raise AGCError('E_AGC_UNCERTAIN')
                outer.requested=args[3];return {'provisionInfo':{'id':'45678901','provisionDownloadUrl':'https://unit.test/profile'}}
            def download(self,url):
                payload={**outer.payload,'debug-info':{'device-ids':[outer.old,outer.new]}}
                return json.dumps(payload).encode()
        self.service=Service();self.uncertain=False

    def run_expand(self):
        with patch('harmony_delivery.signing.profile_revision._payload',side_effect=lambda x:x), \
             patch('harmony_delivery.signing.profile_revision._registered_device',side_effect=lambda s,u,*a:u), \
             patch('harmony_delivery.signing.profile_revision._verify_profile'), \
             patch('harmony_delivery.signing.profile_revision._required_profile_acls'):
            return expand(app_id=self.app,private_root=str(self.root),config=self.config,udids=[self.new],
                          deveco_home='unused',client=self.service,verifier=lambda *a:None)

    def test_extends_profile_preserves_keys_identity_and_reuses_revision(self):
        result=self.run_expand();self.assertEqual(result['deviceCount'],2);self.assertEqual(self.calls,1)
        self.assertEqual(set(self.requested),{self.old,self.new})
        state=json.loads((self.folder/'identity.json').read_bytes())
        for key in ('appId','stage','remoteAppId','bundleName','certId','certSha256','udidSha256'):
            self.assertEqual(state[key],self.state[key])
        self.assertEqual((self.folder/'key.p12').read_bytes(),b'unchanged-key')
        self.run_expand();self.assertEqual(self.calls,1)

    def test_lost_create_response_does_not_create_again(self):
        self.uncertain=True
        with self.assertRaises(AGCError):self.run_expand()
        with self.assertRaises(AGCError):self.run_expand()
        self.assertEqual(self.calls,1)
        self.assertEqual((self.folder/'profile.p7b').read_bytes(),self.original)
        self.assertEqual(json.loads((self.folder/'identity.json').read_bytes()),self.state)


if __name__=='__main__':unittest.main()
