import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from harmony_delivery.sdk_layout import sdk_layout


class SdkLayoutTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def put(self, path):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b'fixture')
        return target

    def test_ide_layout_keeps_bundled_java_and_tools_directory(self):
        self.put('studio/tools/hvigor/bin/hvigorw.js')
        self.put('studio/jbr/bin/' + ('java.exe' if os.name == 'nt' else 'java'))
        self.put('studio/sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar')
        self.put('studio/sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar')
        layout = sdk_layout(self.root / 'studio')
        self.assertEqual(layout['hvigor'], self.root / 'studio/tools/hvigor/bin/hvigorw.js')
        self.assertEqual(layout['java'].parent, self.root / 'studio/jbr/bin')

    def test_linux_command_line_layout_requires_explicit_java_home(self):
        self.put('cli/hvigor/bin/hvigorw.js')
        self.put('cli/hvigor/hvigor-ohos-plugin/src/utils/decipher-util.js')
        self.put('cli/sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar')
        self.put('cli/sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar')
        java = self.put('jdk/bin/java')
        with patch.dict(os.environ, {'JAVA_HOME': str(self.root / 'jdk')}):
            layout = sdk_layout(self.root / 'cli')
        self.assertEqual(layout['java'], java)
        self.assertEqual(layout['decipher'], self.root / 'cli/hvigor/hvigor-ohos-plugin/src/utils/decipher-util.js')
        with patch.dict(os.environ, {'JAVA_HOME': 'relative-jdk'}):
            with self.assertRaises(ValueError):
                sdk_layout(self.root / 'cli')
        with patch.dict(os.environ, {'JAVA_HOME': str(self.root / 'missing')}):
            with self.assertRaises((OSError, ValueError)):
                sdk_layout(self.root / 'cli')


if __name__ == '__main__':
    unittest.main()
