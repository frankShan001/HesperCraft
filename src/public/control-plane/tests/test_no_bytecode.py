import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPTS=Path(__file__).resolve().parents[1]/'scripts'

@unittest.skipUnless(sys.platform=='linux','Linux bootstrap module imports')
class NoBytecodeTests(unittest.TestCase):
    def test_importing_setup_and_upgrade_dependencies_does_not_generate_bytecode(self):
        for filename,call in (('upgrade-node.py',''),('setup-node.py',"module['load_module']('bootstrap-node')"),
                              ('prepare-setup.py',"module['module']('bootstrap-node')")):
            with self.subTest(filename=filename), tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                for name in ('upgrade-node.py','setup-node.py','prepare-setup.py','bootstrap-node.py'):
                    shutil.copyfile(SCRIPTS/name,root/name)
                code=("import runpy,sys; assert not sys.dont_write_bytecode; "
                      "module=runpy.run_path(sys.argv[1],run_name='test_import'); "+call)
                environment=dict(os.environ);environment.pop('PYTHONDONTWRITEBYTECODE',None)
                result=subprocess.run([sys.executable,'-c',code,str(root/filename)],env=environment,capture_output=True,text=True)
                self.assertEqual(result.returncode,0,result.stderr)
                self.assertFalse((root/'__pycache__').exists())

if __name__=='__main__':unittest.main()
