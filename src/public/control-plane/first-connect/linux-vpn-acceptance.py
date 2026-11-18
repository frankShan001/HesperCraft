#!/usr/bin/env python3
"""Root-only local IKEv2/EAP smoke test using an isolated network namespace."""
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time

BASE = Path('/var/lib/harmony-first-vpn')
SOCK = '/run/harmony-first-vpn-client-accept.vici'
MARK_BEGIN = '# BEGIN harmony-first-vpn local-acceptance'
MARK_END = '# END harmony-first-vpn local-acceptance'
PROFILES = ('usr.sbin.swanctl', 'usr.sbin.charon-systemd')


def run(args, *, check=True, timeout=30):
    env = os.environ.copy()
    env.pop('STRONGSWAN_CONF', None)
    p = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=timeout)
    if check and p.returncode:
        raise RuntimeError('command failed: ' + Path(args[0]).name)
    return p


def set_apparmor(enable, changed):
    for name in PROFILES:
        if not enable and name not in changed:
            continue
        profile = Path('/etc/apparmor.d') / name
        local = Path('/etc/apparmor.d/local') / name
        if local.is_symlink() or not profile.is_file() or not local.is_file():
            raise RuntimeError('AppArmor profile missing or unsafe')
        text = local.read_text(encoding='utf-8')
        start, end = text.find(MARK_BEGIN), text.find(MARK_END)
        if (start < 0) != (end < 0) or text.count(MARK_BEGIN) > 1 or text.count(MARK_END) > 1 or (start >= 0 and end < start):
            raise RuntimeError('AppArmor acceptance marker conflict')
        if enable:
            if start >= 0:
                raise RuntimeError('previous acceptance AppArmor rule remains')
            replacement = text + ('' if not text or text.endswith('\n') else '\n') + MARK_BEGIN + '\n  ' + SOCK + ' rw,\n' + MARK_END + '\n'
        else:
            if start < 0:
                continue
            end += len(MARK_END)
            if text[end:end + 1] == '\n':
                end += 1
            replacement = text[:start] + text[end:]
        temp = local.with_name(local.name + '.harmony-accept-tmp')
        if temp.exists() or temp.is_symlink():
            raise RuntimeError('AppArmor temporary file exists')
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, local.stat().st_mode & 0o777)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(replacement)
        os.replace(temp, local)
        if enable:
            changed.add(name)
        run(['apparmor_parser', '-r', '-T', str(profile)])


def write(path, data, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, 'wb') as f:
        f.write(data if isinstance(data, bytes) else data.encode())


def main():
    if os.geteuid() != 0:
        raise RuntimeError('root required')
    for cmd in ('ip', 'ping', 'swanctl', 'charon-systemd', 'apparmor_parser'):
        if not shutil.which(cmd):
            raise RuntimeError('missing prerequisite: ' + cmd)
    state_path = BASE / 'state.json'
    if state_path.is_symlink() or state_path.stat().st_mode & 0o077 or state_path.stat().st_uid != 0:
        raise RuntimeError('unsafe VPN state')
    state = json.loads(state_path.read_text(encoding='utf-8'))
    server_id = str(ipaddress.IPv4Address(state['server']))
    username, password = state['username'], state['password']
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', username) or not re.fullmatch(r'[a-zA-Z0-9_-]{24,128}', password):
        raise RuntimeError('invalid VPN identity')
    if Path(SOCK).exists():
        raise RuntimeError('acceptance socket already exists')
    lock = open('/run/harmony-first-vpn-accept.lock', 'a+')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    token = secrets.token_hex(4)
    namespace = 'hfva-' + token
    hostif, clientif = 'hfh' + token, 'hfc' + token
    # Random test-only /30 in benchmarking range; refuse any existing route overlap.
    n = secrets.randbelow(16384)
    subnet = ipaddress.ip_network((int(ipaddress.IPv4Address('198.18.0.0')) + n * 4, 30))
    host_ip, client_ip = str(subnet[1]), str(subnet[2])
    routes = json.loads(run(['ip', '-j', 'route', 'show', 'table', 'all']).stdout)
    for route in routes:
        dst = route.get('dst', 'default')
        if dst == 'default':
            continue
        try:
            network = ipaddress.ip_network(dst, strict=False)
        except ValueError:
            continue
        if network.version == 4 and network.overlaps(subnet):
            raise RuntimeError('acceptance subnet already routed')
    temp = Path(tempfile.mkdtemp(prefix='acceptance-', dir=BASE))
    os.chmod(temp, 0o700)
    ns_created = link_created = aa_started = False
    aa_changed = set()
    ns_inode = link_index = socket_inode = None
    proc = None
    try:
        write(temp / 'x509ca/root.pem', (BASE / 'public/root-ca.pem').read_bytes())
        write(temp / 'strongswan.conf', f'''charon-systemd {{
  load_modular = yes
  plugins {{
    include /etc/strongswan.d/charon/*.conf
    vici {{
      socket = unix://{SOCK}
    }}
  }}
}}
''')
        conf = temp / 'swanctl.conf'
        write(conf, f'''connections {{
  acceptance {{
    version = 2
    remote_addrs = {host_ip}
    vips = 0.0.0.0
    local {{
      auth = eap-mschapv2
      eap_id = {username}
    }}
    remote {{
      auth = pubkey
      id = {server_id}
    }}
    children {{
      acceptance-child {{
        remote_ts = 10.251.77.1/32
      }}
    }}
  }}
}}
secrets {{
  eap-client {{
    id = {username}
    secret = {password}
  }}
}}
''')
        # Mark before attempting so partial profile changes are also unwound.
        aa_started = True
        set_apparmor(True, aa_changed)
        run(['ip', 'netns', 'add', namespace]); ns_created = True
        ns_inode = (Path('/run/netns') / namespace).stat().st_ino
        run(['ip', 'link', 'add', hostif, 'type', 'veth', 'peer', 'name', clientif]); link_created = True
        link_index = json.loads(run(['ip', '-j', 'link', 'show', 'dev', hostif]).stdout)[0]['ifindex']
        run(['ip', 'link', 'set', clientif, 'netns', namespace])
        run(['ip', 'address', 'add', host_ip + '/30', 'dev', hostif])
        run(['ip', 'link', 'set', hostif, 'up'])
        run(['ip', '-n', namespace, 'link', 'set', 'lo', 'up'])
        run(['ip', '-n', namespace, 'addr', 'add', client_ip + '/30', 'dev', clientif])
        run(['ip', '-n', namespace, 'link', 'set', clientif, 'up'])
        proc = subprocess.Popen(['ip', 'netns', 'exec', namespace, 'env',
                                 'STRONGSWAN_CONF=' + str(temp / 'strongswan.conf'),
                                 shutil.which('charon-systemd')], stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, start_new_session=True)
        deadline = time.monotonic() + 15
        while not Path(SOCK).exists():
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError('isolated IKE daemon failed to start')
            time.sleep(0.1)
        socket_stat = os.lstat(SOCK)
        if not stat.S_ISSOCK(socket_stat.st_mode) or socket_stat.st_uid != 0:
            raise RuntimeError('unsafe acceptance socket')
        socket_inode = socket_stat.st_ino
        uri = 'unix://' + SOCK
        cmd = ['ip', 'netns', 'exec', namespace, 'swanctl']
        run(cmd + ['--load-all', '--noprompt', '--file', str(conf), '--uri', uri])
        run(cmd + ['--initiate', '--child', 'acceptance-child', '--timeout', '20', '--uri', uri], timeout=25)
        sas = run(cmd + ['--list-sas', '--uri', uri]).stdout.decode('utf-8', 'replace')
        if 'ESTABLISHED' not in sas or 'INSTALLED' not in sas:
            raise RuntimeError('IKE or child SA not established')
        addresses = json.loads(run(['ip', '-n', namespace, '-j', 'addr', 'show']).stdout)
        found = any(ipaddress.ip_address(a['local']) in ipaddress.ip_network('10.251.77.0/24')
                    for interface in addresses for a in interface.get('addr_info', [])
                    if a.get('family') == 'inet')
        if not found:
            raise RuntimeError('VPN lease not assigned')
        run(['ip', 'netns', 'exec', namespace, 'ping', '-c', '1', '-W', '3', '10.251.77.1'], timeout=8)
        result = {'handshake': 'passed', 'authentication': 'passed', 'lease': 'passed', 'route_ping': 'passed'}
    finally:
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill(); proc.wait(timeout=5)
        if socket_inode is not None:
            try:
                socket_stat = os.lstat(SOCK)
            except FileNotFoundError:
                pass
            else:
                if stat.S_ISSOCK(socket_stat.st_mode) and socket_stat.st_uid == 0 and socket_stat.st_ino == socket_inode:
                    os.unlink(SOCK)
        if ns_created:
            path = Path('/run/netns') / namespace
            if path.exists() and path.stat().st_ino == ns_inode:
                run(['ip', 'netns', 'delete', namespace], check=False)
        if link_created:
            link_probe = run(['ip', '-j', 'link', 'show', 'dev', hostif], check=False)
            if link_probe.returncode == 0 and json.loads(link_probe.stdout)[0]['ifindex'] == link_index:
                run(['ip', 'link', 'delete', hostif], check=False)
        if aa_started:
            set_apparmor(False, aa_changed)
        shutil.rmtree(temp)
        lock.close()
    print(json.dumps(result))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}), file=sys.stderr)
        sys.exit(1)
