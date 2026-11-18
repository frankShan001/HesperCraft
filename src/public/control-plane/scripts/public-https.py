#!/usr/bin/env python3
"""Fresh personal-node HTTPS setup and controlled renewal for trusted inputs."""
import ipaddress
import re
from urllib.parse import urlsplit


def validate_config(value, origin, browser_origin):
    if (not isinstance(value, dict) or not {'identifier','agreeTerms'}.issubset(value) or
        set(value)-{'identifier','email','agreeTerms','registerWithoutEmail'}):
        raise ValueError('E_HTTPS_CONFIG')
    identifier, email = value['identifier'], value.get('email')
    without_email=value.get('registerWithoutEmail',False)
    if not isinstance(without_email,bool) or (without_email and email is not None) or (not without_email and email is None):
        raise ValueError('E_ACME_EMAIL')
    if value['agreeTerms'] is not True:
        raise ValueError('E_ACME_TERMS')
    if not isinstance(identifier, str) or not identifier or len(identifier) > 253:
        raise ValueError('E_HTTPS_IDENTIFIER')
    try:
        address = ipaddress.ip_address(identifier)
        if address.version != 4 or not address.is_global:
            raise ValueError('E_HTTPS_IDENTIFIER')
        kind = 'ip'
        identifier = str(address)
    except ValueError as error:
        if str(error) == 'E_HTTPS_IDENTIFIER': raise
        if not re.fullmatch(r'(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}', identifier):
            raise ValueError('E_HTTPS_IDENTIFIER')
        identifier = identifier.lower()
        kind = 'dns'
    if not without_email and (not isinstance(email, str) or len(email) > 254 or not re.fullmatch(r'[A-Za-z0-9.!#$%&\'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}', email)):
        raise ValueError('E_ACME_EMAIL')
    for text, port in ((origin,443),(browser_origin,9443)):
        parsed=urlsplit(text)
        try: actual_port=parsed.port or 443
        except ValueError: raise ValueError('E_HTTPS_ORIGIN')
        if parsed.scheme != 'https' or parsed.hostname != identifier or actual_port != port or parsed.username or parsed.password or parsed.path not in ('','/') or parsed.query or parsed.fragment:
            raise ValueError('E_HTTPS_ORIGIN')
    return {'identifier':identifier, 'kind':kind, 'email':email, 'registerWithoutEmail':without_email}


def nginx_config(identifier, *, certificate=None, key=None, mobile_port=8766, extensions=True):
    """Construct a fixed routing config. Paths are installer-owned, never manifest input."""
    if not re.fullmatch(r'[A-Za-z0-9.:-]+', identifier): raise ValueError('E_HTTPS_IDENTIFIER')
    if not isinstance(mobile_port,int) or isinstance(mobile_port,bool) or not 1 <= mobile_port <= 65535 or mobile_port == 8765:
        raise ValueError('E_MOBILE_PORT')
    if (certificate is None) != (key is None): raise ValueError('E_HTTPS_CERT')
    lines=['worker_processes 1;', 'pid /run/harmony-node-nginx.pid;', 'error_log stderr;',
           'events { worker_connections 256; }', 'http {',
           '  access_log off;', '  ssl_protocols TLSv1.2 TLSv1.3;',
           '  client_body_temp_path /run/harmony-node-nginx-client;',
           '  proxy_temp_path /run/harmony-node-nginx-proxy;', '  server {', '    listen 80;',
           '    server_name '+identifier+';',
           '    location ^~ /.well-known/acme-challenge/ { root /var/lib/harmony-node/acme-webroot; }',
           '    location / { return 404; }', '  }']
    if certificate is not None:
        # Only static installer-generated paths may ever enter nginx syntax.
        if not re.fullmatch(r'/opt/harmony-host/acme/snapshots/[a-f0-9]{64}/fullchain\.pem', certificate) or key != certificate.replace('/fullchain.pem','/privkey.pem'):
            raise ValueError('E_HTTPS_CERT')
        for port, upstream in ((443,mobile_port),(9443,8765)):
            lines += ['  server {',f'    listen {port} ssl;', '    server_name '+identifier+';',
                      '    ssl_certificate '+certificate+';', '    ssl_certificate_key '+key+';',
                      *(['    include /etc/harmony-node/mobile-ingress.d/*.conf;'] if port==443 and extensions else [])]
            if port==443:
                lines += ['    location ^~ /console/api/v1/packages/ {',
                          f'      proxy_pass http://127.0.0.1:{upstream};',
                          '      proxy_buffering off;', '      access_log off;',
                          '      proxy_set_header Host $http_host;',
                          '      proxy_set_header X-Forwarded-Proto https;',
                          '      proxy_set_header Authorization $http_authorization;',
                          '      proxy_set_header Range $http_range;',
                          '      proxy_set_header If-Range $http_if_range;',
                          '      proxy_set_header Cookie "";',
                          '      proxy_hide_header Set-Cookie;', '    }']
            for provider in ('github','gitcode'):
                lines += [f'    location = /console/api/v1/git/callback/{provider} {{',
                          '      proxy_pass http://127.0.0.1:8765;',
                          '      access_log off;', '      proxy_set_header Host $http_host;',
                          '      proxy_set_header X-Forwarded-Proto https;', '    }']
            lines += ['    location /console/ {', f'      proxy_pass http://127.0.0.1:{upstream};',
                      '      proxy_set_header Host $http_host;', '      proxy_set_header X-Forwarded-Proto https;']
            if port==443: lines += ['      proxy_set_header Cookie "";']
            lines += ['    }', '    location / { return 404; }', '  }']
    lines += ['}']
    return '\n'.join(lines)+'\n'


def certbot_arguments(config, certbot, webroot, config_dir, work_dir, logs_dir):
    args=[str(certbot),'certonly','--non-interactive','--agree-tos',
          '--webroot','--webroot-path',str(webroot),'--config-dir',str(config_dir),
          '--work-dir',str(work_dir),'--logs-dir',str(logs_dir), '--cert-name',config['identifier'],
          '--keep-until-expiring']
    if config.get('registerWithoutEmail'): args += ['--register-unsafely-without-email']
    else: args += ['--email',config['email']]
    if config['kind']=='ip': args += ['--preferred-profile','shortlived','--ip-address',config['identifier']]
    else: args += ['-d',config['identifier']]
    return args


def checked_command(args, run, code):
    import subprocess
    try: result=run(args, capture_output=True, timeout=900, check=False, env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C.UTF-8','HOME':'/nonexistent','PYTHONNOUSERSITE':'1','PIP_CONFIG_FILE':'/dev/null'})
    except (OSError, subprocess.SubprocessError): raise ValueError(code)
    if result.returncode: raise ValueError(code)
    return result.stdout


def verify_certificate(identifier, kind, lineage, run):
    """Verify CA chain, target identity, remaining lifetime and key pairing."""
    from pathlib import Path
    fullchain=Path(lineage)/'fullchain.pem'; chain=Path(lineage)/'chain.pem'; private=Path(lineage)/'privkey.pem'
    opt='-verify_ip' if kind=='ip' else '-verify_hostname'
    checked_command(['/usr/bin/openssl','verify','-purpose','sslserver','-CApath','/etc/ssl/certs','-untrusted',str(chain),opt,identifier,str(fullchain)],run,'E_CERTIFICATE_VERIFY')
    checked_command(['/usr/bin/openssl','x509','-checkend','86400','-noout','-in',str(fullchain)],run,'E_CERTIFICATE_EXPIRY')
    certkey=checked_command(['/usr/bin/openssl','x509','-pubkey','-noout','-in',str(fullchain)],run,'E_CERTIFICATE_KEY')
    privkey=checked_command(['/usr/bin/openssl','pkey','-pubout','-in',str(private)],run,'E_CERTIFICATE_KEY')
    if not certkey or certkey != privkey: raise ValueError('E_CERTIFICATE_KEY')
    return fullchain.read_bytes(),private.read_bytes()


def publish_snapshot(fullchain, private, snapshots):
    """Publish a write-once private snapshot; refuse existing differences."""
    import hashlib
    import os
    from pathlib import Path
    digest=hashlib.sha256(fullchain+b'\0'+private).hexdigest()
    target=Path(snapshots)/digest
    target.mkdir(mode=0o700,parents=False,exist_ok=True)
    st=target.lstat()
    if target.is_symlink() or not target.is_dir() or st.st_uid!=0 or st.st_mode & 0o077: raise ValueError('E_HTTPS_SNAPSHOT')
    for name,content,mode in (('fullchain.pem',fullchain,0o644),('privkey.pem',private,0o600)):
        path=target/name
        try:
            fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,'O_NOFOLLOW',0),mode)
        except FileExistsError:
            if path.is_symlink() or not path.is_file() or path.stat().st_uid!=0 or path.stat().st_nlink!=1 or path.stat().st_mode & 0o022 or path.read_bytes()!=content: raise ValueError('E_HTTPS_SNAPSHOT')
        else:
            with os.fdopen(fd,'wb') as output:
                output.write(content);output.flush();os.fsync(output.fileno())
    return target



def require_managed_config(path, identifier, mobile_port):
    from pathlib import Path
    path=Path(path)
    if path.is_symlink() or not path.is_file(): raise ValueError('E_HTTPS_CONFIG_CONFLICT')
    st=path.stat()
    if st.st_uid!=0 or st.st_nlink!=1 or st.st_mode & 0o077: raise ValueError('E_HTTPS_CONFIG_CONFLICT')
    content=path.read_text(encoding='utf8')
    if content==nginx_config(identifier): return
    match=re.search(r'ssl_certificate (/opt/harmony-host/acme/snapshots/[a-f0-9]{64}/fullchain\.pem);',content)
    if not match: raise ValueError('E_HTTPS_CONFIG_CONFLICT')
    cert=match.group(1)
    expected=nginx_config(identifier,certificate=cert,key=cert.replace('/fullchain.pem','/privkey.pem'),mobile_port=mobile_port)
    legacy=nginx_config(identifier,certificate=cert,key=cert.replace('/fullchain.pem','/privkey.pem'),mobile_port=mobile_port,extensions=False)
    if content not in (expected,legacy): raise ValueError('E_HTTPS_CONFIG_CONFLICT')

def activate_config(config_path, contents, nginx, run):
    """Test before switching; restore the previously loaded file if reload fails."""
    import os
    import subprocess
    import tempfile
    from pathlib import Path
    path=Path(config_path)
    if path.is_symlink(): raise ValueError('E_HTTPS_CONFIG_CONFLICT')
    old=path.read_bytes() if path.exists() else None
    fd,name=tempfile.mkstemp(prefix='.nginx-',dir=path.parent)
    candidate=Path(name)
    try:
        with os.fdopen(fd,'wb') as out:
            out.write(contents.encode('utf8'));out.flush();os.fsync(out.fileno())
        checked_command([str(nginx),'-t','-c',str(candidate)],run,'E_NGINX_TEST')
        os.replace(candidate,path)
        try: checked_command([str(nginx),'-s','reload','-c',str(path)],run,'E_NGINX_RELOAD')
        except ValueError:
            if old is None: path.unlink(missing_ok=True)
            else:
                fd,backup=tempfile.mkstemp(prefix='.nginx-rollback-',dir=path.parent)
                with os.fdopen(fd,'wb') as out:
                    out.write(old);out.flush();os.fsync(out.fileno())
                os.replace(backup,path)
                try: run([str(nginx),'-s','reload','-c',str(path)],capture_output=True,timeout=20,check=False)
                except (OSError,subprocess.SubprocessError): pass
            raise
    finally:
        candidate.unlink(missing_ok=True)


def ensure_public_ports(bindings=(80,443,9443)):
    import socket
    held=[]
    try:
        for port in bindings:
            sock=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
            held.append(sock)
            sock.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
            try:
                sock.bind(('0.0.0.0',port))
                sock.listen(1)
            except OSError: raise ValueError('E_HTTPS_PORT_CONFLICT')
    finally:
        for sock in held: sock.close()


def certbot_version(text):
    match=re.fullmatch(r'certbot\s+(\d+)\.(\d+)\.(\d+)',text.strip())
    if not match or tuple(int(part) for part in match.groups()) < (5,4,0):
        raise ValueError('E_CERTBOT_VERSION')
    return text.strip()


def nginx_service():
    return '''[Unit]
Description=Harmony personal node HTTPS ingress
After=network.target
[Service]
Type=simple
ExecStart=/usr/sbin/nginx -c /etc/harmony-node/https-nginx.conf -g "daemon off;"
ExecReload=/usr/sbin/nginx -c /etc/harmony-node/https-nginx.conf -s reload
Restart=on-failure
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/run /var/lib/harmony-node/acme-webroot
[Install]
WantedBy=multi-user.target
'''


def renewal_units():
    service='''[Unit]
Description=Renew Harmony personal node HTTPS certificate
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/harmony-node/maintenance/public-https.py --renew
NoNewPrivileges=true
PrivateTmp=true
'''
    timer='''[Unit]
Description=Renew Harmony personal node HTTPS certificate regularly
[Timer]
OnBootSec=15min
OnUnitActiveSec=6h
RandomizedDelaySec=15min
Persistent=true
Unit=harmony-node-https-renew.service
[Install]
WantedBy=timers.target
'''
    return service,timer


def run_renewal(config, mobile_port, *, run=None):
    import subprocess
    from pathlib import Path
    run=run or subprocess.run
    base=Path('/opt/harmony-host/acme'); certbot=base/'certbot/bin/certbot'
    argv=[str(certbot),'renew','--non-interactive','--cert-name',config['identifier'],
          '--config-dir',str(base/'config'),'--work-dir',str(base/'work'),'--logs-dir',str(base/'logs')]
    checked_command(argv,run,'E_ACME_RENEW')
    fullchain,private=verify_certificate(config['identifier'],config['kind'],base/'config/live'/config['identifier'],run)
    snapshot=publish_snapshot(fullchain,private,base/'snapshots')
    cfg=nginx_config(config['identifier'],certificate=str(snapshot/'fullchain.pem'),key=str(snapshot/'privkey.pem'),mobile_port=mobile_port)
    dest=Path('/etc/harmony-node/https-nginx.conf')
    require_managed_config(dest,config['identifier'],mobile_port)
    if dest.read_text(encoding='utf8')!=cfg:
        activate_config(dest,cfg,'/usr/sbin/nginx',run)



def issue_and_deploy(config, python, base, nginx_path, mobile_port, run):
    from pathlib import Path
    base=Path(base);nginx_path=Path(nginx_path)
    require_managed_config(nginx_path,config['identifier'],mobile_port)
    args=certbot_arguments(config,python,'/var/lib/harmony-node/acme-webroot',base/'config',base/'work',base/'logs')
    checked_command(args,run,'E_ACME_ISSUE')
    fullchain,private=verify_certificate(config['identifier'],config['kind'],base/'config/live'/config['identifier'],run)
    snapshot=publish_snapshot(fullchain,private,base/'snapshots')
    desired=nginx_config(config['identifier'],certificate=str(snapshot/'fullchain.pem'),key=str(snapshot/'privkey.pem'),mobile_port=mobile_port)
    if nginx_path.read_text(encoding='utf8')!=desired: activate_config(nginx_path,desired,'/usr/sbin/nginx',run)

def _install(config, wheelhouse, records, mobile_port, bootstrap):
    """Install on a fresh host after the caller verifies all input hashes and intent."""
    import hashlib
    import json
    import os
    import shutil
    import subprocess
    from pathlib import Path
    run=subprocess.run
    base=Path('/opt/harmony-host/acme'); maintenance=Path('/opt/harmony-node/maintenance')
    service=Path('/etc/systemd/system/harmony-node-https.service')
    nginx_path=Path('/etc/harmony-node/https-nginx.conf')
    active=subprocess.run(['/usr/bin/systemctl','is-active','--quiet','harmony-node-https.service'],capture_output=True).returncode==0
    if not active: ensure_public_ports()
    marker=base/'harmony-https-intent.json'
    existing=base.exists() or base.is_symlink()
    if existing and not marker.exists(): raise ValueError('E_HTTPS_EXISTING')
    if not existing:
        if service.exists() or service.is_symlink() or nginx_path.exists() or nginx_path.is_symlink(): raise ValueError('E_HTTPS_EXISTING')
        bootstrap.ensure_directory(base,0o700)
    material_hash=hashlib.sha256(json.dumps(records,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    marker_body=json.dumps({'config':config,'mobilePort':mobile_port,'materialSHA256':material_hash},sort_keys=True).encode()
    bootstrap.write_once(marker,marker_body,0o600)
    for path,mode in ((base,0o700),(base/'snapshots',0o700),(base/'config',0o700),
                      (base/'work',0o700),(base/'logs',0o700),(maintenance,0o755),
                      (Path('/var/lib/harmony-node/acme-webroot'),0o755)):
        if path.exists():
            bootstrap.check_root_controlled_parents(path)
            if path.is_symlink() or not path.is_dir(): raise ValueError('E_HTTPS_PATH')
        else: bootstrap.ensure_directory(path,mode)
    bootstrap.write_once(base/'certbot-material.sha256',(material_hash+'\n').encode(),0o600)
    venv=base/'certbot'; python=venv/'bin/python3'
    try:
        checked_command([str(python),'-m','pip','--version'],run,'E_CERTBOT_INSTALL')
    except ValueError:
        checked_command(['/usr/bin/python3','-m','venv',str(venv)],run,'E_CERTBOT_INSTALL')
    checked_command([str(python),'-m','pip','install','--no-index','--no-deps',*[str(Path(wheelhouse)/r['name']) for r in records]],run,'E_CERTBOT_INSTALL')
    checked_command([str(python),'-m','pip','check'],run,'E_CERTBOT_DEPENDENCIES')
    checked_command([str(venv/'bin/certbot'),'--version'],run,'E_CERTBOT_VERSION')
    version=checked_command([str(python),'-c',"import importlib.metadata as m; print('certbot '+m.version('certbot'))"],run,'E_CERTBOT_VERSION')
    certbot_version(version.decode('utf8'))
    state={**config,'mobilePort':mobile_port}
    bootstrap.write_once(base/'settings.json',json.dumps(state,sort_keys=True).encode(),0o600)
    source=Path(__file__).read_bytes()
    bootstrap.write_once(maintenance/'public-https.py',source,0o755)
    if not active:
        if not nginx_path.exists():
            bootstrap.write_once(nginx_path,nginx_config(config['identifier']).encode(),0o600)
        else:
            bootstrap.check_root_controlled_parents(nginx_path.parent)
            bootstrap.check_real(nginx_path)
            st=nginx_path.lstat()
            if nginx_path.is_symlink() or not nginx_path.is_file() or st.st_uid!=0 or st.st_nlink!=1 or st.st_mode & 0o077:
                raise ValueError('E_HTTPS_CONFIG_CONFLICT')
        checked_command(['/usr/sbin/nginx','-t','-c',str(nginx_path)],run,'E_NGINX_TEST')
        bootstrap.write_once(service,nginx_service().encode(),0o644)
        checked_command(['/usr/bin/systemctl','daemon-reload'],run,'E_NGINX_START')
        checked_command(['/usr/bin/systemctl','enable','--now','harmony-node-https.service'],run,'E_NGINX_START')
    else:
        bootstrap.write_once(service,nginx_service().encode(),0o644)
    issue_and_deploy(config,venv/'bin/certbot',base,nginx_path,mobile_port,run)
    renewal_service,renewal_timer=renewal_units()
    bootstrap.write_once(Path('/etc/systemd/system/harmony-node-https-renew.service'),renewal_service.encode(),0o644)
    bootstrap.write_once(Path('/etc/systemd/system/harmony-node-https-renew.timer'),renewal_timer.encode(),0o644)
    checked_command(['/usr/bin/systemctl','daemon-reload'],run,'E_ACME_TIMER')
    checked_command(['/usr/bin/systemctl','enable','--now','harmony-node-https-renew.timer'],run,'E_ACME_TIMER')



def acquire_lock():
    import fcntl
    import os
    import stat
    path='/run/lock/harmony-node-https.lock'
    fd=os.open(path,os.O_CREAT|os.O_RDWR|getattr(os,'O_NOFOLLOW',0),0o600)
    st=os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_nlink!=1 or st.st_mode & 0o077:
        os.close(fd);raise ValueError('E_HTTPS_LOCK')
    try: fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except OSError:
        os.close(fd);raise ValueError('E_HTTPS_BUSY')
    return fd


def install(config, wheelhouse, records, mobile_port, bootstrap):
    import os
    fd=acquire_lock()
    try: return _install(config,wheelhouse,records,mobile_port,bootstrap)
    finally: os.close(fd)

def main():
    import argparse
    import json
    import os
    import sys
    from pathlib import Path
    parser=argparse.ArgumentParser()
    parser.add_argument('--renew',action='store_true')
    args=parser.parse_args()
    if not args.renew or sys.platform!='linux' or os.geteuid()!=0: return 1
    try:
        base=Path('/opt/harmony-host/acme'); state=json.loads((base/'settings.json').read_text(encoding='utf8'))
        config={k:state[k] for k in ('identifier','kind','email','registerWithoutEmail')}
        fd=acquire_lock()
        try: run_renewal(config,state['mobilePort'])
        finally: os.close(fd)
        print(json.dumps({'ok':True,'code':'HTTPS_RENEW_CHECKED'}));return 0
    except (ValueError,OSError,KeyError) as error:
        code=str(error) if re.fullmatch(r'E_[A-Z0-9_]+',str(error)) else 'E_HTTPS_RENEW'
        print(json.dumps({'ok':False,'code':code}));return 1

if __name__=='__main__':
    import sys
    sys.exit(main())
