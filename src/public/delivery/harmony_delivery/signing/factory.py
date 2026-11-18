"""One-time debug signing for a locally registered, isolated application."""
import os
from datetime import datetime
from pathlib import Path
import re

from .deveco import SigningService, _error
from .project import WORKSPACES, read_json5


class FactorySigningService(SigningService):
    def __init__(self, project, deveco_home, **kwargs):
        super().__init__(project, deveco_home, **kwargs)
        self.bundle = None

    def _lab(self, *, unsigned):
        try:
            apps = (self.workspace_root / 'apps').resolve(strict=True)
            path = self.project.absolute()
            if any(p.is_symlink() for p in (path, *path.parents)):
                raise ValueError()
            project = path.resolve(strict=True)
            app_id = project.name
            if project.parent != apps or not re.fullmatch(r'app-[a-f0-9]{16}', app_id):
                raise ValueError()
            paths = [project / 'app-definition.json', project / 'AppScope/app.json5',
                     project / 'entry/src/main/module.json5', project / 'build-profile.json5']
            if any(p.is_symlink() or not p.is_file() or any(q.is_symlink() for q in p.parents) for p in paths):
                raise ValueError()
            definition, app, module, config = (read_json5(p) for p in paths)
            provisional = 'com.harmonyfactory.app.a' + app_id[4:]
            kind = definition.get('bundleType', 'app') if isinstance(definition, dict) else None
            bundle = definition.get('bundleName') if isinstance(definition, dict) else None
            if kind not in ('app', 'atomicService') or (kind == 'app' and bundle not in (provisional, 'com.hespercraft.generated.a' + app_id[4:])) or (kind == 'atomicService' and not (re.fullmatch(r'com\.atomicservice\.[0-9]+', str(bundle)) or (unsigned and bundle == provisional))) or (kind == 'atomicService' and (app.get('app', {}).get('bundleType') != 'atomicService' or module.get('module', {}).get('installationFree') is not True)) or (kind == 'app' and app.get('app', {}).get('bundleType', 'app') != 'app'):
                raise ValueError()
            if not isinstance(definition, dict) or set(definition) not in ({'version', 'appId', 'bundleName', 'name', 'createdAt'}, {'version', 'appId', 'bundleName', 'name', 'createdAt', 'bundleType'}) or type(definition.get('version')) is not int or definition['version'] != 1 or definition.get('appId') != app_id or definition.get('bundleName') != bundle or not isinstance(definition.get('name'), str) or not 1 <= len(definition['name'].strip()) <= 60 or len(definition['name']) > 60 or any(ord(c) < 32 for c in definition['name']) or not isinstance(definition.get('createdAt'), str) or app.get('app', {}).get('bundleName') != bundle or not isinstance(module.get('module'), dict):
                raise ValueError()
            created = datetime.fromisoformat(definition['createdAt'].replace('Z', '+00:00'))
            if created.tzinfo is None:
                raise ValueError()
            section = config['app']
            products, signing = section['products'], section.get('signingConfigs', [])
            if not isinstance(products, list) or len(products) != 1 or products[0].get('name') != 'default' or not isinstance(signing, list):
                raise ValueError()
            if unsigned and (signing or products[0].get('signingConfig') or (project / '.factory-signing-attempted').exists()):
                raise ValueError()
            self.bundle = bundle
            return project, config
        except (OSError, ValueError, TypeError, AttributeError, KeyError, ImportError):
            raise _error('E_SIGNING_PROJECT', '请检查新应用注册、工程路径与未签名配置。') from None

    def _profile_requirements(self):
        return self.bundle, []

    def _run(self, arguments, **kwargs):
        if arguments[:2] == ['signature', 'generate']:
            project = Path(kwargs['cwd'])
            try:
                fd = os.open(project / '.factory-signing-attempted', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                try:
                    os.write(fd, b'one-time signing attempted\n')
                    os.fsync(fd)
                finally:
                    os.close(fd)
            except OSError:
                raise _error('E_SIGNING_ATTEMPTED', '该应用已尝试准备签名；请检查并沿用现有身份。') from None
        return super()._run(arguments, **kwargs)

    def prepare(self):
        result = super().prepare()
        result['buildProfilePath'] = str((self.project.resolve(strict=True) / 'build-profile.json5'))
        return result
