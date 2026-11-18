"""Verify the launcher resources actually compiled into a personal app HAP."""
import base64
import hashlib
import json
import re
import sys
import zipfile
from pathlib import PurePosixPath

DEFAULT_ICON = "e1bb11812838d794326bd300cf8d976b95106df5fb6337e3eeab1191f84ada2d"


def check(archive):
    def read(name):
        info = archive.getinfo(name)
        if not 0 < info.file_size <= 4 * 1024 * 1024:
            raise ValueError("resource size")
        return archive.read(info)

    files = [PurePosixPath(p) for p in archive.namelist() if p.startswith('resources/base/media/')]
    def resource(ref, depth=0):
        if not isinstance(ref, str) or not re.fullmatch(r'\$media:[A-Za-z_][A-Za-z0-9_]*', ref):
            raise ValueError('launcher media reference')
        candidates = [p for p in files if p.stem == ref[7:]]
        if len(candidates) != 1 or depth > 2:
            raise ValueError('launcher resource')
        asset = candidates[0]
        data = read(str(asset))
        if hashlib.sha256(data).hexdigest() == DEFAULT_ICON:
            raise ValueError('template resource')
        if asset.suffix == '.json':
            layers = json.loads(data)['layered-image']
            front = resource(layers['foreground'], depth + 1)
            if not str(layers['background']).startswith('$color:'):
                back = resource(layers['background'], depth + 1)
                return [front[0], back[0]]
            return front
        return [base64.b64encode(data).decode('ascii') if asset.suffix=='.png' and len(data)<=1024*1024 else '']

    manifest = json.loads(read('module.json'))
    app_icon = manifest['app'].get('icon')
    module = manifest['module']
    preview = resource(app_icon)
    for ability in module.get('abilities', []):
        if ability.get('name') == module.get('mainElement') or any(
            'entity.system.home' in skill.get('entities', []) for skill in ability.get('skills', [])
        ):
            preview = resource(ability.get('icon') or module.get('icon') or app_icon)
    return preview


if __name__ == '__main__':
    try:
        with zipfile.ZipFile(sys.argv[1]) as hap:
            print(json.dumps(check(hap)))
    except (ValueError, KeyError, TypeError, OSError, zipfile.BadZipFile):
        sys.exit('E_APP_ICON_DESIGN')
