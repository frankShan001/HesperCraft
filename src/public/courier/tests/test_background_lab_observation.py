import json
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from background_lab_emulator import artifact_info, verify_install, read_ui, ObservationError, BUNDLE, install_response_allows_verification, is_lab_ui
import background_lab_emulator


class ObservationTest(unittest.TestCase):
    def test_explicit_zero_target_index_is_accepted(self):
        with patch.object(sys, 'argv', ['background_lab_emulator', '--project', 'lab',
                                      '--target-index', '0', '--output', 'result.json']), \
                patch.object(background_lab_emulator, 'observe', return_value=0) as observe:
            self.assertEqual(background_lab_emulator.main(), 0)
            self.assertEqual(observe.call_args.args[0].target_index, 0)

    def test_hap_identity_and_installed_version(self):
        with tempfile.TemporaryDirectory() as directory:
            hap = Path(directory) / 'entry-default-signed.hap'
            app = {'bundleName': BUNDLE, 'version': {'name': '1.0.0', 'code': 1}}
            with zipfile.ZipFile(hap, 'w') as archive:
                archive.writestr('pack.info', json.dumps({'summary': {'app': app}}))
            info = artifact_info(hap)
            self.assertEqual(len(info['sha256']), 64)
            self.assertTrue(verify_install(json.dumps({'applicationInfo': {'bundleName': BUNDLE, 'versionName': '1.0.0', 'versionCode': 1}}), info))
            self.assertFalse(verify_install(json.dumps({'applicationInfo': {'bundleName': BUNDLE, 'versionName': '1.0.0', 'versionCode': 2}}), info))
            app['bundleName'] = 'com.example.courier'
            with zipfile.ZipFile(hap, 'w') as archive:
                archive.writestr('pack.info', json.dumps({'summary': {'app': app}}))
            with self.assertRaises(ObservationError): artifact_info(hap)

    def test_install_result_and_background_ui(self):
        self.assertTrue(install_response_allows_verification('Install success'))
        self.assertTrue(install_response_allows_verification('App install successfully.'))
        self.assertTrue(install_response_allows_verification(''))
        for text in ('unsuccessful', 'success but error', 'success permission denied', 'success [Fail]'):
            self.assertFalse(install_response_allows_verification(text))
        self.assertTrue(is_lab_ui([{'text': 'SYSTEM ACL：granted　模式：未选择'},
                                   {'text': '启动 TASK_KEEPING'}]))
        self.assertFalse(is_lab_ui([{'text': '后台任务实验'}]))
        self.assertFalse(is_lab_ui([{'text': '桌面'}]))

    def test_ui_exposes_only_allowlisted_states_codes_and_numeric_reasons(self):
        rows = [{'text': 'SYSTEM ACL：granted　模式：TASK_KEEPING'},
                {'text': '系统任务状态：已暂停'}, {'text': '本地计时 tick：8（仅代表进程内计时）'},
                {'text': 'E_LAB_START (-201)：private text'},
                {'text': 'time 系统暂停 taskId=42 reason=-1'}, {'text': 'private data'}]
        state = read_ui(rows)
        self.assertEqual(state['acl'], 'granted')
        self.assertEqual(state['tick'], 8)
        self.assertEqual(state['errors'], ['E_LAB_START:-201'])
        self.assertEqual(state['reasons'], [{'event': 'suspend', 'reason': -1}])
        self.assertNotIn('private', json.dumps(state))
        self.assertNotIn('42', json.dumps(state))


if __name__ == '__main__': unittest.main()
