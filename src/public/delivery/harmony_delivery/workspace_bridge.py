"""Local IPC adapter for environment checks and explicit Courier updates."""
import argparse
import json
import sys
from pathlib import Path

from .courier_update import CourierUpdateService, UpdateError
from .environment import inspect_environment


def handle(operation, deveco_home, manifest=None, receipt=None, project=None, package_id=None, target=None, device_udid_sha256=None):
    if operation == 'environment.check':
        return inspect_environment(deveco_home, identity_project=project)
    if operation not in ('courier.check', 'courier.upgrade', 'courier.status', 'courier.verify', 'courier.preflight', 'courier.installUpdate'):
        raise UpdateError('E_WORKSPACE_OP')
    if not manifest or not receipt or not Path(manifest).is_file():
        return {'status': 'unavailable', 'notes': '工作室尚未提供已核验的更新包。', 'updateAvailable': False}
    service = CourierUpdateService(manifest, receipt, deveco_home, local_hdc=True, target=target, device_udid_sha256=device_udid_sha256)
    if operation == 'courier.preflight':
        checked = service.preflight()
        artifact = Path(service._manifest()['hap'])
        return {**checked, 'artifactPath':str(artifact), 'bytes':artifact.stat().st_size}
    if operation == 'courier.installUpdate':
        if not package_id:
            raise UpdateError('E_PACKAGE_RECEIPT')
        return service.dispatch(phone_package_id=package_id)
    if operation == 'courier.upgrade':
        raise UpdateError('E_PACKAGE_REQUIRED')
    if operation == 'courier.verify':
        return service.verify(timeout=20)
    if operation == 'courier.status':
        state = service.status()
        if state['status'] in ('dispatched', 'verification_pending'):
            try:
                return service.verify(timeout=10)
            except UpdateError as error:
                return {**service.status(), 'code': error.code,
                        'notes': state['notes'] + '\n尚未完成装机核验，请保持长庚开物连接后再查询。'}
        return state
    return service.check()


def main(argv=None):
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser()
    parser.add_argument('operation', choices=['environment.check', 'courier.check', 'courier.upgrade', 'courier.status', 'courier.verify', 'courier.preflight', 'courier.installUpdate'])
    parser.add_argument('--deveco-home', required=True)
    parser.add_argument('--manifest')
    parser.add_argument('--receipt')
    parser.add_argument('--project')
    parser.add_argument('--package-id')
    parser.add_argument('--target')
    parser.add_argument('--device-udid-sha256')
    args = parser.parse_args(argv)
    try:
        data = handle(args.operation, args.deveco_home, args.manifest, args.receipt, args.project, args.package_id, args.target, args.device_udid_sha256)
        print(json.dumps({'ok': True, 'data': data}, ensure_ascii=False, separators=(',', ':')))
        return 0
    except Exception as error:
        code = getattr(error, 'code', 'E_WORKSPACE_DELIVERY')
        if not isinstance(code, str) or not code.startswith('E_'):
            code = 'E_WORKSPACE_DELIVERY'
        print(json.dumps({'ok': False, 'error': {'code': code}}, separators=(',', ':')))
        # A valid IPC error is delivered in JSON; process failure is a transport error.
        return 0


if __name__ == '__main__':
    raise SystemExit(main())
