#!/usr/bin/env python3
"""Explicit SSH deployment of first-phone bootstrap to an owner's test node.

Password is read from stdin; account credentials are read from a private env
file and never logged. Does not use a phone, old Relay, or local HDC.
"""
import argparse
import base64
import hashlib
import inspect
import io
import json
import os
from pathlib import Path
import secrets
import sys
import tarfile


def remote_setup(config):
    import importlib.util
    import json
    import os
    from pathlib import Path
    import subprocess
    import sys
    import tarfile

    def command(args, **kw):
        p = subprocess.run(args, capture_output=True, timeout=1100, **kw)
        if p.returncode:
            # Command stderr can contain signing or account context: never forward it.
            raise RuntimeError('E_PREPARE_' + Path(args[0]).name.replace('-', '_').upper())
        return p.stdout

    def write(file, value, mode=0o600, uid=0, gid=0):
        p = Path(file)
        if p.is_symlink():
            raise RuntimeError('E_PATH')
        import tempfile
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=p.parent, delete=False) as output:
            temp = Path(output.name)
            try:
                output.write(json.dumps(value) if isinstance(value, dict) else value)
                output.flush()
                os.fchmod(output.fileno(), mode)
                os.fchown(output.fileno(), uid, gid)
                os.fsync(output.fileno())
                temp.replace(p)
            finally:
                temp.unlink(missing_ok=True)

    private = Path('/var/lib/harmony-first-connect')
    private.mkdir(mode=0o700, exist_ok=True)
    if private.is_symlink():
        raise RuntimeError('E_PATH')
    root = Path('/opt/harmony-node/first-connect')
    root.mkdir(mode=0o755, exist_ok=True)
    if root.is_symlink():
        raise RuntimeError('E_PATH')
    repo = Path('/opt/harmony-factory/node')
    # Explicitly allow only the new module and the reviewed signing files.
    workshop = config.get('workshop') is True
    if workshop:
        import shutil
        for name in ('server.py', 'index.html', 'styles.css', 'app.js'):
            shutil.copyfile(repo / 'src/public/control-plane/first-connect' / name, root / name)
    else:
        with tarfile.open('/root/harmony-first-connect.tar.gz', 'r:gz') as archive:
            for member in archive.getmembers():
                name = Path(member.name)
                if member.isdir():
                    continue
                if not member.isfile() or name.is_absolute() or '..' in name.parts:
                    raise RuntimeError('E_ARCHIVE')
                if member.name.startswith('first-connect/'):
                    target = root / str(name.relative_to('first-connect'))
                elif member.name in ('src/public/delivery/harmony_delivery/signing/agc.py',
                                      'src/public/delivery/harmony_delivery/signing/agc_crypto.py',
                                      'src/public/delivery/harmony_delivery/signing/agc_http.py',
                                      'src/public/delivery/harmony_delivery/signing/first_courier.py'):
                    target = repo / name
                elif member.name == 'public-https.py':
                    target = Path('/opt/harmony-node/maintenance/public-https.py')
                else:
                    raise RuntimeError('E_ARCHIVE')
                if target.is_symlink() or any(parent.is_symlink() for parent in target.parents):
                    raise RuntimeError('E_PATH')
                target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
                target.write_bytes(archive.extractfile(member).read())
                os.chmod(target, 0o644)
    executor = json.loads(Path('/etc/harmony-node/executor.json').read_text())
    uid, gid = executor['foremanUid'], executor['foremanGid']
    build = Path('/var/lib/harmony-node/first-connect-build')
    build.mkdir(mode=0o700, exist_ok=True)
    if workshop:
        # Keep the parent of the privileged configuration and account files root-owned.
        owner = build.lstat()
        if build.is_symlink() or owner.st_uid != 0 or owner.st_mode & 0o022:
            raise RuntimeError('E_PHONE_BUILD_DIRECTORY')
        os.chmod(build, 0o711)
        for name in ('workspaces', 'signing'):
            folder = build / name
            folder.mkdir(mode=0o700, exist_ok=True)
            if folder.is_symlink() or not folder.is_dir():
                raise RuntimeError('E_PHONE_BUILD_DIRECTORY')
            os.chown(folder, uid, gid)
        source = repo / 'src/public/courier'
    else:
        os.chown(build, uid, gid)
        for name in ('source', 'workspaces', 'signing'):
            folder = build / name
            folder.mkdir(mode=0o700, exist_ok=True)
            os.chown(folder, uid, gid)
        with tarfile.open('/root/harmony-first-courier-source.tar.gz', 'r:gz') as archive:
            for member in archive.getmembers():
                name = Path(member.name)
                if not member.isfile() or name.is_absolute() or '..' in name.parts:
                    raise RuntimeError('E_SOURCE_ARCHIVE')
                target = build / 'source' / name
                if target.is_symlink() or any(parent.is_symlink() for parent in target.parents):
                    raise RuntimeError('E_PATH')
                target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                target.write_bytes(archive.extractfile(member).read())
                os.chown(target, uid, gid)
                os.chmod(target, 0o600)
        for base, dirs, _ in os.walk(build / 'source'):
            for name in dirs:
                os.chown(Path(base) / name, uid, gid)
        source = build / 'source'
    if not workshop:
        write(private / 'agc-seed.json', config['agc'])
    env = {**os.environ, 'PYTHONPATH': str(repo / 'src/public/delivery'),
           'HOME': executor['foremanHome'], 'PYTHONDONTWRITEBYTECODE': '1'}
    sdk = executor['sdkHome']
    node_path = Path(executor['trustedNodeBin'])
    node_bin = str(node_path if node_path.is_dir() else node_path.parent)
    py = executor['foremanPython']
    build_config_path = private / 'build-config.json'
    if build_config_path.exists():
        build_config = json.loads(build_config_path.read_text())
        project = build_config['project']
        build_config['nodeBin'] = node_bin
        write(build_config_path, build_config)
    else:
        staged = command([py, '-m', 'harmony_delivery.signing.first_courier'],
            input=json.dumps({'op': 'stage', 'source': str(source),
                **({'workshop': True, 'appId': config['appId']} if workshop else {}),
                'workspaceRoot': str(build / 'workspaces'), 'descriptor': config['descriptor']}).encode(),
            env=env, user=uid, group=gid, extra_groups=[])
        result = json.loads(staged)
        if not result.get('ok'):
            raise RuntimeError(result.get('code', 'E_STAGE'))
        project = result['data']['project']
        if workshop and (project != str(build / 'workspaces/apps' / config['appId'])
                         or result['data']['bundleName'] != 'com.harmonyfactory.courier.n' + config['appId'][4:]):
            raise RuntimeError('E_PHONE_IDENTITY')
        build_config = {'uid': uid, 'gid': gid, 'python': py, 'pythonPath': str(repo / 'src/public/delivery'),
            'home': executor['foremanHome'], 'nodeBin': node_bin, 'javaHome': executor['javaHome'],
            'sdkHome': sdk, 'project': project, 'workspaceRoot': str(build / 'workspaces'),
            'privateRoot': str(build / 'signing'), 'agcConfig': str(build / 'agc-signing.json')}
        if workshop:
            build_config['bundleName'] = result['data']['bundleName']
        write(build_config_path, build_config)
    warmup = {'op': 'warmup', 'project': project, 'workspaceRoot': str(build / 'workspaces'),
              'devecoHome': sdk, 'nodeExecutable': node_bin + '/node',
              'javaHome': executor['javaHome'], 'home': executor['foremanHome']}
    result = command([py, '-m', 'harmony_delivery.signing.first_courier'],
        input=json.dumps(warmup).encode(), env=env, user=uid, group=gid, extra_groups=[])
    if json.loads(result).get('ok') is not True:
        raise RuntimeError('E_WARMUP')
    write(private / 'warmup-receipt.json', json.loads(result)['data'])
    hdc = sdk + '/sdk/default/openharmony/toolchains/hdc'
    command(['/usr/bin/python3', str(root / 'server.py'), 'init', '--origin', config['origin'], '--hdc', hdc,
             *(['--bundle', build_config['bundleName']] if workshop else [])])
    # HDC server is separate, uses a new HOME and does not replace existing HDC.
    home = private / 'hdc-home'
    home.mkdir(mode=0o700, exist_ok=True)
    write('/etc/systemd/system/harmony-first-hdc.service', f'''[Unit]
Description=Independent first-phone HDC host
After=network.target
[Service]
Type=simple
Environment=HOME={home}
Environment=LD_LIBRARY_PATH={Path(hdc).parent}
Environment=OHOS_HDC_SERVER_PORT=18710
WorkingDirectory={home}
ExecStart={hdc} -s 127.0.0.1:18710 -m
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths={private}
[Install]
WantedBy=multi-user.target
''', 0o644)
    write('/etc/systemd/system/harmony-first-connect.service', f'''[Unit]
Description=First-phone enrollment web coordinator
After=network.target harmony-first-vpn.service harmony-first-hdc.service
[Service]
Type=simple
ExecStart=/usr/bin/python3 {root}/server.py serve
Restart=on-failure
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths={private} {build} {executor['foremanHome']} /tmp{" /etc/harmony-node/phone-install" if workshop else ""}
[Install]
WantedBy=multi-user.target
''', 0o644)
    extra = Path('/etc/harmony-node/mobile-ingress.d')
    extra.mkdir(mode=0o700, exist_ok=True)
    write(extra / 'first-connect.conf', '''location /first-connect/ {
    proxy_pass http://127.0.0.1:18765;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    client_max_body_size 2k;
    limit_except GET POST { deny all; }
}
''')
    # Retain legacy config validation and certificate-renewal support.
    p = str(repo / 'src/public/control-plane/scripts/public-https.py') if workshop else '/opt/harmony-node/maintenance/public-https.py'
    spec = importlib.util.spec_from_file_location('https_config', p)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    settings = json.loads(Path('/opt/harmony-host/acme/settings.json').read_text())
    nginx = Path('/etc/harmony-node/https-nginx.conf')
    module.require_managed_config(nginx, settings['identifier'], settings['mobilePort'])
    import re
    old = nginx.read_text()
    cert = re.search(r'ssl_certificate (\S+);', old).group(1)
    new = module.nginx_config(settings['identifier'], certificate=cert,
        key=cert.replace('/fullchain.pem', '/privkey.pem'), mobile_port=settings['mobilePort'])
    module.activate_config(nginx, new, '/usr/sbin/nginx', subprocess.run)
    command(['/usr/bin/systemctl', 'daemon-reload'])
    command(['/usr/bin/systemctl', 'enable', '--now', 'harmony-first-hdc.service', 'harmony-first-connect.service'])
    command(['/usr/bin/systemctl', 'restart', 'harmony-first-connect.service'])
    if not workshop:
        command(['/usr/bin/python3', str(root / 'server.py'), 'issue', '--hours', '12'])
    print(json.dumps({'prepared': True, 'unsignedBuild': 'passed', 'vpn': 'separate', 'oldCourierUsed': False}))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', required=True)
    parser.add_argument('--known-hosts', required=True)
    parser.add_argument('--private-env', required=True)
    parser.add_argument('--selection', required=True)
    parser.add_argument('--project-index', type=int, required=True)
    parser.add_argument('--descriptor', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    import paramiko
    repo = Path(__file__).resolve().parents[4]
    output = Path(args.output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    credentials = {}
    for line in Path(args.private_env).read_text(encoding='utf-8-sig').splitlines():
        key, sep, value = line.partition('=')
        if sep:
            credentials[key.strip()] = value.strip().strip('"').strip("'")
    project = json.loads(Path(args.selection).read_text(encoding='utf-8'))['projects'][args.project_index]
    config = {'origin': 'https://' + args.host, 'descriptor': json.loads(Path(args.descriptor).read_text(encoding='utf-8')),
              'agc': {'version': 1, 'clientId': credentials['AGC_CLIENT_ID'],
                      'clientSecret': credentials['AGC_CLIENT_SECRET'], 'projectId': str(project['projectId'])}}
    password = sys.stdin.readline().rstrip('\r\n')
    client = paramiko.SSHClient()
    client.load_host_keys(args.known_hosts)
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    client.connect(args.host, username='root', password=password, timeout=15, auth_timeout=15)
    with tarfile.open(output / 'harmony-first-connect.tar.gz', 'w:gz') as archive:
        for file in (repo / 'src/public/control-plane/first-connect').iterdir():
            if file.is_file() and file.name in ('server.py', 'index.html', 'app.js', 'styles.css'):
                archive.add(file, arcname='first-connect/' + file.name)
        archive.add(repo / 'src/public/control-plane/scripts/public-https.py', arcname='public-https.py')
        for name in ('agc.py', 'agc_crypto.py', 'agc_http.py', 'first_courier.py'):
            archive.add(repo / 'src/public/delivery/harmony_delivery/signing' / name,
                        arcname='src/public/delivery/harmony_delivery/signing/' + name)
    sys.path.insert(0, str(repo / 'src/public/delivery'))
    from harmony_delivery.signing.first_courier import _SOURCE_FILES, _SOURCE_TREES
    source = repo / 'src/public/courier'
    with tarfile.open(output / 'harmony-first-courier-source.tar.gz', 'w:gz') as archive:
        for name in (*_SOURCE_FILES, 'build-profile.example.json5'):
            archive.add(source / name, arcname=name)
        for tree in _SOURCE_TREES:
            for file in (source / tree).rglob('*'):
                if not file.is_file() or file.is_symlink() or any(p in ('node_modules', 'build', '.hvigor') for p in file.parts):
                    continue
                if file.name == 'relay-trust.json' or file.suffix.lower() in ('.p12', '.p7b', '.pem', '.key', '.jks'):
                    continue
                archive.add(file, arcname=file.relative_to(source).as_posix())
    with client.open_sftp() as sftp:
        for name in ('harmony-first-connect.tar.gz', 'harmony-first-courier-source.tar.gz'):
            sftp.put(str(output / name), '/root/' + name)
            sftp.chmod('/root/' + name, 0o600)
    encoded = base64.b64encode(json.dumps(config).encode()).decode()
    script = 'import json,base64\n' + inspect.getsource(remote_setup) + '\nremote_setup(json.loads(base64.b64decode(' + repr(encoded) + ')))\n'
    stdin, stdout, stderr = client.exec_command('/usr/bin/python3 -', timeout=1200)
    stdin.write(script)
    stdin.flush()
    stdin.channel.shutdown_write()
    out, err = stdout.read().decode(), stderr.read().decode()
    code = stdout.channel.recv_exit_status()
    if code:
        print(json.dumps({'prepared': False, 'exitCode': code, 'diagnostic': err[-1200:]}))
    else:
        print(out)
        with client.open_sftp() as sftp:
            sftp.get('/var/lib/harmony-first-connect/invitation.json', str(output / 'invitation.json'))
            sftp.get('/var/lib/harmony-first-connect/warmup-receipt.json', str(output / 'warmup-receipt.json'))
    client.close()
    return code


if __name__ == '__main__':
    sys.exit(main())
