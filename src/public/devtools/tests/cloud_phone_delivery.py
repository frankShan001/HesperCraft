"""Explicit real-phone, cloud-only controlled delivery acceptance.

Read-only capture is the default. --submit sends exactly one phone request;
its receipt prevents duplicate submission. Private identifiers stay in local/.
"""
import argparse
import json
from pathlib import Path
import shlex
import sys
import time

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from harmony_delivery import ssh
from harmony_delivery.upgrade_courier import HDC_TARGET, _probe_device
from phone_ui_smoke import SshTargetUi, installed_identity

OUTPUT = ROOT / 'local/generated/cloud-phone-loop-20261104'
PROMPT = '创建一个极简倒计时应用：默认5分钟，显示大号剩余时间，提供开始/暂停、重置和1/3/5分钟切换；标题下标注“由云端工厂交付”。'


def snapshot(client):
    code = """import json,pathlib,subprocess
p=pathlib.Path('/opt/harmony-factory/node/local')
cfg=json.loads((p/'config/pipeline.json').read_text())
apps=json.loads((p/'jobs-v2/applications/apps.json').read_text())
tasks=json.loads((p/'jobs-v2/tasks.json').read_text())
a=next(x for x in apps['apps'] if x['appId']==cfg['defaultAppId'])
print(json.dumps({'app':a,'tasks':tasks['tasks'],'serviceActive':subprocess.run(['systemctl','is-active','harmony-foreman'],capture_output=True,text=True).stdout.strip()=='active'}))"""
    out, error = ssh.run(client, 'python3 -c ' + shlex.quote(code), timeout=20)
    if error.strip():
        raise RuntimeError('E_CLOUD_SNAPSHOT')
    return json.loads(out)


def write(name, value):
    OUTPUT.mkdir(parents=True, exist_ok=True)
    (OUTPUT / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--submit', action='store_true')
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    if args.submit and (OUTPUT / 'submission.json').exists():
        raise RuntimeError('E_ALREADY_SUBMITTED')
    ui = SshTargetUi(HDC_TARGET)
    try:
        _probe_device(ui.client, fast=True)
        state = snapshot(ui.client)
        if not state['serviceActive']:
            raise RuntimeError('E_CLOUD_EXECUTOR_OFFLINE')
        if any(t['state'] in ('queued', 'running') for t in state['tasks']):
            raise RuntimeError('E_CLOUD_BUSY')
        if not args.submit:
            ui.capture(OUTPUT, 'current')
            print(json.dumps({'captured': True, 'taskCount': len(state['tasks'])}))
            return
        app = state['app']
        before = installed_identity(ui, app['bundleName'])
        ui.click('nav-apps')
        rows = ui.wait(lambda rows: any(r.get('text') == app['name'] for r in rows), 20)
        ui.click_row(next(r for r in rows if r.get('text') == app['name']))
        rows = ui.wait(lambda rows: any(r.get('text') == '继续创作' for r in rows), 20)
        ui.click_row(next(r for r in rows if r.get('text') == '继续创作'))
        ui.wait(lambda rows: any(r.get('id') == 'prompt-input' for r in rows), 20)
        ui.fill('prompt-input', PROMPT)
        ui.capture(OUTPUT, 'before-send')
        # Persist the intent BEFORE the single click. Any ambiguous click outcome
        # must be inspected against TaskStore, never automatically retried.
        write('submission.json', {'submittedAt': time.time(), 'prompt': PROMPT,
              'appId': app['appId'], 'bundleName': app['bundleName'],
              'before': before, 'baselineTaskIds': [t['taskId'] for t in state['tasks']],
              'dispatch': 'intent_persisted'})
        ui.click('send-button')
        ui.capture(OUTPUT, 'submitted')
        end = time.monotonic() + 25
        while time.monotonic() < end:
            now = snapshot(ui.client)
            added = [t for t in now['tasks'] if t['taskId'] not in {t['taskId'] for t in state['tasks']}]
            if added:
                if len(added) != 1 or added[0].get('kind') != 'create' or added[0].get('appId') != app['appId']:
                    raise RuntimeError('E_TASK_SCOPE')
                write('accepted.json', added[0])
                print(json.dumps({'phoneSubmitted': True, 'cloudAccepted': True,
                                  'kind': added[0]['kind'], 'state': added[0]['state']}))
                return
            time.sleep(2)
        raise RuntimeError('E_TASK_ACCEPTANCE_UNCONFIRMED')
    finally:
        ui.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        safe = str(error)
        print(safe if safe.startswith('E_') and safe.replace('_', '').isalnum() else 'E_CLOUD_PHONE_ACCEPTANCE')
        raise SystemExit(1)
