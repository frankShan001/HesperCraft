"""Read-only, redacted readiness checks for the local factory node."""
import os
from pathlib import Path
import shutil
from .signing.deveco import SigningError
from .sdk_layout import sdk_layout


def inspect_environment(deveco_home, *, identity_project=None, signing_service=None):
    home = Path(deveco_home) if deveco_home else None
    valid = bool(home and home.is_absolute() and home.is_dir())
    def present(relative):
        return bool(valid and (home / relative).is_file())
    node = bool(shutil.which('node'))
    try:
        layout = sdk_layout(home, required=()) if valid else None
    except (OSError, ValueError, TypeError):
        layout = None
    java = bool(layout and layout['java'] and layout['java'].is_file())
    hvigor = bool(layout and layout['hvigor'].is_file())
    sdk = present('sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar') and present('sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar')
    checks = []
    def add(code, label, ok, next_step):
        checks.append({'code': code, 'label': label, 'status': 'ready' if ok else 'unavailable', 'next': '' if ok else next_step})
    add('SDK', 'HarmonyOS SDK', sdk, '请配置完整 DevEco SDK。')
    add('NODE', 'Node.js', node, '请安装 Node.js 并配置 PATH。')
    add('JAVA', 'Java', java, '请检查 DevEco Java 或 Linux 命令行工具的 JAVA_HOME。')
    add('HVIGOR', 'Hvigor', hvigor, '请检查 DevEco 构建工具。')
    if signing_service is not None:
        try:
            authenticated = signing_service.auth_status()['status'] == 'logged_in'
        except (SigningError, OSError, ValueError, KeyError):
            authenticated = False
        add('OFFICIAL_AUTH', '独立实验签名工具授权', authenticated, '请检查独立实验工具的登录状态。')
    else:
        try:
            from .signing.agc_cli import _read_config
            _read_config(os.environ.get('FACTORY_AGC_CONFIG','/etc/harmony-node/agc-signing.json'))
            configured = True
        except Exception:
            configured = False
        checks.append({'code':'AGC_CONFIG','label':'华为签名配置',
                       'status':'configured' if configured else 'not_configured',
                       'next':'请在工作室管理网页检查华为签名授权。' if not configured else ''})
        checks.append({'code':'AGC_REMOTE','label':'华为签名连接', 'status':'not_checked',
                       'next':'请在工作室管理网页运行只读连接检查。'})
    if identity_project:
        try:
            from .signing.factory import FactorySigningService
            _, config = FactorySigningService(identity_project, home)._lab(unsigned=False)
            app = config['app']
            configured = bool(app.get('signingConfigs') and app['products'][0].get('signingConfig'))
        except Exception:
            configured = False
        checks.append({'code':'IDENTITY','label':'应用签名配置',
                       'status':'configured' if configured else 'not_configured',
                       'next':'' if configured else '请检查应用注册及已有签名配置。'})
    else:
        checks.append({'code':'IDENTITY', 'label':'应用签名配置', 'status':'not_checked', 'next':'选择应用后检查签名配置。'})
    return {'checks': checks}
