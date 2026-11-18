"""Check a merged authorization/tool card against an isolated TLS fixture on an emulator."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from tls_emulator_smoke import (Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture,
                                bootstrap_files, isolated_project, build_fixture)
from market_emulator import exclusive

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/devtools/tests/integration'))
from support import Relay, Wire, stop_process


def main():
    out = ROOT / 'local/generated/merged-permission-1384-20261114/fixture'
    out.mkdir(parents=True, exist_ok=True)
    device = Emulator(str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'), target='127.0.0.1:5555')
    with exclusive(), Relay() as relay, temporary_fixture() as temp:
        if FIXTURE_BUNDLE in device.shell('bm dump -a'):
            raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
        port = 19151
        if ('tcp:' + str(port) + ' ') in device.run('fport', 'ls'):
            raise RuntimeError('E_FIXTURE_PORT_BUSY')
        with Wire(relay) as wire:
            credential = wire.pair(relay.invite())
        scope = {key: credential[key] for key in ('ownerId', 'deviceId')}
        project = isolated_project(temp, {**relay.trust, 'port': port}, bootstrap_files(temp, credential))
        hap = build_fixture(project)
        jobs, apps, work = temp / 'jobs', temp / 'apps', temp / 'work'
        for directory in (jobs, apps, work):
            directory.mkdir()
        session = {**scope, 'sessionId': 'merged-permission', 'title': '授权与执行合并验收', 'seq': 1,
                   'archived': False, 'boundToolId': 'codebuddy', 'hasMessages': True,
                   'selection': {'toolId': 'codebuddy', 'model': 'codebuddy-model',
                                 'profileId': 'codebuddy-fixture', 'snapshotSha256': 'a' * 64}}
        (jobs / 'sessions.json').write_text(json.dumps({'version': 1, 'seq': 1, 'sessions': [session]}), encoding='utf-8')
        env = {**os.environ, 'FIXTURE_SESSION_CLI': '1', 'FIXTURE_MERGED_PERMISSION': '1',
               'FIXTURE_TRACE': str(out / 'requests.jsonl'), 'FIXTURE_PROFILE': str(relay.foreman_profile),
               'FIXTURE_TASKS': str(jobs), 'FIXTURE_APPS': str(apps), 'FIXTURE_WORKSPACES': str(work),
               'FIXTURE_DEVECO': str(DEVECO), 'COURIER_UPDATE_MANIFEST': str(out / 'absent-update.json'),
               'COURIER_UPDATE_RECEIPT': str(out / 'receipt.json')}
        (out / 'requests.jsonl').write_text('', encoding='utf-8')
        log = (out / 'server.log').open('w', encoding='utf-8')
        server = subprocess.Popen(['node', str(ROOT / 'src/public/devtools/tests/workspace-emulator-server.js')],
                                  cwd=ROOT, env=env, stdout=log, stderr=log)
        installed = mapping = False

        def has(rows, identifier):
            return any(row.get('id') == identifier for row in rows)

        def capture(name):
            remote = '/data/local/tmp/merged-permission.jpeg'
            device.shell('snapshot_display -f ' + remote)
            device.run('file', 'recv', remote, str(out / (name + '.jpeg')))
            (out / (name + '.layout.json')).write_text(json.dumps(device.layout(), ensure_ascii=False), encoding='utf-8')

        try:
            time.sleep(1)
            assert server.poll() is None
            device.run('rport', 'tcp:' + str(port), 'tcp:' + str(relay.reg_port))
            mapping = True
            assert 'success' in device.run('install', '-r', str(hap)).lower()
            installed = True
            device.shell('aa start -b ' + FIXTURE_BUNDLE + ' -a EntryAbility')
            device.wait(lambda rows: has(rows, 'nav-create'), 30)
            device.click('nav-create')
            device.wait(lambda rows: has(rows, 'chat-session-open-merged-permission'), 25)
            device.click('chat-session-open-merged-permission')
            rows = device.wait(lambda rows: has(rows, 'tool-confirm-fixture-permission-allow'), 25)
            assert len([row for row in rows if row.get('id', '').startswith('agent-tool-')]) == 1
            assert not any(row.get('text') == '已选择' for row in rows)
            capture('pending')
            device.click('tool-confirm-fixture-permission-allow')
            rows = device.wait(lambda rows: any(row.get('text') == '已完成' for row in rows) and
                               not has(rows, 'tool-confirm-fixture-permission-allow'), 20)
            assert not has(rows, 'permission-record-fixture-permission')
            capture('completed-collapsed')
            tool = next(row['id'] for row in rows if row.get('id', '').startswith('agent-tool-'))
            device.click(tool)
            device.wait(lambda rows: has(rows, 'permission-record-fixture-permission') and
                        any(row.get('text') == '已允许本次操作' for row in rows), 20)
            capture('completed-details')
            calls = [json.loads(line) for line in (out / 'requests.jsonl').read_text(encoding='utf-8').splitlines()]
            assert len([call for call in calls if call['op'] == 'conversation.permission']) == 1
            result = {'passed': True, 'emulatorOnly': True, 'oneToolCard': True, 'inlinePermission': True,
                      'processedPermissionCollapsed': True, 'permissionVisibleInDetails': True,
                      'onePermissionSubmission': True, 'productionUntouched': True}
            (out / 'acceptance.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
            print(json.dumps(result))
        except Exception:
            capture('failure')
            raise
        finally:
            try:
                if installed:
                    device.run('uninstall', FIXTURE_BUNDLE)
                if mapping:
                    device.run('fport', 'rm', 'tcp:' + str(port), 'tcp:' + str(relay.reg_port))
            finally:
                stop_process(server)
                log.close()
                device.shell('aa start -b com.harmonyfactory.courier.firstconnect -a EntryAbility')


if __name__ == '__main__':
    main()
