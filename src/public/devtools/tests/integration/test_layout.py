"""Reorganization checks for configuration and cloud-upload boundaries."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from harmony_delivery.config import WORKSPACE_ROOT
from harmony_delivery.project import iter_project_files


class LayoutTests(unittest.TestCase):
    def test_upload_includes_app_inputs_and_excludes_local_records(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            included = {
                'build-profile.json5', 'hvigorfile.ts', 'oh-package.json5',
                'entry/src/main/ets/pages/Index.ets',
                'AppScope/resources/base/media/icon.png', 'certs/example.cer',
                'material/example/input',
            }
            excluded = {
                '.env', 'local.properties', 'local/research/capture.flow',
                'src/public/relay/src/server.js', 'planning/note.md',
                'src/public/examples/other/build-profile.json5', 'entry/build/cache.txt',
                '.hvigor/cache.txt', 'entry/oh_modules/cache.txt',
            }
            for relative in included | excluded:
                file = root / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text('fixture', encoding='utf-8')
            actual = {relative for _, relative in iter_project_files(root)}
            self.assertEqual(actual, included)

    def test_invalid_app_path_fails_before_any_upload(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, 'E_PROJECT_PATH'):
                list(iter_project_files(directory))

    def test_python_package_configuration_outside_workspace(self):
        with tempfile.TemporaryDirectory() as directory:
            env_file = Path(directory) / 'test.env'
            env_file.write_text('SERVER_HOST=loopback-fixture\n', encoding='utf-8')
            code = (
                'import sys; from harmony_delivery.config import load_config, WORKSPACE_ROOT; '
                'assert load_config()["SERVER_HOST"] == "loopback-fixture"; '
                'assert str(WORKSPACE_ROOT) == sys.argv[1]; print("CONFIG_OK")'
            )
            env = {**os.environ, 'FACTORY_ENV_FILE': str(env_file)}
            env.pop('SERVER_HOST', None)
            env.pop('FACTORY_DELIVERY_ENV_FILE', None)
            result = subprocess.run(
                [sys.executable, '-c', code, str(WORKSPACE_ROOT)], cwd=directory,
                env=env, capture_output=True, text=True, timeout=10,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), 'CONFIG_OK')


if __name__ == '__main__':
    unittest.main()
