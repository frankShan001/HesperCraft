"""Internal fixed JSON protocol for the Foreman sign-only adapter."""
import json
import os
import sys
from .external_hap import ExternalHapError, sign_external_hap
from .signing.project import WORKSPACES

FIELDS = {'taskId', 'project', 'unsigned', 'unsignedSha256', 'baseline', 'baselineSha256', 'bundleName', 'versionName', 'versionCode'}

def main():
    raw = sys.stdin.buffer.read(8193)
    if len(raw) > 8192:
        raise ExternalHapError('E_EXTERNAL_INPUT')
    try:
        request = json.loads(raw)
        if not isinstance(request, dict) or set(request) != FIELDS:
            raise ValueError()
    except (ValueError, UnicodeError):
        raise ExternalHapError('E_EXTERNAL_INPUT') from None
    result = sign_external_hap(project=request['project'], unsigned=request['unsigned'], unsigned_sha256=request['unsignedSha256'],
        baseline=request['baseline'], baseline_sha256=request['baselineSha256'], bundle_name=request['bundleName'],
        version_name=request['versionName'], version_code=request['versionCode'], deveco_home=os.environ.get('DEVECO_HOME'),
        private_root=str(WORKSPACES.parent), workspace_root=str(WORKSPACES), task_id=request['taskId'])
    return {'ok': True, 'result': result}

if __name__ == '__main__':
    try:
        print(json.dumps(main(), separators=(',', ':')))
    except ExternalHapError as error:
        print(json.dumps({'ok': False, 'code': error.code, 'retryable': error.retryable is True}, separators=(',', ':')))
        sys.exit(1)
    except Exception:
        print('{"ok":false,"code":"E_EXTERNAL_SIGN_TOOL","retryable":false}')
        sys.exit(1)
