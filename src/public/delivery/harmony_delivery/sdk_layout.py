"""Resolve the two official SDK layouts without filesystem compatibility links."""
import os
from pathlib import Path


def sdk_layout(home, *, required=('java', 'hvigor', 'sign', 'unpack')):
    root = Path(home).resolve(strict=True)
    if not root.is_absolute() or not root.is_dir():
        raise ValueError('SDK root')
    ide = root / 'tools/hvigor'
    command_line = root / 'hvigor'
    if (ide / 'bin/hvigorw.js').is_file() or (root / 'jbr/bin' / ('java.exe' if os.name == 'nt' else 'java')).is_file():
        hvigor = ide
        java = root / 'jbr/bin' / ('java.exe' if os.name == 'nt' else 'java')
    elif (command_line / 'bin/hvigorw.js').is_file():
        hvigor = command_line
        configured = os.environ.get('JAVA_HOME')
        if configured and not Path(configured).is_absolute():
            raise ValueError('JAVA_HOME')
        java = (Path(configured).resolve(strict=True) / 'bin/java') if configured else None
    else:
        raise ValueError('Hvigor')
    paths = {
        'root': root,
        'sdk': root / 'sdk',
        'java': java,
        'hvigor': hvigor / 'bin/hvigorw.js',
        'decipher': hvigor / 'hvigor-ohos-plugin/src/utils/decipher-util.js',
        'sign': root / 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar',
        'unpack': root / 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar',
        'hdc': root / 'sdk/default/openharmony/toolchains' / ('hdc.exe' if os.name == 'nt' else 'hdc'),
    }
    if not all(paths[key] is not None and paths[key].is_file() for key in required):
        raise ValueError('SDK components')
    return paths
