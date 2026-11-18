"""Narrow validation for the independently prepared background lab."""
from pathlib import Path

LAB_BUNDLE = 'com.harmonyfactory.backgroundlab'
ACL = 'ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM'
ROOT = Path(__file__).resolve().parents[5]
WORKSPACES = ROOT / 'local' / 'workspaces'
MAX_JSON = 1024 * 1024


def read_json5(path):
    import json5
    with path.open('rb') as stream:
        data = stream.read(MAX_JSON + 1)
    if len(data) > MAX_JSON:
        raise ValueError('oversize')
    return json5.loads(data.decode('utf-8'), allow_duplicate_keys=False)


def checked_lab(path, workspace_root=WORKSPACES, unsigned=True):
    path = Path(path).absolute()
    root = Path(workspace_root).resolve(strict=True)
    if any(item.is_symlink() for item in (path, *path.parents)) or not path.is_dir():
        raise ValueError('project')
    resolved = path.resolve(strict=True)
    if resolved == root or root not in resolved.parents:
        raise ValueError('scope')
    relative = resolved.relative_to(root)
    current = root
    for part in relative.parts:
        current = current / part
        if current.is_symlink():
            raise ValueError('link')
    for file in (resolved / 'AppScope' / 'app.json5', resolved / 'build-profile.json5',
                 resolved / 'entry' / 'src' / 'main' / 'module.json5'):
        if file.is_symlink() or not file.is_file() or any(p.is_symlink() for p in file.parents if p != resolved.parent):
            raise ValueError('file')
    app = read_json5(resolved / 'AppScope' / 'app.json5')
    profile = read_json5(resolved / 'build-profile.json5')
    module = read_json5(resolved / 'entry' / 'src' / 'main' / 'module.json5')
    if app.get('app', {}).get('bundleName') != LAB_BUNDLE:
        raise ValueError('bundle')
    permissions = module.get('module', {}).get('requestPermissions', [])
    if not isinstance(permissions, list) or not any(isinstance(item, dict) and item.get('name') == ACL for item in permissions):
        raise ValueError('permission')
    app_profile = profile.get('app', {})
    products = app_profile.get('products', [])
    if not isinstance(products, list) or len(products) != 1 or products[0].get('name') != 'default':
        raise ValueError('product')
    signing = app_profile.get('signingConfigs', [])
    if not isinstance(signing, list) or (unsigned and (signing or products[0].get('signingConfig'))):
        raise ValueError('signing')
    return resolved, profile


def profile_path(project, profile):
    app = profile['app']
    name = app['products'][0].get('signingConfig')
    matching = [item for item in app['signingConfigs'] if isinstance(item, dict) and item.get('name') == name]
    if not name or len(matching) != 1:
        raise ValueError('signing')
    material = matching[0].get('material')
    if not isinstance(material, dict) or not isinstance(material.get('profile'), str) or not material['profile']:
        raise ValueError('material')
    return (project / material['profile']).resolve(strict=True)
