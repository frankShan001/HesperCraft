"""Explicit and tightly scoped wrapper for the locally installed DevEco CLI."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import secrets
from contextlib import contextmanager

from ..profile_check import ProfileError, check_profile
from ..sdk_layout import sdk_layout
from .project import ACL, LAB_BUNDLE, WORKSPACES, checked_lab, profile_path

CLI_VERSION = '1.3.10'
DELIVERY = Path(__file__).resolve().parents[2]
ANSI = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
VERSION = r'[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}(?:-[0-9A-Za-z.-]{1,80})?(?:\+[0-9A-Za-z.-]{1,80})?'
CLI_NOTICE = re.compile(r'New cli version ' + VERSION + r' available, run `devecocli update` to update')
DOCS_NOTICE = re.compile(r'New docs version ' + VERSION + r' available, run `devecocli docs update` to upgrade')
TOOLCHAIN_PATH_ENV = ('DEVECO_CLI_STUDIO_PATH', 'DEVECO_CLI_CLT_PATH', 'DEVECO_HOME',
                      'DEVECO_PATH', 'DEVECO_SDK_HOME', 'JAVA_HOME')


def cli_toolchain_env(home, layout, *, inherited=None, java_home=None):
    """Pin one official toolchain source; never inherit a competing Studio/CLT root."""
    env = dict(os.environ if inherited is None else inherited)
    prior_java = env.get('JAVA_HOME')
    for key in TOOLCHAIN_PATH_ENV:
        env.pop(key, None)
    root = layout['root']
    if layout['hvigor'] == root / 'tools/hvigor/bin/hvigorw.js':
        env['DEVECO_CLI_STUDIO_PATH'] = str(root)
        env['DEVECO_HOME'] = str(root)
        studio_java = root / 'jbr' / 'bin' / ('java.exe' if os.name == 'nt' else 'java')
        selected_java = java_home or ((root / 'jbr') if studio_java.is_file() else prior_java)
    elif layout['hvigor'] == root / 'hvigor/bin/hvigorw.js':
        env['DEVECO_CLI_CLT_PATH'] = str(root)
        selected_java = java_home or prior_java
    else:
        raise ValueError('toolchain layout')
    env['DEVECO_SDK_HOME'] = str(root / 'sdk')
    if selected_java:
        java_root = Path(selected_java)
        java_binary = java_root / 'bin' / ('java.exe' if os.name == 'nt' else 'java')
        if not java_root.is_absolute() or not java_binary.is_file():
            raise ValueError('JAVA_HOME')
        env['JAVA_HOME'] = str(java_root.resolve(strict=True))
        env['PATH'] = str(java_binary.parent) + os.pathsep + env.get('PATH', '')
    return env


class SigningError(Exception):
    def __init__(self, code, action):
        self.code, self.action = code, action
        super().__init__(code)

    def result(self):
        return {'status': 'failed', 'code': self.code, 'next': self.action}


def _error(code, action):
    return SigningError(code, action)


class SigningService:
    def __init__(self, project, deveco_home, *, runner=None, package_root=None,
                 workspace_root=None, node=None, profile_checker=None, on_stage=None):
        self.project = Path(project)
        self.deveco_home = Path(deveco_home) if deveco_home else None
        self.runner = runner or subprocess.run
        configured_package = package_root if package_root is not None else os.environ.get('DEVECO_CLI_PACKAGE_ROOT')
        self.package_root = (Path(configured_package) if configured_package else
                             DELIVERY / 'node_modules' / '@deveco' / 'deveco-cli')
        self.workspace_root = Path(workspace_root) if workspace_root else WORKSPACES
        self.node = node or shutil.which('node')
        self.profile_checker = profile_checker or check_profile
        self.on_stage = on_stage

    def _emit_stage(self, stage, state):
        if self.on_stage:
            try:
                self.on_stage({'stage': stage, 'state': state})
            except Exception:
                pass

    @contextmanager
    def _phase(self, stage):
        self._emit_stage(stage, 'started')
        try:
            yield
        except Exception:
            self._emit_stage(stage, 'failed')
            raise
        else:
            self._emit_stage(stage, 'completed')

    def _tool(self):
        try:
            if not self.deveco_home or not self.deveco_home.is_absolute() or not self.node:
                raise ValueError('tools')
            sdk_layout(self.deveco_home, required=('hvigor', 'sign'))
            if not self.package_root.is_absolute():
                raise ValueError('package path')
            package = self.package_root.resolve(strict=True)
            with (package / 'package.json').open(encoding='utf-8') as stream:
                info = json.load(stream)
            if info.get('name') != '@deveco/deveco-cli' or info.get('version') != CLI_VERSION:
                raise ValueError('version')
            spec = info.get('bin')
            entry = spec.get('devecocli') if isinstance(spec, dict) else spec
            if not isinstance(entry, str) or not entry:
                raise ValueError('entry')
            binary = (package / entry).resolve(strict=True)
            if package not in binary.parents or not binary.is_file():
                raise ValueError('entry')
            return binary
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            raise _error('E_SIGNING_TOOL', '请配置 DevEco Studio 和已安装的指定版本 CLI。') from None

    def _lab(self, *, unsigned):
        try:
            return checked_lab(self.project, self.workspace_root, unsigned=unsigned)
        except (OSError, ValueError, TypeError, AttributeError, KeyError, ImportError):
            raise _error('E_SIGNING_PROJECT', '请使用独立后台实验工程并检查构建配置。') from None

    def doctor(self):
        with self._phase('doctor'):
            self._tool()
            self._lab(unsigned=True)
            return {'status': 'ready', 'next': '请显式检查登录状态后再准备调试签名。'}

    def inspect(self):
        with self._phase('inspect'):
            self._tool()
            _, profile = self._lab(unsigned=False)
            app = profile['app']
            configured = bool(app.get('signingConfigs') or app['products'][0].get('signingConfig'))
            return {'status': 'inspected', 'signingConfigured': configured,
                    'next': '签名准备仅支持尚未配置签名的独立实验工程。'}

    def _run(self, arguments, *, cwd=None, timeout=120, signing=False):
        binary = self._tool()
        try:
            layout = sdk_layout(self.deveco_home, required=('hvigor', 'sign'))
            env = cli_toolchain_env(self.deveco_home, layout)
        except (OSError, ValueError, TypeError):
            raise _error('E_SIGNING_TOOL', '请检查 DevEco 工具链和 Java 路径。') from None
        # Keep the official blocked-version and update checks enabled.
        env.pop('DEVECO_CLI_DISABLE_UPDATE', None)
        try:
            result = self.runner([str(self.node), str(binary), *arguments], cwd=str(cwd) if cwd else None,
                                 env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, timeout=timeout, check=False)
            output = result.stdout.decode('utf-8', 'replace') if isinstance(result.stdout, bytes) else result.stdout
            if not isinstance(output, str) or len(output) > 65536:
                raise ValueError('output')
            return result.returncode, ANSI.sub('', output).strip()
        except subprocess.TimeoutExpired:
            if signing:
                raise _error('E_SIGNING_UNCERTAIN', '签名进程状态不确定，锁已保留；请先核对官方工具进程与工程状态。') from None
            raise _error('E_SIGNING_CLI', '官方 CLI 检查超时，请检查运行环境后重试。') from None
        except (OSError, ValueError, TypeError, subprocess.SubprocessError):
            raise _error('E_SIGNING_CLI', '请检查官方 CLI 和本机运行环境后重试。') from None

    def auth_status(self):
        with self._phase('auth_status'):
            return self._auth_status()

    def _auth_status(self):
        code, output = self._run(['auth', 'status'])
        if code != 0:
            raise _error('E_AUTH_STATUS', '无法检查登录状态，请检查网络及官方 CLI。')
        output = output.replace('\r\n', '\n')
        status, separator, notices = output.partition('\n\n')
        if separator:
            lines = notices.split('\n')
            valid = ((len(lines) == 1 and (CLI_NOTICE.fullmatch(lines[0]) or DOCS_NOTICE.fullmatch(lines[0]))) or
                     (len(lines) == 2 and CLI_NOTICE.fullmatch(lines[0]) and DOCS_NOTICE.fullmatch(lines[1])))
            if not valid:
                raise _error('E_AUTH_UNKNOWN', '登录状态无法识别，请使用官方 CLI 核对。')
        if status == 'Not logged in':
            return {'status': 'logged_out', 'next': '请显式运行登录命令。'}
        if re.fullmatch(r'Current user: [^\r\n\x00-\x1f]{1,256}', status):
            return {'status': 'logged_in', 'next': '可显式准备独立调试签名。'}
        raise _error('E_AUTH_UNKNOWN', '登录状态无法识别，请使用官方 CLI 核对。')

    def login(self):
        with self._phase('login'):
            code, _ = self._run(['auth', 'login', '--no-prompt'], timeout=300)
            if code != 0:
                raise _error('E_AUTH_LOGIN', '登录未完成，请检查浏览器授权及网络。')
            return self.auth_status()

    def prepare(self):
        self._tool()
        project, _ = self._lab(unsigned=True)
        lock = project / '.factory-signing.lock'
        token = secrets.token_hex(32).encode('ascii')
        preserve_lock = False
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except OSError:
            raise _error('E_SIGNING_LOCKED', '实验工程正在使用或锁状态不明，请核对后再试。') from None
        try:
            try:
                with os.fdopen(fd, 'wb') as stream:
                    stream.write(token)
                    stream.flush()
                    os.fsync(stream.fileno())
            except OSError:
                raise _error('E_SIGNING_LOCKED', '无法安全建立实验工程锁，请检查后重试。') from None
            try:
                return self._prepare_locked()
            except SigningError as error:
                preserve_lock = error.code == 'E_SIGNING_UNCERTAIN'
                raise
        finally:
            try:
                if not preserve_lock:
                    with lock.open('rb') as stream:
                        owned = not lock.is_symlink() and stream.read(len(token) + 1) == token
                    if owned:
                        lock.unlink()
            except OSError:
                pass

    def _profile_requirements(self):
        return LAB_BUNDLE, [ACL]

    def _prepare_locked(self):
        if self.auth_status()['status'] != 'logged_in':
            raise _error('E_AUTH_REQUIRED', '请先显式登录官方 DevEco CLI。')
        # Recheck after the potentially slow authentication query.
        project, _ = self._lab(unsigned=True)
        with self._phase('generate'):
            code, _ = self._run(['signature', 'generate', '--product', 'default', '--type', 'debug'],
                                cwd=project, timeout=600, signing=True)
            if code != 0:
                raise _error('E_SIGNING_GENERATE', '调试签名未完成，请先检查官方工具进程与工程状态。')
        with self._phase('profile_check'):
            try:
                project, config = self._lab(unsigned=False)
                selected_profile = profile_path(project, config)
                self.profile_checker(selected_profile, *self._profile_requirements())
            except ProfileError as error:
                raise _error(error.code, error.action) from None
            except (OSError, ValueError, TypeError, KeyError):
                raise _error('E_SIGNING_PROFILE', '请检查官方工具生成的调试签名配置。') from None
        return {'status': 'prepared', 'signatureVerified': False, 'deviceAuthorizationVerified': False,
                'next': '请另行验证签名、设备授权和实际后台行为。'}
