import contextlib
import hashlib
import io
import json
import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from harmony_delivery.signing import upgrade
from harmony_delivery import upgrade_courier

ACL = 'ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM'

class ArtifactTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.home = self.root / 'sdk'
        for name in ('jbr/bin/java.exe', 'jbr/bin/java', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar', 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar'):
            p = self.home / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b'tool')
        self.base, self.new = self.root / 'base.hap', self.root / 'new.hap'
        self.base.write_bytes(b'base')
        self.new.write_bytes(b'candidate')
        self.sha = hashlib.sha256(b'base').hexdigest()
        self.cert = ['same', 'same']
        self.ids = ['same', 'same']
        self.acls = [[], [ACL]]
        self.perms = [[], [ACL]]
        self.modes = [[], []]
        self.expired = [True, False]
        self.fail = False
        self.mutate = False
        self.same_version = False
        self.duplicate = False
        self.calls = []
        self.missing_trust = False
        self.trusts = [b'', b'']

    def run_tool(self, args, **kwargs):
        self.calls.append((args, kwargs))
        if self.fail:
            return subprocess.CompletedProcess(args, 1)
        i = int(Path(kwargs['cwd']).name)
        if 'verify-app' in args:
            Path(args[args.index('-outCertChain') + 1]).write_text(self.cert[i])
            Path(args[args.index('-outProfile') + 1]).write_text('profile')
            if self.mutate and i == 1:
                self.new.write_bytes(b'changed')
        elif 'verify-profile' in args:
            now = int(time.time())
            profile = {'type':'debug', 'bundle-info':{'bundle-name':'com.harmonyfactory.courier.firstconnect', 'app-identifier':self.ids[i]},
                       'validity':{'not-before':now-200, 'not-after':now-100 if self.expired[i] else now+200},
                       'acls':{'allowed-acls':self.acls[i]}}
            if self.duplicate and i == 1:
                payload = json.dumps(profile).replace('"type": "debug"', '"type": "debug", "type": "debug"')
                Path(args[args.index('-outFile') + 1]).write_text(json.dumps({'payload': payload}))
            else:
                Path(args[args.index('-outFile') + 1]).write_text(json.dumps(profile))
        else:
            out = Path(args[args.index('--out-path') + 1]); out.mkdir()
            (out/'pack.info').write_text(json.dumps({'summary':{'app':{'bundleName':'com.harmonyfactory.courier.firstconnect','version':{'name':getattr(self,'versions',['1','2'])[i], 'code':1 if self.same_version else i+1}}}}))
            (out/'module.json').write_text(json.dumps({'module':{'requestPermissions':[{'name':p} for p in self.perms[i]],
                'abilities':[{'backgroundModes':self.modes[i]}]}}))
            if not (self.missing_trust and i == 1):
                trust = out/'resources/rawfile/relay-trust.json'
                trust.parent.mkdir(parents=True)
                if hasattr(self,'forks') and self.forks[i]:
                    (trust.parent/'developer-version.json').write_text(json.dumps(self.forks[i]))
                trust.write_bytes(self.trusts[i] or json.dumps({'version':2,'host':'example.org','ca':'public-ca','serverCertSha256':'a'*64}).encode())
        return subprocess.CompletedProcess(args, 0)

    def check(self):
        with patch.object(upgrade.subprocess, 'run', side_effect=self.run_tool):
            return upgrade.verify_upgrade(self.base, self.new, self.sha, self.home, [ACL])

    def test_fork_retains_lineage_across_official_update(self):
        self.versions=['2.3.0.9','2.3.1.1']
        base=dict(lineage='a'*32,baseCommit='b'*40,baseVersion='2.3.0',revision=9,versionCode=1)
        self.forks=[base,dict(base,baseCommit='c'*40,baseVersion='2.3.1',revision=1,versionCode=2)]
        self.assertTrue(self.check()['verified'])
        self.forks[1]['lineage']='d'*32
        with self.assertRaises(upgrade.ArtifactError) as caught:
            self.check()
        self.assertEqual(caught.exception.code,'E_UPGRADE_FORK')
        self.versions[1]='2.3.1'
        with self.assertRaises(upgrade.ArtifactError) as caught:
            self.check()
        self.assertEqual(caught.exception.code,'E_UPGRADE_FORK')

    def test_command_line_tools_layout_uses_explicit_java_home(self):
        cli = self.root / 'command-line-tools'
        jdk = self.root / 'jdk'
        for file in (cli / 'hvigor/bin/hvigorw.js',
                     cli / 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar',
                     cli / 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar',
                     jdk / 'bin/java'):
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(b'tool')
        self.home = cli
        with patch.dict(os.environ, {'JAVA_HOME': str(jdk)}):
            self.assertTrue(self.check()['verified'])
        self.assertEqual(Path(self.calls[0][0][0]), jdk / 'bin/java')

    def test_pass_and_private_bounded_tools(self):
        result = self.check()
        self.assertTrue(result['verified'])
        self.assertEqual(result['versionCode'], 2)
        self.assertEqual(len(self.calls), 6)
        self.assertTrue(all(c[1]['shell'] is False and c[1]['timeout'] == 120 and c[1]['stdout'] == subprocess.DEVNULL for c in self.calls))
        self.assertTrue(all(not Path(c[1]['cwd']).exists() for c in self.calls))

    def test_package_over_old_64_mib_limit_keeps_identity_verification(self):
        with self.new.open('wb') as stream:
            stream.truncate(65 * 1024 * 1024)
        result = self.check()
        self.assertTrue(result['verified'])
        self.assertEqual(result['versionCode'], 2)
        self.assertEqual(len(self.calls), 6)

    def test_missing_or_changed_public_trust_blocks_courier_upgrade(self):
        self.missing_trust = True
        with self.assertRaises(upgrade.ArtifactError) as error:
            self.check()
        self.assertEqual(error.exception.code, 'E_UPGRADE_TRUST')
        self.missing_trust = False
        self.trusts[1] = json.dumps({'version':2,'host':'changed.example.org','ca':'public-ca','serverCertSha256':'a'*64}).encode()
        with self.assertRaises(upgrade.ArtifactError) as error:
            self.check()
        self.assertEqual(error.exception.code, 'E_UPGRADE_TRUST')

    def test_rejections(self):
        for field, value, code in [('cert', ['same','different'], 'E_UPGRADE_IDENTITY'), ('ids', ['same','different'], 'E_UPGRADE_IDENTITY'), ('acls', [[],[]], 'E_UPGRADE_ACL'), ('perms', [[],[]], 'E_UPGRADE_ACL'), ('expired', [True,True], 'E_UPGRADE_VALIDITY'), ('fail', True, 'E_UPGRADE_TOOL'), ('mutate', True, 'E_HAP_CHANGED'), ('same_version', True, 'E_UPGRADE_VERSION'), ('duplicate', True, 'E_UPGRADE_VERIFY_OUTPUT')]:
            with self.subTest(field=field):
                original = getattr(self, field); setattr(self, field, value)
                with self.assertRaises(upgrade.ArtifactError) as caught: self.check()
                self.assertEqual(caught.exception.code, code)
                setattr(self, field, original)
                self.new.write_bytes(b'candidate')

    def test_no_gate_means_no_connection(self):
        with patch.object(upgrade_courier.ssh, 'connect') as connect:
            with self.assertRaises(upgrade_courier.UpgradeError):
                upgrade_courier.dispatch_upgrade(self.new, '2', 2, self.root/'receipt', baseline_hap=self.base,
                    baseline_sha256='0'*64, deveco_home=self.home)
            connect.assert_not_called()

        with patch.object(upgrade_courier.ssh, 'connect') as connect:
            with self.assertRaises(TypeError):
                upgrade_courier.dispatch_upgrade(self.new, '2', 2, self.root/'receipt')
            connect.assert_not_called()

    def test_task_keeping_requires_acl_even_without_cli_flag(self):
        self.modes[1] = ['taskKeeping']
        self.acls[1] = []
        with patch.object(upgrade.subprocess, 'run', side_effect=self.run_tool):
            with self.assertRaises(upgrade.ArtifactError) as caught:
                upgrade.verify_upgrade(self.base, self.new, self.sha, self.home)
        self.assertEqual(caught.exception.code, 'E_UPGRADE_ACL')

    def test_relative_sdk_is_rejected(self):
        with self.assertRaises(upgrade.ArtifactError) as caught:
            upgrade.verify_upgrade(self.base, self.new, self.sha, 'relative/sdk')
        self.assertEqual(caught.exception.code, 'E_UPGRADE_SDK')

    def test_check_only_cli_success_and_rejection_never_connect(self):
        arguments = ['--check-only', '--hap', str(self.new), '--version', '2', '--version-code', '2',
                     '--baseline-hap', str(self.base), '--baseline-sha256', self.sha,
                     '--deveco-home', str(self.home), '--require-acl', ACL]
        with patch.object(upgrade.subprocess, 'run', side_effect=self.run_tool), \
             patch.object(upgrade_courier.ssh, 'connect') as connect, \
             contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(upgrade_courier.main(arguments), 0)
            self.assertTrue(json.loads(output.getvalue())['verified'])
            connect.assert_not_called()
        self.cert[1] = 'different'
        with patch.object(upgrade.subprocess, 'run', side_effect=self.run_tool), \
             patch.object(upgrade_courier.ssh, 'connect') as connect, \
             contextlib.redirect_stderr(io.StringIO()) as output:
            self.assertEqual(upgrade_courier.main(arguments), 1)
            self.assertIn('E_UPGRADE_IDENTITY', output.getvalue())
            connect.assert_not_called()
