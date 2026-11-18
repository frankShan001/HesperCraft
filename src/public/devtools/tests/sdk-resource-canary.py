#!/usr/bin/env python3
"""Run a public unsigned SDK canary in a pre-created isolated Foreman home.

Run inside the transient systemd resource unit described in the handoff. The
caller supplies only toolchain paths and the canary ID; this script never opens
the real Foreman home or signing configuration.
"""
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import stat
import sys

ROOT = Path('/opt/harmony-factory/node')
WORKSPACES = ROOT/'local/workspaces'
# Stage the public warmup module beside this probe, so the test does not
# require upgrading the running node source before measuring its new limits.
WARMUP = Path(__file__).resolve().with_name('hvigor-warmup.py')


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,39}', sys.argv[1]):
        raise ValueError('E_CANARY_ID')
    foreman = pwd.getpwnam('harmony-foreman')
    if os.getuid() != foreman.pw_uid:
        raise ValueError('E_CANARY_USER')
    workspace = WORKSPACES/('sdk-resource-'+sys.argv[1])
    home = workspace/'home'
    for path in (workspace, home):
        if path.is_symlink():
            raise ValueError('E_CANARY_PATH')
        st = path.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != foreman.pw_uid or stat.S_IMODE(st.st_mode) != 0o700:
            raise ValueError('E_CANARY_PATH')
    paths = [Path(os.environ.get(k,'')) for k in ('CANARY_SDK_HOME','CANARY_NODE','CANARY_JAVA_HOME')]
    if any(not p.is_absolute() for p in paths):
        raise ValueError('E_TOOLCHAIN')
    sdk, node, java = paths
    hvigor = sdk/'hvigor/bin/hvigorw.js'
    wrapper = home/'.hvigor/wrapper/tools/10.28.2/node_modules/pnpm/bin/pnpm.cjs'
    if not all(p.is_file() for p in (node,java/'bin/java',hvigor,wrapper)):
        raise ValueError('E_TOOLCHAIN')
    spec = importlib.util.spec_from_file_location('public_sdk_warmup', WARMUP)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    result = module.warmup(workspace, home, (sdk, node, java, hvigor))
    print(json.dumps(result, separators=(',', ':')))
    return 0 if result['sdkReady'] else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError) as exc:
        code = str(exc) if re.fullmatch(r'E_[A-Z0-9_]+', str(exc)) else 'E_CANARY_FAILED'
        print(json.dumps({'sdkReady':False,'error':code}), file=sys.stderr)
        sys.exit(1)
