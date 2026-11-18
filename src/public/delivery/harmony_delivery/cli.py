"""The delivery module's single command interface."""
import argparse
import sys


def main(argv=None):
    import sys
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(prog='harmony-delivery', description='构建、部署与设备诊断；外部操作需显式调用')
    commands = parser.add_subparsers(dest='command', required=True)
    build = commands.add_parser('build', help='上传指定应用工程并触发云构建')
    build.add_argument('project', help='courier / dice / signing-demo 或工程路径')
    build.add_argument('--remote-dir', required=True, help='远端应用工程绝对路径')
    commands.add_parser('deploy-relay', help='部署 Relay 并启用 systemd 服务')
    ui = commands.add_parser('check-device-ui', help='经 SSH / hdc 对当前 Courier 前台界面做只读 smoke 检查')
    ui.add_argument('--bundle', default='com.harmonyfactory.courier.firstconnect')
    enroll = commands.add_parser('enroll-device', help='用显式本机 HDC 初始化 Courier 的首次设备凭据')
    enroll.add_argument('--hdc', required=True, help='本机 HDC 可执行文件')
    enroll.add_argument('--target', required=True, help='已授权 USB 序列号或直连局域网 HDC target')
    enroll.add_argument('--bundle', default='com.harmonyfactory.courier.firstconnect', help='目标 Courier 包名')
    profile = commands.add_parser('check-profile', help='只读检查调试 Profile 内容，不验证签名')
    profile.add_argument('profile', help='调试 Profile 文件')
    profile.add_argument('--bundle', required=True, help='目标应用包名')
    profile.add_argument('--require-acl', action='append', default=[], help='必须包含的权限，可重复')
    signing = commands.add_parser('signing', help='项目签名能力，底层使用本机官方 DevEco CLI')
    signing_commands = signing.add_subparsers(dest='signing_action', required=True)
    for action, description in [
            ('doctor', '检查官方工具和独立无签名实验工程'),
            ('inspect', '只读检查实验工程是否已配置签名'),
            ('status', '检查官方工具登录状态，不触发登录'),
            ('login', '显式打开官方开发者账号授权流程'),
            ('prepare', '为独立实验工程生成并检查调试签名内容')]:
        operation = signing_commands.add_parser(action, help=description)
        operation.add_argument('--project', required=True, help='local/workspaces 下的独立后台实验工程')
        operation.add_argument('--deveco-home', help='DevEco 安装目录，未指定时读取 DEVECO_HOME')
        operation.add_argument('--progress', action='store_true', help='向 stderr 输出脱敏阶段 JSONL，stdout 保留最终结果')
    app_signing = signing_commands.add_parser('prepare-app', help='为新注册应用一次性准备独立签名')
    app_signing.add_argument('--project', required=True)
    app_signing.add_argument('--deveco-home', required=True)
    app_signing.add_argument('--progress', action='store_true')
    doctor = commands.add_parser('doctor', help='只读检查本机开发环境')
    doctor.add_argument('--deveco-home', required=True)
    doctor.add_argument('--project')
    args = parser.parse_args(argv)
    if args.command == 'signing':
        import json
        import os
        from .signing import SigningService, SigningError
        try:
            def report_stage(event):
                if args.progress:
                    print(json.dumps({'event': 'signing_stage', **event}, ensure_ascii=False,
                                     separators=(',', ':')), file=sys.stderr, flush=True)
            if args.signing_action == 'prepare-app':
                from .signing.factory import FactorySigningService
                service = FactorySigningService(args.project, args.deveco_home, on_stage=report_stage)
                method = service.prepare
            else:
                service = SigningService(args.project, args.deveco_home or os.environ.get('DEVECO_HOME'), on_stage=report_stage)
                method = service.auth_status if args.signing_action == 'status' else getattr(service, args.signing_action)
            result = method()
        except SigningError as error:
            result = error.result()
        except Exception:
            result = {'status': 'failed', 'code': 'E_SIGNING_OPERATION',
                      'next': '请检查本机签名工具和实验工程配置后重试。'}
        print(json.dumps(result, ensure_ascii=False, separators=(',', ':')))
        return 1 if result.get('status') == 'failed' else 0
    if args.command == 'doctor':
        import json
        from .environment import inspect_environment
        print(json.dumps(inspect_environment(args.deveco_home, identity_project=args.project), ensure_ascii=False, separators=(',', ':')))
        return 0
    if args.command == 'check-profile':
        import json
        from .profile_check import check_profile, ProfileError
        try:
            result = check_profile(args.profile, args.bundle, args.require_acl)
        except ProfileError as error:
            result = {'status': 'failed', 'code': error.code, 'next': error.action,
                      'signatureVerified': False, 'deviceAuthorizationVerified': False}
        print(json.dumps(result, ensure_ascii=False, separators=(',', ':')))
        return 0 if result['status'] == 'passed' else 1
    try:
        if args.command == 'build':
            from .cloud_build import build_project
            from .project import resolve_project
            build_project(resolve_project(args.project), args.remote_dir)
        elif args.command == 'deploy-relay':
            from .deploy_relay import deploy
            deploy()
        elif args.command == 'check-device-ui':
            from .diagnostics.device_ui import main as check
            return check(['--bundle', args.bundle])
        elif args.command == 'enroll-device':
            import json
            from .enroll_device import enroll as initialize_device
            print(json.dumps(initialize_device(args.hdc, args.target, bundle=args.bundle), separators=(',', ':')))
    except (ValueError, RuntimeError, TimeoutError) as error:
        parser.exit(1, str(error) + '\n')
    except Exception as error:
        from .enroll_device import EnrollmentError
        if isinstance(error, EnrollmentError):
            parser.exit(1, str(error) + '\n')
        code = getattr(error, 'code', 'E_DELIVERY_OPERATION')
        parser.exit(1, str(code) + '\n')
    return 0
