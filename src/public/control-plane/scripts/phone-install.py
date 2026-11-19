"""Prepare a personal node for its owner's first Courier installation."""
import hashlib
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
from urllib.parse import urlsplit

SCRIPTS = Path(__file__).resolve().parent
UNIT = 'harmony-phone-install-prepare'
SERVICES = ('harmony-first-vpn', 'harmony-first-hdc', 'harmony-first-connect')
EXECUTOR = Path('/etc/harmony-node/executor.json')
ACME = Path('/opt/harmony-host/acme/settings.json')
STATE = Path('/var/lib/harmony-first-connect')
OWNER = Path('/etc/harmony-node/phone-install')


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


phone = module('first_phone', SCRIPTS.parent / 'first-connect/server.py')


def active(unit):
    return subprocess.run(['/usr/bin/systemctl', 'is-active', '--quiet', unit],
                          timeout=10, check=False).returncode == 0


def status(descriptor):
    origin = descriptor['apiBase'].removesuffix('/console/api/v1')
    host = urlsplit(origin).hostname
    try:
        address = ipaddress.IPv4Address(host or '')
        network = json.loads(ACME.read_text())
        if not address.is_global or network['identifier'] != host or origin != 'https://' + host:
            raise ValueError()
    except (OSError, ValueError, KeyError):
        return {'state': 'network'}
    executor = json.loads(EXECUTOR.read_text())
    tools = (Path(executor.get('sdkHome', '')) / 'sdk/default/openharmony/toolchains/hdc',
             Path(executor.get('foremanPython', '')), Path(executor.get('javaHome', '')) / 'bin/java')
    if not all(path.is_absolute() and path.is_file() for path in tools):
        return {'state': 'tools'}
    request = phone.read_private(OWNER / 'request.json', {})
    if request and request['descriptor'] != descriptor:
        return {'state': 'conflict'}
    if active(UNIT):
        return {'state': 'preparing'}
    if not request and any(p.exists() for p in (STATE, phone.VPN_BASE, Path('/var/lib/harmony-node/first-connect-build'))):
        return {'state': 'conflict'}
    outcome = phone.read_private(OWNER / 'result.json', {})
    if outcome.get('state') == 'ready' and all(active(unit) for unit in SERVICES):
        state = phone.read_private(STATE / 'state.json', {})
        if state.get('installation') == 'verified':
            return {'state': 'installed'}
        if any(expiry > time.time() for expiry in state.get('sessions', {}).values()):
            return {'state': 'scanned'}
        return {'state': 'ready'}
    if outcome.get('state') == 'ready':
        return {'state': 'service'}
    return outcome if outcome.get('state') == 'failed' else {'state': 'available'}


def install_vpn_dependencies():
    if shutil.which('swanctl') and shutil.which('charon-systemd'):
        return
    apt = shutil.which('apt-get')
    if not apt:
        raise ValueError('E_PHONE_VPN_PACKAGES')
    # A newly installed distribution daemon would otherwise claim both IKE ports
    # before the isolated service starts. Never mask or stop an existing unit.
    unit = 'strongswan.service'
    known = subprocess.run(['systemctl', 'show', '-p', 'LoadState', '--value', unit],
                           capture_output=True, text=True, timeout=10).stdout.strip()
    if known != 'not-found':
        raise ValueError('E_PHONE_VPN_PACKAGES')
    subprocess.run(['systemctl', 'mask', '--runtime', unit], check=True)
    try:
        subprocess.run([apt, 'install', '-y', '--no-install-recommends', 'charon-systemd',
                        'strongswan-swanctl', 'libcharon-extra-plugins', 'libstrongswan-extra-plugins'],
                       env={**os.environ, 'DEBIAN_FRONTEND': 'noninteractive'}, check=True, timeout=600)
    finally:
        subprocess.run(['systemctl', 'unmask', '--runtime', unit], check=True)
    # This service belongs to the package we just installed; the workspace uses its own unit.
    subprocess.run(['systemctl', 'disable', unit], check=True)


def prepare():
    request = phone.read_private(OWNER / 'request.json')
    descriptor = request['descriptor']
    origin = descriptor['apiBase'].removesuffix('/console/api/v1')
    host = urlsplit(origin).hostname
    step = 'E_PHONE_VPN_PACKAGES'
    try:
        install_vpn_dependencies()
        step = 'E_PHONE_VPN_SETUP'
        vpn = module('phone_vpn', SCRIPTS / 'first-connect-vpn.py')
        vpn.prepare(host)
        step = 'E_PHONE_PREPARE'
        deployment = module('phone_deploy', SCRIPTS / 'deploy-first-connect.py')
        app_id = 'app-' + hashlib.sha256(descriptor['nodeId'].encode()).hexdigest()[:16]
        deployment.remote_setup({'workshop': True, 'origin': origin, 'descriptor': descriptor, 'appId': app_id})
        phone.save(OWNER / 'result.json', {'state': 'ready'})
    except Exception:
        phone.save(OWNER / 'result.json', {'state': 'failed', 'code': step})
        raise


def handle(action, request):
    descriptor = request['descriptor']
    current = status(descriptor)
    if action == 'status':
        return current
    OWNER.mkdir(mode=0o700, exist_ok=True)
    st = OWNER.lstat()
    if OWNER.is_symlink() or st.st_uid != 0 or st.st_mode & 0o077:
        raise ValueError('E_PHONE_CONFIG')
    if action == 'start':
        with phone.invitation_lock(OWNER):
            current = status(descriptor)
            if current['state'] == 'service':
                subprocess.run(['/usr/bin/systemctl', 'start', '--no-block', *SERVICES], check=True, timeout=10)
                return {'state': 'preparing'}
            if current['state'] not in ('available', 'failed'):
                return current
            phone.save(OWNER / 'request.json', {'descriptor': descriptor})
            subprocess.run(['/usr/bin/systemd-run', '--quiet', '--collect', '--unit', UNIT,
                            '/usr/bin/python3', str(Path(__file__).resolve()), 'prepare'],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, check=True, timeout=12)
        return {'state': 'preparing'}
    if action != 'issue' or current['state'] != 'ready':
        return current
    # The helper checked the account and project immediately before this operation.
    account = request['account']
    with phone.invitation_lock(OWNER):
        previous = phone.read_private(OWNER / 'agc-seed.json', {})
        if previous and any(account[k] != previous[k] for k in ('clientId', 'projectId')):
            return {'state': 'conflict'}
        phone.save(OWNER / 'agc-seed.json', account)
    try:
        invite = phone.issue_invitation(STATE, 1, reuse=True, tickets=OWNER)
    except ValueError as exc:
        if str(exc) == 'E_PHONE_SESSION_ACTIVE':
            return {'state': 'scanned'}
        raise
    return {'state': 'issued', **invite}


if __name__ == '__main__':
    if sys.argv[1:] == ['prepare']:
        prepare()
    elif len(sys.argv) == 2 and sys.argv[1] in ('status', 'start', 'issue'):
        print(json.dumps(handle(sys.argv[1], json.load(sys.stdin))))
    else:
        sys.exit(2)
