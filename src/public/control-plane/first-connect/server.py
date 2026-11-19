#!/usr/bin/env python3
"""Single-owner first-phone bootstrap, independent of Courier and its Relay.

Only a root-issued, expiring invitation can create a browser session. HDC uses
its own HOME and loopback server; its target is derived from the VPN lease.
"""
from contextlib import contextmanager
import argparse
import hashlib
import http.cookies
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import threading
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

BASE = Path('/var/lib/harmony-first-connect')
OWNER_DIR = Path('/etc/harmony-node/phone-install')
VPN_BASE = Path('/var/lib/harmony-first-vpn')
VICI = 'unix:///run/harmony-first-vpn.vici'
COOKIE = '__Secure-harmony-first'
PUBLIC_BUNDLE = 'com.example.courier'
TEST_BUNDLE = 'com.harmonyfactory.courier.firstconnect'


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def read_private(file, default=None):
    file = Path(file)
    if not file.exists():
        return default
    st = file.lstat()
    if file.is_symlink() or not file.is_file() or st.st_nlink != 1 or st.st_size > 1024 * 1024:
        raise ValueError('E_PRIVATE_FILE')
    if os.name == 'posix' and (st.st_uid != os.geteuid() or st.st_mode & 0o077):
        raise ValueError('E_PRIVATE_FILE')
    return json.loads(file.read_text(encoding='utf-8'))


def save(file, value):
    file = Path(file)
    temp = file.with_name('.' + file.name + '-' + secrets.token_hex(8))
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, file)
    finally:
        temp.unlink(missing_ok=True)


@contextmanager
def invitation_lock(base):
    # Separate invocations of the owner CLI and the running HTTP service share this file.
    with (base / '.invite-lock').open('a+b') as stream:
        if os.name == 'posix':
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def issue_invitation(base, hours, reuse=False, tickets=None):
    if not 1 <= hours <= 24:
        raise ValueError('E_EXPIRY')
    config = read_private(base / 'config.json')
    tickets = tickets or base
    with invitation_lock(tickets):
        now = int(time.time())
        invitations = read_private(tickets / 'invitations.json', {})
        if reuse:
            previous = read_private(tickets / 'invitation.json', {})
            token = previous.get('url', '').partition('#token=')[2]
            record = invitations.get(digest(token), {})
            if record.get('expires', 0) > now and not record.get('used'):
                return previous
            if any(expiry > now for expiry in read_private(base / 'state.json', {}).get('sessions', {}).values()):
                raise ValueError('E_PHONE_SESSION_ACTIVE')
        token = secrets.token_urlsafe(32)
        expires = now + hours * 3600
        invitations = {} if reuse else {key: item for key, item in invitations.items() if item['expires'] > now}
        invitations[digest(token)] = {'expires': expires, 'used': False}
        invitation = {'url': config['origin'] + '/first-connect/#token=' + token, 'expiresAt': expires}
        save(tickets / 'invitations.json', invitations)
        save(tickets / 'invitation.json', invitation)
        return invitation


def lease_address(text):
    """Accept an established IKE SA's remote virtual IP, never a public peer IP."""
    found = []
    for match in re.finditer(r'remote-vips\s*=\s*\[([^\]]+)\]', text):
        for word in re.split(r'[\s,]+', match.group(1).strip()):
            try:
                address = ipaddress.ip_address(word)
            except ValueError:
                continue
            if address in ipaddress.ip_network('10.251.77.0/24') and int(address) & 255 not in (0, 1, 255):
                found.append(str(address))
    found = sorted(set(found))
    if len(found) > 1:
        raise ValueError('E_MULTIPLE_DEVICES')
    return found[0] if found else None


def validate_port(value):
    if isinstance(value, bool) or not isinstance(value, int) or not 1024 <= value <= 65535:
        raise ValueError('E_PORT')
    return value


def parse_udid(text):
    values = re.findall(r'(?<![A-Za-z0-9])[A-Fa-f0-9]{64}(?![A-Za-z0-9])', text)
    if len(set(values)) != 1:
        raise ValueError('E_UDID')
    return values[0].upper()


def package_version(text, bundle):
    # bm dump is JSON after its diagnostic prefix, rather than an install ACK.
    start = text.find('{')
    if start < 0:
        return None
    try:
        value = json.loads(text[start:])
    except ValueError:
        return None
    app = value.get('applicationInfo', {})
    name = value.get('name') or app.get('bundleName') or app.get('name')
    code = value.get('versionCode', app.get('versionCode'))
    if name != bundle or not isinstance(code, int):
        return None
    return code


def package_inventory(text):
    # Accept documented bundle rows and the user-group header observed on the
    # authorized phone. Union groups so an existing identity is never overwritten.
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    header = lambda value: value == 'bundles:' or re.fullmatch(r'ID: [0-9]{1,7}:', value) is not None
    if len(lines) < 2 or not header(lines[0]):
        raise ValueError('E_PACKAGE_INVENTORY')
    names = [line for line in lines[1:] if not header(line)]
    # Installed system/quick-app identities can have numeric-only segments.
    # Inventory parsing must preserve these rows, rather than applying the
    # stricter naming policy used when this project creates a new application.
    if not names or any(not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+', line) for line in names):
        raise ValueError('E_PACKAGE_INVENTORY')
    return set(names)


def bounded(args, env=None, timeout=12, data=None):
    try:
        result = subprocess.run(args, input=data, capture_output=True, timeout=timeout, env=env)
        if len(result.stdout) + len(result.stderr) > 2 * 1024 * 1024:
            raise ValueError('E_OUTPUT_LIMIT')
        return result.returncode, result.stdout.decode('utf-8', 'replace')
    except subprocess.TimeoutExpired:
        raise ValueError('E_COMMAND_TIMEOUT') from None


def trusted_verifier(config):
    """The root verifier must not import code writable by the build account."""
    if os.name != 'posix':
        return
    trees = (Path(config['sdkHome']), Path(config['javaHome']))
    checked = set()
    def check(item):
        for path in (item, *item.parents):
            if path in checked:
                continue
            st = path.lstat()
            if st.st_uid != 0 or (not path.is_symlink() and st.st_mode & 0o022):
                raise ValueError('E_VERIFIER_TRUST')
            checked.add(path)
    for tree in trees:
        check(tree)
        for parent, dirs, files in os.walk(tree, followlinks=False):
            for name in (*dirs, *files):
                item = Path(parent) / name
                check(item)
                if item.is_symlink():
                    if item.resolve(strict=True).is_dir():
                        raise ValueError('E_VERIFIER_TRUST')
                    check(item.resolve(strict=True))


def expected_bundle(config):
    bundle = config.get('bundleName', TEST_BUNDLE)
    if bundle != TEST_BUNDLE and not re.fullmatch(r'com\.harmonyfactory\.courier\.n[a-f0-9]{16}', bundle):
        raise ValueError('E_ARTIFACT_IDENTITY')
    return bundle


def official_verify_fixed(file, config, udid):
    """Verify frozen bytes without importing anything from a builder-owned venv."""
    trusted_verifier(config)
    tools = Path(config['sdkHome']) / 'sdk/default/openharmony/toolchains/lib'
    java = str(Path(config['javaHome']) / 'bin/java')
    with tempfile.TemporaryDirectory(prefix='courier-first-verify-') as name:
        root = Path(name)
        profile = root / 'profile.p7b'
        profile_json = root / 'profile.json'
        def call(jar, args):
            result = subprocess.run([java, '-Xmx256m', '-jar', str(tools / jar), *map(str, args)],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                timeout=120, cwd=root,
                env={'PATH': '/usr/bin:/bin', 'HOME': str(root), 'LANG': 'C.UTF-8'})
            if result.returncode:
                raise ValueError('E_BUILD_VERIFY')
        call('hap-sign-tool.jar', ['verify-app', '-inFile', file, '-outCertChain', root / 'chain.cer', '-outProfile', profile])
        call('hap-sign-tool.jar', ['verify-profile', '-inFile', profile, '-outFile', profile_json])
        if profile_json.stat().st_size > 2 * 1024 * 1024:
            raise ValueError('E_BUILD_VERIFY')
        profiles = []
        def visit(value, depth=0):
            if depth > 8:
                raise ValueError('E_BUILD_VERIFY')
            if isinstance(value, str) and value.lstrip().startswith('{'):
                visit(json.loads(value), depth + 1)
            elif isinstance(value, dict):
                if 'bundle-info' in value:
                    profiles.append(value)
                for child in value.values():
                    visit(child, depth + 1)
            elif isinstance(value, list):
                for child in value:
                    visit(child, depth + 1)
        visit(json.loads(profile_json.read_text(encoding='utf-8')))
        if (len(profiles) != 1 or profiles[0].get('type') != 'debug'
                or profiles[0].get('bundle-info', {}).get('bundle-name') != expected_bundle(config)
                or udid.lower() not in [str(value).lower() for value in profiles[0].get('debug-info', {}).get('device-ids', [])]):
            raise ValueError('E_BUILD_VERIFY')
        if expected_bundle(config) == TEST_BUNDLE and 'ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM' not in profiles[0].get('acls', {}).get('allowed-acls', []):
            raise ValueError('E_FIRST_COURIER_BACKGROUND_ACL')
        unpacked = root / 'unpacked'
        call('app_unpacking_tool.jar', ['--mode', 'hap', '--hap-path', file, '--out-path', unpacked])
        app = json.loads((unpacked / 'pack.info').read_text(encoding='utf-8'))['summary']['app']
        if app.get('bundleName') != expected_bundle(config) or type(app.get('version', {}).get('code')) is not int:
            raise ValueError('E_BUILD_VERIFY')
        return {'versionCode': app['version']['code']}


class Bootstrap:
    def __init__(self, base=BASE, vpn_base=VPN_BASE, runner=bounded):
        self.base, self.vpn_base, self.run = Path(base), Path(vpn_base), runner
        self.config = read_private(self.base / 'config.json')
        if not self.config:
            raise ValueError('E_NOT_INITIALIZED')
        self.state = read_private(self.base / 'state.json', {})
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.install_busy = False
        self.connect_until = self.state.get('connectUntil', 0)
        self.last_probe = 0
        self.lease = None
        self.stage = 'vpn_waiting'
        self.error = None
        if self.state.get('buildStatus') == 'starting':
            self.state.update(buildStatus='failed', buildError='E_BUILD_INTERRUPTED')
            self.persist()
        self.hdc_env = {**os.environ, 'HOME': str(self.base / 'hdc-home'),
                        'OHOS_HDC_SERVER_PORT': '18710',
                        'LD_LIBRARY_PATH': str(Path(self.config['hdc']).parent),
                        'LANG': 'C.UTF-8'}
        (self.base / 'hdc-home').mkdir(mode=0o700, exist_ok=True)
        if self.state.get('installation') == 'verified':
            self.stage = 'verified'
        elif self.state.get('installation') == 'started':
            self.stage = 'error'
            self.error = error('E_INSTALL_UNCERTAIN', '上次安装尚未核对结果。', '连接手机后先核对安装版本，不会自动重复安装。')
        elif self.state.get('deliveryError'):
            self.stage = 'error'
            self.error = self.state['deliveryError']

    def persist(self):
        save(self.base / 'state.json', self.state)

    def authenticate(self, cookie):
        try:
            jar = http.cookies.SimpleCookie(cookie or '')
            token = jar[COOKIE].value
        except (KeyError, http.cookies.CookieError):
            return False
        if not re.fullmatch(r'[A-Za-z0-9_-]{43}', token):
            return False
        with self.lock:
            record = self.state.get('sessions', {}).get(digest(token))
            return bool(record and record > time.time())

    def session(self, token):
        if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', token):
            raise ValueError('E_INVITATION')
        tickets = OWNER_DIR if self.config.get('bundleName') else self.base
        with self.lock, invitation_lock(tickets):
            invitations = read_private(tickets / 'invitations.json', {})
            record = invitations.get(digest(token))
            if not record or record['expires'] <= time.time() or record.get('used'):
                raise ValueError('E_INVITATION')
            session = secrets.token_urlsafe(32)
            record['used'] = True
            save(tickets / 'invitations.json', invitations)
            sessions = {key: value for key, value in self.state.get('sessions', {}).items() if value > time.time()}
            sessions[digest(session)] = record['expires']
            self.state['sessions'] = sessions
            self.persist()
            return session, max(1, int(record['expires'] - time.time()))

    def hdc(self, args, timeout=12):
        return self.run([self.config['hdc'], '-s', '127.0.0.1:18710', *args],
                        env=self.hdc_env, timeout=timeout)

    def artifact(self):
        value = read_private(self.base / 'artifact.json')
        if not value:
            return None
        if value.get('bundleName') != expected_bundle(self.config) or value.get('verified') is not True:
            raise ValueError('E_ARTIFACT_IDENTITY')
        file = Path(value.get('path', ''))
        build = (self.base / 'build').resolve()
        if (not file.is_absolute() or file.is_symlink() or not file.is_file()
                or not file.resolve().is_relative_to(build)):
            raise ValueError('E_ARTIFACT_PATH')
        if not re.fullmatch('[0-9a-f]{64}', value.get('sha256', '')):
            raise ValueError('E_ARTIFACT_HASH')
        if hashlib.sha256(file.read_bytes()).hexdigest() != value['sha256']:
            raise ValueError('E_ARTIFACT_HASH')
        if value.get('deviceUdIDHash') != self.state.get('deviceUdIDHash'):
            raise ValueError('E_ARTIFACT_DEVICE')
        if not isinstance(value.get('versionCode'), int) or value['versionCode'] < 1:
            raise ValueError('E_ARTIFACT_VERSION')
        return value

    def status(self):
        with self.lock:
            vpn = read_private(self.vpn_base / 'state.json')
            value = {'stage': self.stage, 'vpn': {'server': vpn['server'],
                'type': 'IKEv2/IPSec MSCHAPv2', 'username': vpn['username'],
                'password': vpn['password'], 'ipsecId': vpn['username'],
                'caUrl': '/first-connect/ca.cer'},
                'device': {'detected': bool(self.state.get('udid'))},
                'artifact': {'ready': False},
                'signing': {'state': self.state.get('buildStatus', 'not_started')},
                'delivery': {'phase': self.state.get('deliveryPhase'),
                             'error': self.state.get('deliveryError')},
                'checks': [{'label': 'VPN 已连接', 'state': 'passed' if self.lease else 'waiting'},
                           {'label': '云端调试已授权', 'state': 'passed' if self.state.get('udid') else 'waiting'}]}
            if self.error:
                value['error'] = self.error
            if self.state.get('udid'):
                value['device']['udidMasked'] = '…' + self.state['udid'][-6:]
            if self.stage in ('install_ready', 'installing', 'verified'):
                artifact = self.artifact()
                if artifact:
                    value['artifact'] = {key: artifact[key] for key in ('bundleName', 'versionCode', 'sha256')}
                    value['artifact']['ready'] = True
            return value

    def connect(self, port):
        validate_port(port)
        with self.lock:
            if self.install_busy or self.stage == 'verified':
                raise ValueError('E_BUSY')
            self.state['port'] = port
            self.persist()
            self.connect_until = time.time() + 600
            self.state['connectUntil'] = self.connect_until
            if self.state.get('installation') != 'started':
                self.state.pop('deliveryError', None)
            self.persist()
            self.stage = 'authorization_waiting' if self.lease else 'vpn_waiting'
            self.error = None
        return {'accepted': True}

    def update(self):
        rc, raw = self.run(['/usr/sbin/swanctl', '--list-sas', '--raw', '--uri', VICI], timeout=6)
        if rc:
            raise ValueError('E_VPN_SERVICE')
        self.lease = lease_address(raw)
        with self.lock:
            if self.install_busy or self.stage == 'verified':
                return
            uncertain = self.state.get('installation') == 'started'
            if not uncertain and self.state.get('deliveryError'):
                self.stage = 'error'
                self.error = self.state['deliveryError']
                return
            if uncertain and self.connect_until < time.time():
                self.stage = 'error'
                self.error = error('E_INSTALL_UNCERTAIN', '上次安装尚未核对结果。', '连接手机后重新核对；结果不确定时不会重复安装。')
                return
            if not self.lease:
                self.stage = 'vpn_waiting'
                return
            if not self.state.get('port'):
                self.stage = 'vpn_connected'
                return
            if self.connect_until < time.time():
                self.stage = 'device_waiting'
                return
            target = self.lease + ':' + str(self.state['port'])
        self.hdc(['tconn', target], timeout=8)
        rc, targets = self.hdc(['list', 'targets'])
        if rc or target not in targets or 'Unauthorized' in targets:
            with self.lock:
                self.stage = 'authorization_waiting'
            return
        rc, marker = self.hdc(['-t', target, 'shell', 'echo', 'harmony-first-connect-v1'])
        if rc or marker.strip() != 'harmony-first-connect-v1':
            with self.lock:
                self.stage = 'authorization_waiting'
            return
        rc, raw = self.hdc(['-t', target, 'shell', 'bm', 'get', '-u'])
        if rc:
            raise ValueError('E_UDID')
        udid = parse_udid(raw)
        with self.lock:
            if self.state.get('udid') and self.state['udid'] != udid:
                raise ValueError('E_DEVICE_CHANGED')
            self.state.update(udid=udid, target=target, deviceUdIDHash=digest(udid.lower()))
            self.persist()
            if uncertain:
                artifact = self.artifact()
                if not artifact or artifact['sha256'] != self.state.get('installingArtifact'):
                    raise ValueError('E_INSTALL_UNCERTAIN')
                rc, installed = self.hdc(['-t', target, 'shell', 'bm', 'dump', '-n', artifact['bundleName']])
                if rc or package_version(installed, artifact['bundleName']) != artifact['versionCode']:
                    raise ValueError('E_INSTALL_UNCERTAIN')
                self.state.update(installation='verified', verifiedAt=int(time.time()))
                self.state.pop('deliveryError', None)
                self.state['deliveryPhase'] = 'verified'
                self.persist()
                self.stage = 'verified'
                self.error = None
                return
            self.stage = 'install_ready' if self.artifact() else 'signing_waiting'
            self.error = None
            if self.stage == 'signing_waiting':
                if self.state.get('buildStatus') == 'failed':
                    self.stage = 'error'
                    self.error = error(self.state.get('buildError', 'E_BUILD'), '签名或构建尚未完成。',
                                       '工作室保留了本次进度，请维护者检查签名配置后继续；不会重复创建身份。')
                    if self.state.get('buildError') in ('E_AGC_REQUIRED_ACL', 'E_FIRST_COURIER_BACKGROUND_ACL'):
                        self.error = error(self.state['buildError'], '快递员调试签名缺少系统后台授权。',
                                           '请用官方自动签名取得包含 KEEP_BACKGROUND_RUNNING_SYSTEM 的调试 Profile；公开 API 仅支持已批准的 ACL。保留原证书和密钥，不要重建身份。')
                elif self.state.get('buildStatus') is None and (self.base / 'build-config.json').is_file():
                    self.state['buildStatus'] = 'starting'
                    self.persist()
                    threading.Thread(target=self.prepare_artifact, daemon=True).start()

    def prepare_artifact(self):
        """Run only the fixed public Courier builder as the existing build user."""
        try:
            config = read_private(self.base / 'build-config.json')
            uid, gid = config['uid'], config['gid']
            if type(uid) is not int or type(gid) is not int or uid < 1 or gid < 1:
                raise ValueError('E_BUILD_CONFIG')
            account = read_private((OWNER_DIR if self.config.get('bundleName') else self.base) / 'agc-seed.json')
            account.update(allowDeviceRegistration=True, allowedDeviceSha256=digest(self.state['udid'].lower()))
            account_path = Path(config['agcConfig'])
            save(account_path, account)
            os.chown(account_path, uid, gid)
            env = {'PATH': config['nodeBin'] + ':' + config['javaHome'] + '/bin:/usr/bin:/bin',
                   'HOME': config['home'], 'PYTHONPATH': config['pythonPath'],
                   'FACTORY_AGC_CONFIG': str(account_path), 'LANG': 'C.UTF-8',
                   'PYTHONDONTWRITEBYTECODE': '1', 'npm_config_offline': 'true'}
            payload = {'project': config['project'], 'workspaceRoot': config['workspaceRoot'],
                       'privateRoot': config['privateRoot'], 'configPath': str(account_path),
                       'devecoHome': config['sdkHome'], 'deviceUdid': self.state['udid']}

            def call_builder(data):
                result = subprocess.run([config['python'], '-m', 'harmony_delivery.signing.first_courier'],
                    input=json.dumps(data).encode(), capture_output=True, timeout=1200, env=env,
                    user=uid, group=gid, extra_groups=[])
                if len(result.stdout) > 65536:
                    raise ValueError('E_BUILD_OUTPUT')
                try:
                    result_value = json.loads(result.stdout)
                except ValueError:
                    raise ValueError('E_BUILD_OUTPUT') from None
                if result.returncode or result_value.get('ok') is not True:
                    code = result_value.get('code', 'E_BUILD')
                    raise ValueError(code if re.fullmatch('E_[A-Z0-9_]+', code) else 'E_BUILD')
                return result_value['data']

            call_builder({**payload, 'op': 'prepare'})
            built = call_builder({**payload, 'op': 'build', 'nodeExecutable': config['nodeBin'] + '/node',
                                  'javaHome': config['javaHome'], 'home': config['home']})
            file = Path(built['path'])
            project_root = Path(config['project']).resolve(strict=True)
            resolved = file.resolve(strict=True)
            if (built.get('bundleName') != expected_bundle(self.config) or built.get('verified') is not True
                    or built.get('deviceUdIDHash') != self.state['deviceUdIDHash']
                    or any(p.is_symlink() for p in (file, *file.parents))
                    or not resolved.is_relative_to(project_root)
                    or hashlib.sha256(file.read_bytes()).hexdigest() != built.get('sha256')):
                raise ValueError('E_BUILD_ARTIFACT')
            dest = self.base / 'build'
            dest.mkdir(mode=0o700, exist_ok=True)
            target = dest / ('courier-' + built['sha256'] + '.hap')
            with file.open('rb') as source, target.open('xb') as output:
                shutil.copyfileobj(source, output)
                os.fchmod(output.fileno(), 0o600)
                output.flush()
                os.fsync(output.fileno())
            if hashlib.sha256(target.read_bytes()).hexdigest() != built['sha256']:
                raise ValueError('E_BUILD_ARTIFACT')
            # Reverify the frozen root-private bytes, rather than trusting a
            # receipt generated while the builder could still change its HAP.
            verified_value = official_verify_fixed(target, config, self.state['udid'])
            if verified_value.get('versionCode') != built['versionCode']:
                raise ValueError('E_BUILD_VERIFY')
            built['path'] = str(target)
            save(self.base / 'artifact.json', built)
            with self.lock:
                self.state['buildStatus'] = 'ready'
                self.persist()
        except Exception as exc:
            with self.lock:
                self.state['buildStatus'] = 'failed'
                code = str(exc)
                self.state['buildError'] = code if re.fullmatch('E_[A-Z0-9_]+', code) else 'E_BUILD'
                self.persist()

    def install(self):
        with self.lock:
            if (self.install_busy or self.stage != 'install_ready'
                    or self.state.get('installation') in ('started', 'verified')):
                raise ValueError('E_NOT_READY')
            artifact = self.artifact()
            if not artifact:
                raise ValueError('E_NOT_READY')
            self.install_busy = True
            self.stage = 'installing'
            thread = threading.Thread(target=self.deliver, args=(artifact,), daemon=True)
            thread.start()
            return {'accepted': True}

    def deliver(self, artifact):
        def progress(phase):
            with self.lock:
                self.state['deliveryPhase'] = phase
                self.persist()
        try:
            progress('checking_device')
            target = self.state['target']
            rc, udid = self.hdc(['-t', target, 'shell', 'bm', 'get', '-u'])
            if rc or parse_udid(udid) != self.state['udid']:
                raise ValueError('E_DEVICE_CHANGED')
            bundle = artifact['bundleName']
            progress('checking_apps')
            rc, inventory = self.hdc(['-t', target, 'shell', 'bm', 'dump', '-a'])
            if rc:
                raise ValueError('E_PACKAGE_INVENTORY')
            if bundle in package_inventory(inventory):
                raise ValueError('E_ALREADY_INSTALLED')
            # The manifest was verified by the official SDK builder. Recheck bytes
            # immediately before device transfer and never install the old bundle.
            checked = self.artifact()
            if checked != artifact or bundle == PUBLIC_BUNDLE:
                raise ValueError('E_ARTIFACT_IDENTITY')
            remote = '/data/local/tmp/courier-first-' + artifact['sha256'][:16] + '.hap'
            progress('transferring')
            rc, _ = self.hdc(['-t', target, 'file', 'send', artifact['path'], remote], timeout=90)
            if rc:
                raise ValueError('E_TRANSFER')
            progress('checking_transfer')
            rc, hashes = self.hdc(['-t', target, 'shell', 'sha256sum', remote])
            if rc or hashes.split()[0] != artifact['sha256']:
                raise ValueError('E_TRANSFER_HASH')
            with self.lock:
                self.state.update(installation='started', installingArtifact=artifact['sha256'])
                self.persist()
            progress('installing')
            rc, _ = self.hdc(['-t', target, 'shell', 'bm', 'install', '-p', remote], timeout=120)
            # Always independently query the installed package, including timeout/error paths.
            progress('verifying')
            rc, installed = self.hdc(['-t', target, 'shell', 'bm', 'dump', '-n', bundle])
            if rc or package_version(installed, bundle) != artifact['versionCode']:
                raise ValueError('E_INSTALL_UNCERTAIN')
            with self.lock:
                self.state.update(installation='verified', verifiedAt=int(time.time()))
                self.state.pop('deliveryError', None)
                self.state['deliveryPhase'] = 'verified'
                self.persist()
                self.stage = 'verified'
                self.error = None
        except (ValueError, OSError, IndexError) as exc:
            with self.lock:
                code = str(exc) if re.fullmatch(r'E_[A-Z_]+', str(exc)) else 'E_DELIVERY'
                self.stage = 'error'
                self.error = error(code, '装机尚未完成核对。', '保持 VPN 和无线调试开启，点击“连接手机”重新检查后再安装。安装结果不确定时只核对，不会自动重装。')
                self.state['deliveryError'] = self.error
                self.persist()
        finally:
            self.install_busy = False

    def worker(self):
        while not self.stop.is_set():
            try:
                self.update()
            except (ValueError, OSError) as exc:
                with self.lock:
                    code = str(exc) if re.fullmatch(r'E_[A-Z_]+', str(exc)) else 'E_DEVICE_CHECK'
                    self.stage = 'error'
                    self.error = error(code, '暂时无法核对手机连接。', '检查 VPN、Wi-Fi 和无线调试后，再点击连接手机。')
            self.stop.wait(4)


def error(code, message, next_step):
    return {'code': code, 'message': message, 'nextStep': next_step}


def handler(app):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def reply(self, code, value, content_type='application/json; charset=utf-8', extra=None):
            data = value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode()
            self.send_response(code)
            headers = {'Content-Type': content_type, 'Content-Length': str(len(data)),
                       'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                       'Referrer-Policy': 'no-referrer',
                       'Content-Security-Policy': "default-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"}
            for key, value in {**headers, **(extra or {})}.items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.headers.get('Host') != urlsplit(app.config['origin']).netloc:
                return self.reply(403, {'error': error('E_HOST', '入口不匹配。', '请重新扫码。')})
            route = urlsplit(self.path).path
            assets = {'/first-connect/': ('index.html', 'text/html; charset=utf-8'),
                      '/first-connect/app.js': ('app.js', 'text/javascript; charset=utf-8'),
                      '/first-connect/styles.css': ('styles.css', 'text/css; charset=utf-8')}
            if route in assets:
                name, mime = assets[route]
                return self.reply(200, (Path(__file__).parent / name).read_bytes(), mime)
            if not app.authenticate(self.headers.get('Cookie')):
                return self.reply(401, {'error': error('E_AUTH', '请先扫码建立连接。', '从自己的工作室重新获取二维码。')})
            if route == '/first-connect/ca.cer':
                return self.reply(200, (app.vpn_base / 'public/root-ca.pem').read_bytes(),
                                  'application/x-x509-ca-cert', {'Content-Disposition': 'attachment; filename="harmony-vpn-ca.cer"'})
            if route == '/first-connect/api/status':
                try:
                    return self.reply(200, app.status())
                except (ValueError, OSError):
                    return self.reply(503, {'error': error('E_STATE', '工作室暂时无法读取接入状态。', '稍后刷新页面。')})
            self.reply(404, {})

        def do_POST(self):
            if self.headers.get('Host') != urlsplit(app.config['origin']).netloc or self.headers.get('Origin') != app.config['origin']:
                return self.reply(403, {'error': error('E_ORIGIN', '请从工作室页面操作。', '请重新扫码。')})
            if self.headers.get('Sec-Fetch-Site') not in (None, 'same-origin'):
                return self.reply(403, {'error': error('E_ORIGIN', '入口不匹配。', '请重新扫码。')})
            if not self.headers.get('Content-Type', '').lower().startswith('application/json'):
                return self.reply(415, {})
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 1 <= length <= 2048:
                    raise ValueError('E_INPUT')
                value = json.loads(self.rfile.read(length))
                if not isinstance(value, dict):
                    raise ValueError('E_INPUT')
                route = urlsplit(self.path).path
                if route == '/first-connect/api/session' and set(value) == {'token'}:
                    session, lifetime = app.session(value['token'])
                    return self.reply(200, {'authenticated': True}, extra={'Set-Cookie':
                        f'{COOKIE}={session}; Path=/first-connect/; Max-Age={lifetime}; Secure; HttpOnly; SameSite=Strict'})
                if not app.authenticate(self.headers.get('Cookie')):
                    return self.reply(401, {'error': error('E_AUTH', '会话已失效。', '请重新扫码。')})
                if route == '/first-connect/api/connect' and set(value) == {'port'}:
                    return self.reply(202, app.connect(value['port']))
                if route == '/first-connect/api/install' and value == {}:
                    return self.reply(202, app.install())
                return self.reply(404, {})
            except (ValueError, OSError) as exc:
                code = str(exc) if re.fullmatch(r'E_[A-Z_]+', str(exc)) else 'E_INPUT'
                status = 401 if code == 'E_INVITATION' else 409 if code in ('E_NOT_READY', 'E_BUSY') else 400
                self.reply(status, {'error': error(code, '当前操作未完成。', '检查填写内容和连接状态后重试。')})
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('init', 'issue', 'serve', 'status'))
    parser.add_argument('--origin')
    parser.add_argument('--hdc')
    parser.add_argument('--bundle')
    parser.add_argument('--hours', type=int, default=12)
    args = parser.parse_args()
    if args.action == 'init':
        if not args.origin or urlsplit(args.origin).scheme != 'https' or not Path(args.hdc or '').is_file():
            raise ValueError('E_CONFIG')
        BASE.mkdir(mode=0o700, exist_ok=True)
        config = {'origin': args.origin.rstrip('/'), 'hdc': args.hdc}
        if args.bundle:
            config['bundleName'] = args.bundle
            expected_bundle(config)
        previous = read_private(BASE / 'config.json')
        if previous and previous != config:
            raise ValueError('E_CONFIG_CONFLICT')
        save(BASE / 'config.json', config)
        print('{"initialized":true}')
    elif args.action == 'issue':
        if read_private(BASE / 'config.json', {}).get('bundleName'):
            raise ValueError('E_USE_WORKSHOP_WIZARD')
        issue_invitation(BASE, args.hours)
        print('{"issued":true,"invitationFile":"/var/lib/harmony-first-connect/invitation.json"}')
    elif args.action == 'status':
        app = Bootstrap()
        print(json.dumps({'configured': True, 'installation': app.state.get('installation', 'not_started'),
                          'deviceDetected': bool(app.state.get('udid'))}))
    else:
        app = Bootstrap()
        threading.Thread(target=app.worker, daemon=True).start()
        ThreadingHTTPServer(('127.0.0.1', 18765), handler(app)).serve_forever()


if __name__ == '__main__':
    main()
