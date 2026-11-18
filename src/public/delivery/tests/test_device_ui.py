"""Local fixtures for Courier navigation diagnostics; no SSH or device access."""

import io
import json
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from harmony_delivery.diagnostics import device_ui


def courier_layout(items=None, bundle=device_ui.BUNDLE_NAME):
    if items is None:
        items = device_ui.NAV_ITEMS
    tab_nodes = [
        {'attributes': {'id': element_id, 'accessibilityText': label}}
        for label, element_id in items
    ]
    return {'children': [
        {'attributes': {'bundleName': bundle}, 'children': tab_nodes},
        {'attributes': {'bundleName': bundle}, 'children': []},
    ]}


class DeviceUiTests(unittest.TestCase):
    def test_explicit_firstconnect_foreground(self):
        bundle = 'com.harmonyfactory.courier.firstconnect'
        layout = courier_layout(bundle=bundle)
        self.assertTrue(device_ui.is_courier_foreground(layout, bundle))
        self.assertFalse(device_ui.is_courier_foreground(layout, 'com.example.courier'))
        from harmony_delivery import cli
        with patch.object(device_ui, 'main', return_value=0) as check:
            self.assertEqual(cli.main(['check-device-ui', '--bundle', bundle]), 0)
            check.assert_called_once_with(['--bundle', bundle])

    def test_navigation_ids_require_expected_label_on_same_node(self):
        layout = courier_layout()
        layout['children'].extend([
            {'attributes': {'text': label}} for label, _ in device_ui.NAV_ITEMS
        ])
        layout['children'].append({'attributes': {'id': 'nav-connection', 'text': 'private text'}})
        self.assertEqual(device_ui.navigation_ids(layout), device_ui.NAV_IDS)

    def test_main_checks_four_tabs_with_explicit_target_and_bundle(self):
        class Client:
            closed = False

            def close(self):
                self.closed = True

        client = Client()
        commands = []
        layout = courier_layout()

        def run(_client, command, **_kwargs):
            commands.append(command)
            return (json.dumps(layout) if '"cat ' in command else '', '')

        output = io.StringIO()
        with patch.object(device_ui, 'connect', return_value=client), \
             patch.object(device_ui, 'run', side_effect=run), redirect_stdout(output):
            result = device_ui.main([])
        self.assertEqual(result, 0)
        self.assertTrue(client.closed)
        self.assertEqual(len(commands), 3)
        self.assertIn('tconn ' + device_ui.HDC_TARGET, commands[0])
        for command in commands[1:]:
            self.assertIn(' -t ' + device_ui.HDC_TARGET + ' shell ', command)
        self.assertEqual(output.getvalue().count('导航：找到'), 4)
        self.assertIn('当前快递员界面：找到', output.getvalue())

    def test_missing_current_navigation_item_does_not_pass(self):
        items = device_ui.NAV_ITEMS[:-1]
        layout = courier_layout(items)

        class Client:
            def close(self):
                pass

        def run(_client, command, **_kwargs):
            return (json.dumps(layout) if '"cat ' in command else '', '')

        output = io.StringIO()
        with patch.object(device_ui, 'connect', return_value=Client()), \
             patch.object(device_ui, 'run', side_effect=run), redirect_stdout(output):
            result = device_ui.main([])
        self.assertEqual(result, 1)
        self.assertIn('我的导航：未找到', output.getvalue())
        self.assertIn('当前快递员界面：未确认', output.getvalue())

    def test_old_five_navigation_structure_does_not_pass(self):
        old_items = (('创作', 'nav-create'), ('应用', 'nav-apps'), ('发现', 'nav-discover'),
                     ('任务', 'nav-tasks'), ('设置', 'nav-settings'))
        layout = courier_layout(old_items)

        class Client:
            def close(self):
                pass

        def run(_client, command, **_kwargs):
            return (json.dumps(layout) if '"cat ' in command else '', '')

        output = io.StringIO()
        with patch.object(device_ui, 'connect', return_value=Client()), \
             patch.object(device_ui, 'run', side_effect=run), redirect_stdout(output):
            result = device_ui.main([])
        self.assertEqual(result, 1)
        self.assertIn('我的应用导航：未找到', output.getvalue())
        self.assertIn('我的导航：未找到', output.getvalue())
        self.assertIn('当前快递员界面：未确认', output.getvalue())

    def test_titles_matching_tab_names_do_not_count_as_navigation(self):
        layout = courier_layout(items=[])
        layout['children'] = [
            {'attributes': {'text': label}} for label, _ in device_ui.NAV_ITEMS
        ]
        self.assertEqual(device_ui.navigation_ids(layout), set())

    def test_other_foreground_bundle_does_not_pass(self):
        layout = courier_layout(bundle='com.example.other')
        self.assertFalse(device_ui.is_courier_foreground(layout))

    def test_remote_error_output_is_redacted(self):
        class Client:
            def close(self):
                pass

        output = io.StringIO()
        with patch.object(device_ui, 'connect', return_value=Client()), \
             patch.object(device_ui, 'run', side_effect=RuntimeError('private UI text')), \
             redirect_stdout(output):
            result = device_ui.main([])
        self.assertEqual(result, 1)
        self.assertNotIn('private UI text', output.getvalue())


if __name__ == '__main__':
    unittest.main()
