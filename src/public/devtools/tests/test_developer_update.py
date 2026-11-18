"""Exercise the public developer workflow using an isolated upstream and fork."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

script = Path(__file__).resolve().parents[1] / 'scripts/developer-update.py'
spec = importlib.util.spec_from_file_location('developer_update',script)
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)


class DeveloperUpdateTests(unittest.TestCase):
    def test_conflict_and_local_revisions(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            upstream, fork = base/'upstream', base/'fork'
            upstream.mkdir()
            def identity(path):
                u.git(path,'config','user.name','Test')
                u.git(path,'config','user.email','test@example.invalid')
            u.git(upstream,'init','-b','main')
            identity(upstream)
            app = upstream/u.APP
            app.parent.mkdir(parents=True)
            def release(version, code):
                official = dict(version=version,versionCode=code)
                (upstream/u.MODULE/'official-version.json').write_text(json.dumps(official))
                app.write_text(json.dumps({'app':dict(versionName=version,versionCode=code)}))
                (upstream/'feature.txt').write_text(version)
                u.git(upstream,'add','.')
                u.git(upstream,'commit','-m',version)
                u.git(upstream,'tag','-a','v'+version,'-m',version)
                return u.git(upstream,'rev-parse','HEAD')
            first = release('2.3.0',100)
            u.git(base,'clone',str(upstream),str(fork))
            identity(fork)
            u.revise(fork,first,800,str(upstream))
            u.git(fork,'add','.')
            u.git(fork,'commit','-m','local revision')
            (fork/'feature.txt').write_text('developer')
            second = release('2.3.1',101)
            with self.assertRaises(ValueError):
                u.prepare(fork,'2.3.1',str(upstream))
            u.git(fork,'commit','-am','developer feature')
            head=u.git(fork,'rev-parse','HEAD')
            dest=base/'merge'
            dest.mkdir()
            with patch.object(u.tempfile,'mkdtemp',return_value=str(dest)):
                with self.assertRaises(subprocess.CalledProcessError):
                    u.prepare(fork,'2.3.1',str(upstream))
            self.assertEqual(u.git(fork,'rev-parse','HEAD'),head)
            self.assertEqual((fork/'feature.txt').read_text(),'developer')
            self.assertEqual(u.git(fork,'status','--porcelain'),'')
            self.assertIn('UU',u.git(dest,'status','--porcelain'))
            with self.assertRaises(subprocess.CalledProcessError):
                u.revise(fork,second,801,str(upstream))
            u.git(dest,'checkout','--ours','--',u.APP.as_posix())
            (dest/'feature.txt').write_text('developer + upstream')
            u.git(dest,'add','.')
            u.git(dest,'commit','-m','reviewed merge')
            u.revise(dest,second,801,str(upstream))
            record=json.loads((dest/u.FORK).read_text())
            self.assertEqual(record['baseCommit'],second)
            self.assertEqual(record['lineage'],json.loads((fork/u.FORK).read_text())['lineage'])
            self.assertEqual(json.loads((dest/u.APP).read_text())['app'],dict(versionName='2.3.1.1',versionCode=802))
