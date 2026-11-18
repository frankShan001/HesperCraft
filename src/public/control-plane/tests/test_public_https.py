import importlib.util
from pathlib import Path
import tempfile
import unittest
import socket
import sys
from types import SimpleNamespace

SCRIPT=Path(__file__).resolve().parents[1]/'scripts/public-https.py'
spec=importlib.util.spec_from_file_location('public_https',SCRIPT)
module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module)

class PublicHttpsTests(unittest.TestCase):
    def config(self):
        return module.validate_config({'identifier':'8.8.8.8','email':'owner@example.org','agreeTerms':True},
                                      'https://8.8.8.8','https://8.8.8.8:9443')
    def test_ip_requires_terms_and_matching_origins(self):
        value=self.config(); self.assertEqual(value['kind'],'ip')
        for change in ({'identifier':'127.0.0.1'},{'email':'x\ny'},{'agreeTerms':False}):
            raw={'identifier':'8.8.8.8','email':'owner@example.org','agreeTerms':True};raw.update(change)
            with self.assertRaises(ValueError): module.validate_config(raw,'https://8.8.8.8','https://8.8.8.8:9443')
        with self.assertRaises(ValueError): module.validate_config({'identifier':'8.8.8.8','email':'owner@example.org','agreeTerms':True},'https://8.8.8.8','https://other.example:9443')
    def test_without_email_requires_explicit_choice(self):
        for email in (None,):
            raw={'identifier':'8.8.8.8','email':email,'agreeTerms':True}
            with self.assertRaisesRegex(ValueError,'E_ACME_EMAIL'):
                module.validate_config(raw,'https://8.8.8.8','https://8.8.8.8:9443')
            raw['registerWithoutEmail']=True
            value=module.validate_config(raw,'https://8.8.8.8','https://8.8.8.8:9443')
            args=module.certbot_arguments(value,'/certbot','/web','/config','/work','/logs')
            self.assertIn('--register-unsafely-without-email',args);self.assertNotIn('--email',args)
            del raw['email']
            self.assertTrue(module.validate_config(raw,'https://8.8.8.8','https://8.8.8.8:9443')['registerWithoutEmail'])
            raw['email']='owner@example.org'
            with self.assertRaisesRegex(ValueError,'E_ACME_EMAIL'):
                module.validate_config(raw,'https://8.8.8.8','https://8.8.8.8:9443')
            raw['email']=None;raw['agreeTerms']=False
            with self.assertRaisesRegex(ValueError,'E_ACME_TERMS'):
                module.validate_config(raw,'https://8.8.8.8','https://8.8.8.8:9443')

    def test_domain_issuance_and_unsupported_ipv6(self):
        raw={'identifier':'example.org','email':'owner@example.org','agreeTerms':True}
        value=module.validate_config(raw,'https://example.org','https://example.org:9443')
        self.assertEqual(value['kind'],'dns')
        args=module.certbot_arguments(value,'/certbot','/web','/config','/work','/logs')
        self.assertIn('-d',args);self.assertNotIn('--ip-address',args)
        raw['identifier']='2001:4860:4860::8888'
        with self.assertRaises(ValueError): module.validate_config(raw,'https://[2001:4860:4860::8888]','https://[2001:4860:4860::8888]:9443')

    def test_ip_certbot_request_is_production_shortlived(self):
        args=module.certbot_arguments(self.config(),'/certbot','/web','/config','/work','/logs')
        self.assertIn('--ip-address',args);self.assertIn('shortlived',args);self.assertNotIn('--staging',args)
    def test_nginx_mobile_and_private_are_separated(self):
        cfg=module.nginx_config('8.8.8.8',certificate='/opt/harmony-host/acme/snapshots/'+'a'*64+'/fullchain.pem',key='/opt/harmony-host/acme/snapshots/'+'a'*64+'/privkey.pem')
        self.assertIn('listen 443 ssl;',cfg);self.assertIn('listen 9443 ssl;',cfg)
        self.assertIn('proxy_pass http://127.0.0.1:8766;',cfg);self.assertIn('proxy_pass http://127.0.0.1:8765;',cfg)
        self.assertEqual(cfg.count('proxy_set_header Cookie "";'),2)
        self.assertEqual(cfg.count('location ^~ /console/api/v1/packages/ {'),1)
        self.assertIn('proxy_buffering off;',cfg)
        self.assertIn('proxy_set_header Authorization $http_authorization;',cfg)
        self.assertIn('proxy_set_header Range $http_range;',cfg)
        self.assertIn('proxy_set_header If-Range $http_if_range;',cfg)
        self.assertIn('access_log off;',cfg)
        public=cfg.split('    listen 443 ssl;',1)[1].split('    listen 9443 ssl;',1)[0]
        for provider in ('github','gitcode'):
            location=public.split(f'location = /console/api/v1/git/callback/{provider} {{',1)[1].split('}',1)[0]
            self.assertIn('proxy_pass http://127.0.0.1:8765;',location)
            self.assertIn('access_log off;',location)
    def test_issue_failure_leaves_challenge_configuration(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'nginx.conf';path.write_text('challenge')
            with patch.object(module,'require_managed_config'), patch.object(module,'verify_certificate',side_effect=AssertionError('must not verify')):
                with self.assertRaisesRegex(ValueError,'E_ACME_ISSUE'):
                    module.issue_and_deploy(self.config(),'/python',tmp,path,8766,lambda *a,**k:SimpleNamespace(returncode=1,stdout=b''))
            self.assertEqual(path.read_text(),'challenge')
    def test_first_issue_and_same_certificate_retry_only_reload_once(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'nginx.conf';path.write_text('challenge'); switches=[]
            snapshot=Path('/opt/harmony-host/acme/snapshots')/('a'*64)
            def activate(target,text,*args): switches.append(text);target.write_text(text)
            with patch.object(module,'require_managed_config'), patch.object(module,'verify_certificate',return_value=(b'cert',b'key')), \
                 patch.object(module,'publish_snapshot',return_value=snapshot), patch.object(module,'nginx_config',return_value='listen 443 ssl;'), patch.object(module,'activate_config',side_effect=activate):
                run=lambda *a,**k:SimpleNamespace(returncode=0,stdout=b'')
                module.issue_and_deploy(self.config(),'/python',tmp,path,8766,run)
                module.issue_and_deploy(self.config(),'/python',tmp,path,8766,run)
            self.assertEqual(len(switches),1);self.assertIn('listen 443 ssl;',path.read_text())

    def test_issue_invokes_official_certbot_entrypoint(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'nginx.conf';path.write_text('challenge');calls=[]
            def run(args,**kw): calls.append(args); return SimpleNamespace(returncode=1,stdout=b'')
            with patch.object(module,'require_managed_config'):
                with self.assertRaisesRegex(ValueError,'E_ACME_ISSUE'):
                    module.issue_and_deploy(self.config(),'/venv/bin/certbot',tmp,path,8766,run)
            self.assertEqual(calls[0][:2],['/venv/bin/certbot','certonly'])
            self.assertNotIn('-m',calls[0])

    def test_failed_renewal_never_reads_or_switches_certificate(self):
        from unittest.mock import patch
        calls=[]
        def run(args,**kwargs):
            calls.append(args);return SimpleNamespace(returncode=1,stdout=b'')
        with patch.object(module,'verify_certificate',side_effect=AssertionError('must not deploy')):
            with self.assertRaisesRegex(ValueError,'E_ACME_RENEW'):
                module.run_renewal(self.config(),8766,run=run)
        self.assertEqual(calls[0][0].replace('\\','/'),'/opt/harmony-host/acme/certbot/bin/certbot');self.assertEqual(calls[0][1],'renew')
    def test_chain_or_key_verification_failure_never_returns_certificate(self):
        with tempfile.TemporaryDirectory() as tmp:
            calls=[]
            def run(args,**kwargs):
                calls.append(args)
                return SimpleNamespace(returncode=1,stdout=b'')
            with self.assertRaisesRegex(ValueError,'E_CERTIFICATE_VERIFY'):
                module.verify_certificate('8.8.8.8','ip',tmp,run)
            self.assertEqual(len(calls),1)
    @unittest.skipUnless(sys.platform=='linux','Linux SO_REUSEADDR semantics')
    def test_port_probe_rejects_real_listener(self):
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as listener:
            listener.bind(('0.0.0.0',0));listener.listen(1)
            port=listener.getsockname()[1]
            with self.assertRaisesRegex(ValueError,'E_HTTPS_PORT_CONFLICT'):
                module.ensure_public_ports((port,))

    @unittest.skipUnless(sys.platform=='linux','Linux SO_REUSEADDR semantics')
    def test_port_probe_accepts_closed_listener_with_time_wait(self):
        listener=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        listener.bind(('127.0.0.1',0));listener.listen(1);port=listener.getsockname()[1]
        client=socket.create_connection(('127.0.0.1',port),timeout=2)
        accepted,_=listener.accept()
        try:
            accepted.shutdown(socket.SHUT_WR)
            self.assertEqual(client.recv(1),b'')
            accepted.close();client.close();listener.close()
            # The server actively closed the connection; its socket can remain in TIME_WAIT.
            module.ensure_public_ports((port,))
        finally:
            accepted.close();client.close();listener.close()

    def test_certificate_version_gate(self):
        self.assertEqual(module.certbot_version('certbot 5.4.0\n'),'certbot 5.4.0')
        for version in ('certbot 5.3.9','certbot 2.9.0','something else'):
            with self.assertRaises(ValueError):module.certbot_version(version)

    def test_failed_reload_restores_old_configuration(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'nginx.conf';path.write_text('old')
            calls=[]
            def run(args,**kwargs):
                calls.append(args)
                return SimpleNamespace(returncode=1 if len(calls)==2 else 0,stdout=b'')
            with self.assertRaisesRegex(ValueError,'E_NGINX_RELOAD'): module.activate_config(path,'new','/nginx',run)
            self.assertEqual(path.read_text(),'old');self.assertEqual(len(calls),3)
    def test_failed_syntax_never_changes_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'nginx.conf';path.write_text('old')
            with self.assertRaisesRegex(ValueError,'E_NGINX_TEST'):
                module.activate_config(path,'invalid','/nginx',lambda *a,**k:SimpleNamespace(returncode=1,stdout=b''))
            self.assertEqual(path.read_text(),'old')
if __name__=='__main__': unittest.main()
