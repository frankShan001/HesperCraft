"""Read installed versions for explicitly managed bundles on the configured device.

No installation, credential changes or global HDC restart. A successful bundle
list is used only to disambiguate bm's generic missing-name error. A failed
device connection is unknown, never proof that an application is absent.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess
import sys
import time
from .secure_install import _installed_identity

BUNDLE = re.compile(r'^[A-Za-z][A-Za-z0-9_.]{2,255}$')
MISSING = re.compile(r'(?i)(?:bundle(?:\s+name|\s+info)?[^\n]*(?:not (?:found|exist)|does not exist)|not installed)')

def reconnect_once(run, connect, pause=time.sleep):
    attempted = False
    def initial(args):
        return args[:2] == ['shell', 'echo'] or (len(args) == 2 and args[0] == 'shell' and args[1].startswith('echo COURIER_INVENTORY_READY\n'))
    def checked(args):
        output = run(args)
        if initial(args) and 'COURIER_INVENTORY_READY' not in output:
            raise ValueError('E_DEVICE_OFFLINE')
        return output
    def guarded(args):
        nonlocal attempted
        try:
            return checked(args)
        except Exception:
            if attempted or not initial(args):
                raise
            attempted = True
            connect()
            deadline = time.monotonic() + 3
            for attempt in range(8):
                try:
                    return checked(args)
                except Exception:
                    if attempt == 7 or time.monotonic() >= deadline:
                        raise
                    pause(0.4)
    return guarded

def launch_target(output, bundle):
    document = json.loads(output[output.index('{'):])
    entry = document.get('entryModuleName')
    modules = document.get('hapModuleInfos')
    if not isinstance(entry, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.]{0,127}', entry) or not isinstance(modules, list):
        return {}
    candidates = [m for m in modules if isinstance(m, dict) and m.get('name') == entry and m.get('bundleName', bundle) == bundle]
    if len(candidates) != 1:
        return {}
    module = candidates[0]
    registered = module.get('abilityInfos')
    if not isinstance(registered, list):
        return {}
    available = [a for a in registered if isinstance(a, dict) and a.get('type') == 1 and a.get('enabled') is True
                 and (a.get('visible') is True or a.get('exported') is True)
                 and a.get('bundleName', bundle) == bundle and a.get('moduleName', entry) == entry
                 and isinstance(a.get('name'), str) and re.fullmatch(r'[A-Za-z][A-Za-z0-9_.]{0,255}', a['name'])]
    declared = [a for a in available if a['name'] == module.get('mainAbility')]
    home = [a for a in available if any(isinstance(s, dict) and isinstance(s.get('actions'), list)
            and isinstance(s.get('entities'), list) and 'ohos.want.action.home' in s['actions']
            and 'entity.system.home' in s['entities'] for s in (a.get('skills') if isinstance(a.get('skills'), list) else []))]
    # mainElement/mainAbility can be stale in third-party manifests. Never launch a name absent from registered abilities.
    choice = declared if len(declared) == 1 else home
    return {'moduleName': entry, 'abilityName': choice[0]['name']} if len(choice) == 1 else {}


def inspect_bundles(bundles, run):
    if not isinstance(bundles, list) or len(bundles) > 30 or any(not BUNDLE.fullmatch(b or '') for b in bundles):
        raise ValueError('E_DEVICE_INPUT')
    checked = datetime.now(timezone.utc).isoformat()
    # One authenticated tunnel round trip carries the name snapshot and all
    # bounded detail reads. Every output part is bound to its requested name.
    script = ('echo COURIER_INVENTORY_READY\n'
              'printf "\\nCOURIER_LIST_START\\n"\n'
              'bm dump -a\n'
              'printf "\\nCOURIER_LIST_END\\n"\n')
    if bundles:
        script += ('for courier_bundle in ' + ' '.join(dict.fromkeys(bundles)) + '; do '
                   'printf "\\nCOURIER_BUNDLE_START:%s\\n" "$courier_bundle"; '
                   'bm dump -n "$courier_bundle"; '
                   'printf "\\nCOURIER_BUNDLE_END:%s\\n" "$courier_bundle"; done')
    try:
        batch = run(['shell', script])
        if 'COURIER_INVENTORY_READY' not in batch or len(batch) > 8 * 1024 * 1024:
            raise ValueError('offline or oversized inventory')
    except Exception:
        return {'available': False, 'checkedAt': checked, 'code': 'E_DEVICE_OFFLINE', 'items': []}
    sections = re.findall(r'(?m)^COURIER_LIST_START\r?\n([\s\S]*?)\r?\nCOURIER_LIST_END\r?$', batch)
    names = None
    if len(sections) == 1:
        listing = sections[0]
        listed = set(re.findall(r'(?m)^\s*([A-Za-z][A-Za-z0-9_.]{2,255})\s*$', listing))
        if listed and not re.search(r'(?i)error|fail|denied', listing):
            names = listed
    items = []
    for bundle in dict.fromkeys(bundles):
        if names is not None and bundle not in names:
            items.append({'bundleName': bundle, 'state': 'absent'})
            continue
        pattern = r'(?m)^COURIER_BUNDLE_START:' + re.escape(bundle) + r'\r?\n([\s\S]*?)\r?\nCOURIER_BUNDLE_END:' + re.escape(bundle) + r'\r?$'
        parts = re.findall(pattern, batch)
        try:
            if len(parts) != 1:
                raise ValueError('missing or ambiguous detail')
            output = parts[0]
            try:
                name, code, version = _installed_identity(output, bundle)
                items.append({'bundleName': name, 'state': 'installed', 'versionCode': code, 'versionName': version, **launch_target(output, bundle)})
            except Exception:
                absent = bool(MISSING.search(output))
                if output.strip() == 'error: failed to get information and the parameters may be wrong.':
                    absent = names is not None and bundle not in names
                items.append({'bundleName': bundle, 'state': 'absent' if absent else 'unknown'})
        except Exception:
            items.append({'bundleName': bundle, 'state': 'unknown'})
    return {'available': True, 'checkedAt': checked, 'items': items}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--transport', choices=['local', 'ssh'], required=True)
    parser.add_argument('--hdc', required=True)
    parser.add_argument('--target', required=True)
    parser.add_argument('--bundle', action='append', default=[])
    parser.add_argument('--reconnect-loopback', action='store_true')
    a = parser.parse_args()
    client = None
    try:
        if a.reconnect_loopback and not (re.fullmatch(r'127\.0\.0\.1:\d{1,5}', a.target) and 1 <= int(a.target.rsplit(':', 1)[1]) <= 65535):
            raise ValueError('E_DEVICE_TARGET')
        if a.transport == 'ssh':
            from . import ssh
            from .upgrade_courier import HDC_TARGET, _remote_hdc
            if a.target != HDC_TARGET and not re.fullmatch(r'127\.0\.0\.1:12(?:0\d\d|1[01]\d|12[0-7])',a.target):
                raise ValueError('E_DEVICE_TARGET')
            client = ssh.connect()
            run = lambda args: _remote_hdc(client, ['-t', a.target, *args], timeout=8)
            connect = lambda: _remote_hdc(client, ['tconn', a.target], timeout=6)
        else:
            if not Path(a.hdc).is_absolute() or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,128}', a.target):
                raise ValueError('E_DEVICE_TARGET')
            def run(args):
                r = subprocess.run([a.hdc, '-t', a.target, *args], capture_output=True, text=True,
                                   encoding='utf8', errors='replace', timeout=8, shell=False)
                text = r.stdout + r.stderr
                if r.returncode or '[Fail]' in text or 'Permission denied' in text:
                    raise ValueError('E_DEVICE_OFFLINE')
                return text
            def connect():
                r = subprocess.run([a.hdc, 'tconn', a.target], capture_output=True, text=True,
                                   encoding='utf8', errors='replace', timeout=6, shell=False)
                if r.returncode or '[Fail]' in r.stdout + r.stderr:
                    raise ValueError('E_DEVICE_OFFLINE')
        if a.reconnect_loopback:
            run = reconnect_once(run, connect)
        result = inspect_bundles(a.bundle, run)
    except Exception:
        result = {'available': False, 'checkedAt': datetime.now(timezone.utc).isoformat(), 'code': 'E_DEVICE_OFFLINE', 'items': []}
    finally:
        if client:
            client.close()
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
