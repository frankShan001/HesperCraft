#!/usr/bin/env python3
"""Isolated, single-owner first-phone IKEv2 service; run only on a fresh host."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys

BASE = Path('/var/lib/harmony-first-vpn')
CONFIG = BASE / 'swanctl.conf'
SERVICE = Path('/etc/systemd/system/harmony-first-vpn.service')
HOOK = Path('/opt/harmony-host/acme/config/renewal-hooks/deploy/harmony-first-vpn')
SCRIPT = Path('/opt/harmony-node/maintenance/first-connect-vpn.py')
CA_CANDIDATES = (Path('/etc/ssl/certs/ISRG_Root_X1.pem'), Path('/etc/ssl/certs/ISRG_Root_X2.pem'))
APPARMOR_ROOT = Path('/etc/apparmor.d')
SOCKET = 'unix:///run/harmony-first-vpn.vici'
POOL = '10.251.77.0/24'
GATEWAY = '10.251.77.1'


def call(args, *, data=None):
    env = os.environ.copy()
    env.pop('STRONGSWAN_CONF', None)
    p = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    if p.returncode:
        raise RuntimeError('command failed: ' + Path(args[0]).name)
    return p.stdout


def write(path, data, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = path.with_name(path.name + '.new')
    with open(tmp, 'wb') as f:
        os.fchmod(f.fileno(), mode)
        f.write(data if isinstance(data, bytes) else data.encode())
    os.replace(tmp, path)


def validate_address(value):
    ip = ipaddress.ip_address(value)
    if ip.version != 4 or not ip.is_global:
        raise ValueError('server must be a public IPv4 address')
    return str(ip)


def swan_config(ip, password):
    validate_address(ip)
    if not re.fullmatch(r'[A-Za-z0-9_-]{24,128}', password):
        raise ValueError('invalid secret')
    return f'''connections {{
  harmony-first {{
    version = 2
    pools = harmony-first
    local_addrs = %any
    send_cert = always
    local {{
      auth = pubkey
      certs = server.pem
      id = {ip}
    }}
    remote {{
      auth = eap-mschapv2
      eap_id = %any
    }}
    children {{
      bootstrap {{
        local_ts = {GATEWAY}/32
        remote_ts = dynamic
      }}
    }}
  }}
}}
pools {{
  harmony-first {{
    addrs = 10.251.77.2-10.251.77.254
  }}
}}
secrets {{
  eap-phone {{
    id = harmony-phone
    secret = {password}
  }}
}}
'''


def cert_material(ip):
    live = Path('/opt/harmony-host/acme/config/live') / validate_address(ip)
    cert = live / 'cert.pem'
    key = live / 'privkey.pem'
    chain = live / 'chain.pem'
    if not all(p.is_file() for p in (cert, key, chain)):
        raise RuntimeError('HTTPS certificate unavailable')
    call(['openssl', 'x509', '-in', str(cert), '-noout', '-checkend', '3600'])
    ca = None
    for candidate in CA_CANDIDATES:
        if not candidate.is_file():
            continue
        try:
            call(['openssl', 'verify', '-no-CApath', '-no-CAstore', '-verify_ip', ip, '-purpose', 'sslserver', '-CAfile', str(candidate), '-untrusted', str(chain), str(cert)])
            ca = candidate
            break
        except RuntimeError:
            continue
    if ca is None:
        raise RuntimeError('certificate chain or IP SAN verification failed')
    pub_cert = call(['openssl', 'x509', '-in', str(cert), '-pubkey', '-noout'])
    pub_key = call(['openssl', 'pkey', '-in', str(key), '-pubout'])
    if pub_cert != pub_key:
        raise RuntimeError('certificate private key mismatch')
    return cert.read_bytes(), key.read_bytes(), chain.read_bytes(), ca.read_bytes()


def refresh(ip, *, load=True):
    cert, key, chain, ca = cert_material(ip)
    # Validate all material before changing the active credential files.
    blocks = re.findall(rb'-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----', chain, re.S)
    if not blocks:
        raise RuntimeError('certificate chain empty')
    write(BASE / 'x509/server.pem', cert)
    write(BASE / 'private/server.pem', key)
    ca_dir = BASE / 'x509ca'
    for index, block in enumerate(blocks):
        write(ca_dir / f'intermediate-{index}.pem', block + b'\n')
    write(ca_dir / 'root.pem', ca)
    for old in ca_dir.glob('intermediate-*.pem'):
        if old.name not in {f'intermediate-{i}.pem' for i in range(len(blocks))}:
            old.unlink()
    write(BASE / 'public/root-ca.pem', ca, 0o644)
    if load:
        call(['swanctl', '--load-creds', '--clear', '--noprompt', '--file', str(CONFIG), '--uri', SOCKET])


def read_state():
    p = BASE / 'state.json'
    st = p.stat()
    if st.st_mode & 0o077 or st.st_uid != 0:
        raise RuntimeError('unsafe state permissions')
    data = json.loads(p.read_text())
    validate_address(data['server'])
    return data


def rotate_password():
    """Rotate only the first-connect VPN password; retain server and browser identity."""
    import time
    state = read_state()
    old = dict(state)
    alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
    state['password'] = ''.join(secrets.choice(alphabet) for _ in range(24))
    state['passwordChangedAt'] = int(time.time())
    write(CONFIG, swan_config(state['server'], state['password']))
    try:
        call(['swanctl', '--load-creds', '--clear', '--noprompt', '--file', str(CONFIG), '--uri', SOCKET])
        write(BASE / 'state.json', json.dumps(state))
    except Exception:
        write(CONFIG, swan_config(old['server'], old['password']))
        call(['swanctl', '--load-creds', '--clear', '--noprompt', '--file', str(CONFIG), '--uri', SOCKET])
        raise


def prepare(ip):
    ip = validate_address(ip)
    if os.geteuid() != 0:
        raise RuntimeError('root required')
    for command in ('swanctl', 'ip', 'openssl', 'systemctl', 'iptables', 'apparmor_parser'):
        if not shutil.which(command):
            raise RuntimeError('missing prerequisite: ' + command)
    daemon_path = shutil.which('charon-systemd')
    if not daemon_path:
        raise RuntimeError('missing charon-systemd')
    daemon = Path(daemon_path)
    swanctl = Path(shutil.which('swanctl'))
    cert_material(ip)
    if BASE.exists():
        state = read_state()
        if state['server'] != ip:
            raise RuntimeError('existing VPN server identity differs')
    else:
        for port in (500, 4500):
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                try:
                    s.bind(('0.0.0.0', port))
                except OSError:
                    raise RuntimeError('VPN UDP port already in use')
        routes = json.loads(call(['ip', '-j', 'route', 'show', 'table', 'all']))
        for route in routes:
            dst = route.get('dst', 'default')
            if dst != 'default':
                try:
                    if ipaddress.ip_network(dst, strict=False).overlaps(ipaddress.ip_network(POOL)):
                        raise RuntimeError('VPN pool overlaps existing route')
                except ValueError:
                    pass
        for path in (SERVICE, HOOK, SCRIPT):
            if path.exists():
                raise RuntimeError('refusing to overwrite existing host file')
        BASE.mkdir(mode=0o700, parents=True)
        state = {'server': ip, 'username': 'harmony-phone', 'password': secrets.token_urlsafe(32), 'pool': POOL, 'gateway': GATEWAY}
        write(BASE / 'state.json', json.dumps(state))
    os.chmod(BASE, 0o700)
    write(CONFIG, swan_config(ip, state['password']))
    refresh(ip, load=False)
    write(BASE / 'strongswan.conf', '''charon-systemd {
  load_modular = yes
  plugins {
    include /etc/strongswan.d/charon/*.conf
    vici {
      socket = unix:///run/harmony-first-vpn.vici
    }
  }
}
''')
    unit = f'''[Unit]
Description=Isolated first-phone IKEv2 service
After=network-online.target
Wants=network-online.target
[Service]
Type=notify
ExecStartPre=/usr/sbin/ip address replace {GATEWAY}/32 dev lo
ExecStartPre=/usr/bin/python3 {SCRIPT} firewall
ExecStart=/usr/bin/env STRONGSWAN_CONF={BASE}/strongswan.conf {daemon}
ExecStartPost=/usr/bin/env -u STRONGSWAN_CONF {swanctl} --load-all --noprompt --file {CONFIG} --uri {SOCKET}
Restart=on-failure
[Install]
WantedBy=multi-user.target
'''
    write(SERVICE, unit, 0o644)
    write(SCRIPT, Path(__file__).read_bytes(), 0o700)
    write(HOOK, f'''#!/bin/sh
set -eu
[ "${{RENEWED_LINEAGE:-}}" = "/opt/harmony-host/acme/config/live/{ip}" ] || exit 0
exec /usr/bin/python3 {SCRIPT} refresh
''', 0o700)
    configure_apparmor()
    call(['systemctl', 'daemon-reload'])
    call(['systemctl', 'enable', '--now', 'harmony-first-vpn.service'])
    # Clear stale certificates on an already-running dedicated daemon.
    refresh(ip)
    call(['swanctl', '--load-conns', '--file', str(CONFIG), '--uri', SOCKET])
    call(['swanctl', '--load-pools', '--file', str(CONFIG), '--uri', SOCKET])


APPARMOR_BEGIN = '# BEGIN harmony-first-vpn managed rules'
APPARMOR_END = '# END harmony-first-vpn managed rules'
APPARMOR_RULES = (APPARMOR_BEGIN + '\n'
                 '  /var/lib/harmony-first-vpn/** r,\n'
                 '  /run/harmony-first-vpn.vici rw,\n' + APPARMOR_END + '\n')


def configure_apparmor():
    """Preserve distribution profiles and unrelated local overrides."""
    for name in ('usr.sbin.swanctl', 'usr.sbin.charon-systemd'):
        profile = APPARMOR_ROOT / name
        local = APPARMOR_ROOT / 'local' / name
        if not profile.is_file() or not local.parent.is_dir():
            raise RuntimeError('required AppArmor profile missing')
        if profile.is_symlink() or local.is_symlink():
            raise RuntimeError('unsafe AppArmor profile path')
        if not re.search(r'(?:#include|include)\s*<local/' + re.escape(name) + r'>', profile.read_text(encoding='utf-8')):
            raise RuntimeError('AppArmor local include missing')
        current = local.read_text(encoding='utf-8') if local.exists() else ''
        start = current.find(APPARMOR_BEGIN)
        end = current.find(APPARMOR_END)
        if (start < 0) != (end < 0) or (start >= 0 and
                (end < start or current.count(APPARMOR_BEGIN) != 1 or current.count(APPARMOR_END) != 1)):
            raise RuntimeError('conflicting AppArmor managed block')
        if start >= 0:
            end += len(APPARMOR_END)
            if end < len(current) and current[end] == '\n':
                end += 1
            updated = current[:start] + APPARMOR_RULES + current[end:]
        else:
            updated = current + ('' if not current or current.endswith('\n') else '\n') + APPARMOR_RULES
        if updated != current:
            mode = (local.stat().st_mode & 0o777) if local.exists() else 0o644
            write(local, updated, mode)
        call(['apparmor_parser', '-r', '-T', str(profile)])


def firewall():
    """Install only dedicated pool rules; keep them in place if service stops."""
    if os.geteuid() != 0:
        raise RuntimeError('root required')
    read_state()
    iptables = shutil.which('iptables')
    if not iptables:
        raise RuntimeError('missing prerequisite: iptables')

    def ipt(*args):
        return call([iptables, '-w', *args]).decode('utf-8')

    chains = {
        'HARMONY_FVPN_IN': [
            '-m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT',
            '-p icmp -j ACCEPT',
            '-j DROP',
        ],
        'HARMONY_FVPN_FWD': ['-j DROP'],
    }
    for name, desired in chains.items():
        result = subprocess.run([iptables, '-w', '-S', name], stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE)
        if result.returncode:
            ipt('-N', name)
            existing = []
        else:
            lines = result.stdout.decode('utf-8').splitlines()
            existing = [line.removeprefix('-A ' + name + ' ') for line in lines if line.startswith('-A ' + name + ' ')]
        if existing != desired[:len(existing)]:
            raise RuntimeError('VPN firewall chain conflict')
        for rule in desired[len(existing):]:
            ipt('-A', name, *rule.split())
    for table, match, chain in (
        ('INPUT', '-s', 'HARMONY_FVPN_IN'),
        ('FORWARD', '-s', 'HARMONY_FVPN_FWD'),
        ('FORWARD', '-d', 'HARMONY_FVPN_FWD'),
    ):
        rule = f'-A {table} {match} {POOL} -j {chain}'
        current = [line for line in ipt('-S', table).splitlines() if line.startswith('-A ' + table + ' ')]
        # Keep all existing host rules; insert a pool-only guard ahead of them.
        guarded_prefix = []
        for line in current:
            if ' -j HARMONY_FVPN_' not in line:
                break
            guarded_prefix.append(line)
        if rule not in guarded_prefix:
            ipt('-I', table, '1', match, POOL, '-j', chain)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('prepare', 'refresh', 'check', 'status', 'firewall', 'rotate-password'))
    parser.add_argument('--server')
    args = parser.parse_args()
    try:
        if args.action == 'prepare':
            if not args.server:
                raise ValueError('--server required')
            prepare(args.server)
        elif args.action == 'rotate-password':
            rotate_password()
        elif args.action == 'firewall':
            firewall()
        elif args.action == 'refresh':
            refresh(read_state()['server'])
        elif args.action == 'check':
            state = read_state()
            cert_material(state['server'])
            call(['systemctl', 'is-active', '--quiet', 'harmony-first-vpn.service'])
            if b'harmony-first' not in call(['swanctl', '--list-conns', '--uri', SOCKET]):
                raise RuntimeError('VPN connection not loaded')
        else:
            read_state()
            call(['systemctl', 'is-active', '--quiet', 'harmony-first-vpn.service'])
        print(json.dumps({'ok': True, 'action': args.action}))
    except (OSError, ValueError, KeyError, RuntimeError) as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
