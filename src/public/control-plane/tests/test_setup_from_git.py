import hashlib
import importlib.util
import io
import os
from pathlib import Path
import sys
import tempfile
import socket
import subprocess
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile


class WizardFlowTests(unittest.TestCase):
    def setUp(self):
        script = Path(__file__).resolve().parents[1] / 'scripts/setup-from-git.py'
        spec = importlib.util.spec_from_file_location('setup_from_git', script)
        self.subject = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.subject)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)

    def test_interactive_wizard_collects_inputs_and_prints_console_banner(self):
        clt = self.base / 'clt.zip'
        with zipfile.ZipFile(clt, 'w') as files:
            files.writestr('clt/hvigor/bin/hvigorw.js', '')
            for name in ('hap-sign-tool.jar', 'app_unpacking_tool.jar'):
                files.writestr('clt/sdk/default/openharmony/toolchains/lib/' + name, '')
        expected_sha = hashlib.sha256(clt.read_bytes()).hexdigest()
        answers = iter(['n', '1.2.3.4', str(clt), expected_sha, 'ops@example.com', 'y', 'y'])
        out = io.StringIO()
        with patch.dict(os.environ, {'PATH': str(self.base)}), \
             patch('builtins.input', side_effect=lambda _: next(answers)), \
             patch('sys.stdout', out), \
             patch.object(self.subject, 'BASE', self.base / 'missing-install'), \
             patch.object(self.subject, 'detect_public_ipv4', return_value='1.2.3.4'), \
             patch.object(self.subject, 'run', return_value=('https://1.2.3.4', 'https://1.2.3.4:9443')) as run_call:
            self.subject.interactive_wizard()
        called_args, called_kwargs = run_call.call_args
        self.assertEqual(called_args[0].origin, 'https://1.2.3.4')
        self.assertEqual(called_args[0].clt_sha256, expected_sha)
        self.assertEqual(called_args[0].acme_email, 'ops@example.com')
        self.assertTrue(called_args[0].agree_acme_terms)
        self.assertTrue(called_kwargs['execute'])
        self.assertIn('https://1.2.3.4:9443/console/', out.getvalue())
        self.assertIn('666666', out.getvalue())

    def test_arm_materials_follow_target_architecture(self):
        arch, node, _, jdk, _, manifest, image = self.subject.runtime_materials('aarch64')
        self.assertEqual(arch, 'arm64')
        self.assertIn('linux-arm64', node)
        self.assertIn('aarch64_linux', jdk)
        self.assertNotEqual((manifest, image), self.subject.runtime_materials('x86_64')[-2:])


@unittest.skipUnless(sys.platform == 'linux', 'Linux installer')
class SourceInstallTests(unittest.TestCase):
    def setUp(self):
        script = Path(__file__).resolve().parents[1] / 'scripts/setup-from-git.py'
        spec = importlib.util.spec_from_file_location('setup_from_git', script)
        self.subject = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.subject)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)

    def test_sdk_must_include_the_compiler_and_signing_tools(self):
        archive = self.base / 'sdk.zip'
        with zipfile.ZipFile(archive, 'w') as files:
            files.writestr('clt/hvigor/bin/hvigorw.js', '')
        with self.assertRaisesRegex(ValueError, 'SDK'):
            self.subject.clt_root(archive)
        with zipfile.ZipFile(archive, 'a') as files:
            for name in ('hap-sign-tool.jar', 'app_unpacking_tool.jar'):
                files.writestr('clt/sdk/default/openharmony/toolchains/lib/' + name, '')
        self.assertEqual(self.subject.clt_root(archive), 'clt')

    def test_read_only_shell_detects_live_proxy_and_wizard_keeps_custom_origin(self):
        scripts = self.subject.HERE
        with socket.socket() as listener:
            try:
                listener.bind(('127.0.0.1', 9443))
            except OSError as exc:
                if exc.errno != 98: raise
            else:
                listener.listen()
            info = json.loads(subprocess.check_output(['bash', str(scripts/'install.sh'), '--inspect'], text=True))
            if info['listeningPorts'] is None:
                self.assertEqual(info['ingress'], 'verify-on-host')
            else:
                self.assertIn(9443, info['listeningPorts'])
                self.assertEqual(info['ingress'], 'existing-proxy')
        (self.base/'tcp6').write_text('sl local_address rem_address st\n0: 00000000:24E3 00000000:0000 0A\n')
        self.assertEqual(self.subject.module('inspect-host').listens(self.base), [9443])
        archive = self.base/'clt.zip'
        with zipfile.ZipFile(archive, 'w') as files:
            files.writestr('clt/hvigor/bin/hvigorw.js', '')
            for name in ('hap-sign-tool.jar','app_unpacking_tool.jar'):
                files.writestr('clt/sdk/default/openharmony/toolchains/lib/' + name, '')
        cli = self.base/'codebuddy'
        cli.write_text('#!/bin/sh\ntouch "' + str(self.base/'unexpected-execution') + '"\n')
        cli.chmod(0o755)
        answers = ['y','y','work.example.com','https://admin.example.com',str(archive),self.subject.digest(archive),'y']
        with patch.dict(os.environ, {'PATH': str(self.base)}), patch.object(self.subject.platform,'machine',return_value='x86_64'), \
             patch.object(self.subject,'BASE',self.base), patch.object(self.subject,'detect_public_ipv4',return_value=None), \
             patch('builtins.input',side_effect=answers), patch('sys.stdout',new_callable=io.StringIO), \
             patch.object(self.subject,'run',return_value=('https://work.example.com','https://admin.example.com')) as run:
            self.subject.interactive_wizard()
        args = run.call_args.args[0]
        self.assertEqual(args.proxy_origin,'https://admin.example.com')
        self.assertIsNone(args.acme_email)
        self.assertFalse(args.agree_acme_terms)
        self.assertTrue(args.skip_codearts_bundle)
        self.assertFalse((self.base/'unexpected-execution').exists())

    def test_retry_keeps_completed_inputs_bound_to_the_commit_and_sdk(self):
        args = SimpleNamespace(clt_sha256='1' * 64)
        with patch.object(self.subject, 'build_inputs', side_effect=OSError('offline')):
            with self.assertRaises(OSError):
                self.subject.source_inputs(self.base, args, 'rev1')
        self.assertEqual(list(self.base.iterdir()), [])

        def write_fixture(bundle, *_):
            (bundle / 'bundle-index.json').write_text('{}')

        with patch.object(self.subject, 'build_inputs', side_effect=write_fixture) as build:
            first = self.subject.source_inputs(self.base, args, 'rev1')
            self.assertEqual(self.subject.source_inputs(self.base, args, 'rev1'), first)
            with self.assertRaises(ValueError):
                self.subject.source_inputs(self.base, args, 'rev2')
            with self.assertRaises(ValueError):
                self.subject.source_inputs(self.base, SimpleNamespace(clt_sha256='2' * 64), 'rev1')
            build.assert_called_once()
