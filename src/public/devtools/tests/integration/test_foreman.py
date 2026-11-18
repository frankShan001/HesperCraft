"""Loopback TLS end-to-end checks with isolated local task storage."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

from tests.integration.support import ROOT, Relay, Wire, stop_process


class ForemanTests(unittest.TestCase):
    @contextmanager
    def foreman(self, relay, directory):
        env = os.environ.copy()
        for key in ('FACTORY_ENV_FILE', 'FACTORY_DELIVERY_ENV_FILE', 'FACTORY_PAIRING_FILE', 'FACTORY_TASK_DIR', 'FACTORY_TASKS_DIR', 'PIPELINE_CONFIG_FILE',
                    'SERVER_HOST', 'REG_PORT', 'AI_PROVIDER', 'AI_CMD', 'AI_EXECUTABLE', 'AI_ARGS_JSON',
                    'AI_TIMEOUT', 'AI_WORKSPACE_DIR', 'LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'):
            env.pop(key, None)
        env_file = Path(directory) / 'empty.env'; env_file.write_text('', encoding='utf-8')
        env.update({'FACTORY_ENV_FILE': str(env_file), 'FACTORY_PAIRING_FILE': str(relay.foreman_profile),
                    'FACTORY_TASKS_DIR': str(Path(directory) / 'jobs'), 'AI_PROVIDER': 'echo'})
        process = subprocess.Popen(['node', str(ROOT / 'src/public/foreman/src/index.js')], cwd=directory, env=env,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try: yield process
        finally: stop_process(process)

    def send_chat(self, phone, request_id, text):
        phone.send_json('CHAT', {'version': 2, 'requestId': request_id, 'text': text, 'kind': 'chat', 'sessionId':'default'})

    def submit_online(self, phone, process, request_id, text):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            self.assertIsNone(process.poll(), 'Foreman exited during local startup')
            self.send_chat(phone, request_id, text)
            line = phone.line(('TASK ', 'CHAT-REPLY '))
            data = json.loads(line.split(' ', 1)[1])
            if line.startswith('TASK '): return data
            self.assertEqual(data.get('errorCode'), 'E_EXECUTOR_OFFLINE')
            time.sleep(.1)
        self.fail('Local Foreman did not become available')

    def terminal(self, phone, request_id, first=None):
        task = first
        while not task or task.get('state') not in ('succeeded', 'failed', 'interrupted'):
            task = json.loads(phone.line('TASK ')[5:])
            if task.get('requestId') != request_id: task = None
        return task

    def test_unicode_duplicate_and_restart_sync(self):
        demand = '测试中文 🧾\n保留换行和 emoji 😀'
        with Relay() as relay, tempfile.TemporaryDirectory() as directory, Wire(relay) as phone:
            phone.courier(relay)
            with self.foreman(relay, directory) as process:
                first = self.submit_online(phone, process, 'unicode-1', demand)
                result = self.terminal(phone, 'unicode-1', first)
                self.assertEqual(result['state'], 'succeeded')
                self.assertEqual(result['text'], demand)
                self.assertIn('模拟引擎', result['summary'])
                self.send_chat(phone, 'unicode-1', demand)
                duplicate = json.loads(phone.line('TASK ')[5:])
                self.assertEqual(duplicate['taskId'], result['taskId'])
                self.assertEqual(duplicate['seq'], result['seq'])
            with self.foreman(relay, directory) as process:
                synced = self.submit_online(phone, process, 'unicode-1', demand)
                self.assertEqual(synced['seq'], result['seq'])
                phone.send_json('SYNC', {'afterSeq': 0})
                item = json.loads(phone.line('TASK ')[5:])
                done = json.loads(phone.line('SYNC_DONE ')[10:])
                self.assertEqual(item['taskId'], result['taskId'])
                self.assertEqual(item['state'], 'succeeded')
                self.assertGreaterEqual(done['cursor'], item['seq'])

    def test_disconnected_courier_recovers_terminal_task(self):
        with Relay() as relay, tempfile.TemporaryDirectory() as directory, self.foreman(relay, directory) as process:
            with Wire(relay) as phone:
                credential = phone.courier(relay)
                first = self.submit_online(phone, process, 'offline-1', '离线后恢复')
                self.assertEqual(first['state'], 'queued')
            state = Path(directory) / 'jobs' / 'tasks.json'
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                if state.exists():
                    data = json.loads(state.read_text(encoding='utf-8'))
                    if data['tasks'][0]['state'] == 'succeeded': break
                time.sleep(.05)
            else: self.fail('Task did not finish while courier was offline')
            with Wire(relay) as phone:
                phone.auth(credential)
                phone.send_json('SYNC', {'afterSeq': 0})
                # Live frames written before the persisted terminal transition
                # may still arrive after reconnect. Assess the newest snapshot
                # through the sync barrier instead of assuming the first frame.
                latest = None
                while True:
                    line = phone.line(('TASK ', 'SYNC_DONE '))
                    if line.startswith('SYNC_DONE '): break
                    value = json.loads(line[5:])
                    if latest is None or value['seq'] > latest['seq']: latest = value
                self.assertIsNotNone(latest)
                item = latest
                self.assertEqual(item['requestId'], 'offline-1')
                self.assertEqual(item['state'], 'succeeded')


if __name__ == '__main__': unittest.main()
