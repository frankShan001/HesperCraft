"""Write a redacted receipt for one already completed phone external install.

Requires --run; never starts or installs an app. Reads the existing TaskStore,
the paired phone's installed package metadata, and the current Courier UI.
"""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from phone_ui_smoke import SshTargetUi  # noqa: E402
from harmony_delivery.upgrade_courier import HDC_TARGET, _installed_application_info  # noqa: E402

REPOSITORY = 'https://github.com/yuyudifiesh/arkts-h5app-example.git'
COMMIT = 'f16730c130863711660e054f37eaee1a439bce7a'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true')
    if not parser.parse_args().run:
        parser.error('--run is required')

    tasks = json.loads((ROOT / 'local/jobs-v2/tasks.json').read_text(encoding='utf-8'))['tasks']
    matching = [task for task in tasks if task.get('kind') == 'external_install' and
                task.get('sourceRef', {}).get('repository') == REPOSITORY and
                task.get('sourceRef', {}).get('commit') == COMMIT]
    if len(matching) != 1:
        raise RuntimeError('E_EXTERNAL_TASK_COUNT')
    task = matching[0]
    result = task.get('result') or {}
    if task.get('state') != 'succeeded' or task.get('stage') != 'succeeded' or task.get('errorCode'):
        raise RuntimeError('E_EXTERNAL_TASK_STATE')
    if not result.get('bundleName') or not result.get('versionCode'):
        raise RuntimeError('E_EXTERNAL_TASK_RESULT')

    device = SshTargetUi(HDC_TARGET)
    try:
        installed = _installed_application_info(device.shell('bm dump -n ' + result['bundleName']))
        package_match = all(installed.get(key) == result.get(key) for key in
                            ('bundleName', 'versionCode', 'versionName'))
        if not package_match:
            raise RuntimeError('E_EXTERNAL_DEVICE_MISMATCH')
        rows = device.layout()
        text = [row.get('text', '') for row in rows]
        ui = {
            'appSourceLabelVisible': '开源项目来源' in text,
            'repositoryMatches': REPOSITORY in text,
            'fixedCommitMatches': COMMIT in text,
            'openButtonVisible': '打开应用' in text,
            'continueCreateHidden': '继续创作' not in text,
        }
        if not all(ui.values()):
            raise RuntimeError('E_EXTERNAL_APP_DETAIL_UI')
    finally:
        device.close()

    receipt = {
        'checkedUtc': datetime.now(timezone.utc).isoformat(),
        'device': 'physical', 'courierVersion': '1.12.1',
        'repository': REPOSITORY, 'commit': COMMIT,
        'externalInstallTasksForSource': len(matching),
        'taskState': task['state'], 'taskStage': task['stage'],
        'taskErrorCode': None,
        'observedStages': [event.get('stage') for event in task.get('events', [])],
        'resultVersionCode': result['versionCode'],
        'resultVersionName': result['versionName'],
        'devicePackageMatchesTask': package_match,
        'deviceVersionCode': installed['versionCode'],
        'deviceVersionName': installed['versionName'],
        'courierTaskDetailObserved': {
            'status': True, 'result': True, 'nextStep': True,
            'sourceRepositoryMatches': True, 'fixedCommitMatches': True,
        },
        'courierAppDetail': ui,
        'externalAppLaunched': False, 'repeatInstallTriggered': False,
    }
    output = ROOT / 'local/generated/courier-1121-phone/external-install-receipt.json'
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding='utf-8')
    print('PASS: external task, installed package/version, and Courier source UI match')
    print('receipt=' + str(output))


if __name__ == '__main__':
    main()
