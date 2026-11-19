#!/usr/bin/env python3
"""Read-only host check; explicitly install a fixed package set on a fresh Ubuntu host."""
import argparse
import json
import os
import shutil
import ctypes.util
from pathlib import Path
import subprocess
import sys

BASE = ('sudo', 'python3-venv', 'libgl1', 'acl')
CONTAINERS = ('podman', 'crun', 'uidmap', 'slirp4netns', 'apparmor')
HTTPS = ('nginx-core', 'openssl', 'ca-certificates')
MARKERS = tuple(Path(p) for p in ('/opt/harmony-factory/node', '/opt/harmony-factory/relay',
    '/etc/harmony-node/executor.json', '/var/lib/harmony-node/control',
    '/etc/systemd/system/harmony-control.service', '/etc/systemd/system/harmony-foreman.service',
    '/etc/systemd/system/hm-tunnel.service', '/usr/lib/systemd/system/hm-tunnel.service',
    '/lib/systemd/system/hm-tunnel.service'))
ADVICE = {
    'E_HOST_OS': '需要 Linux 服务宿主机。',
    'E_HOST_PROVISION': '请用本机软件源补齐 missing 中的能力，再运行预检。已有代理时可选择复用模式。',
    'E_HOST_ROOT': '执行安装需要 root；请通过已验证的初始化入口重试。',
    'E_HOST_FRESH_REQUIRED': '仅全新工作室可准备系统依赖；请通过初始化入口提供全新安装确认。',
    'E_EXISTING_NODE': '检测到已有工作室文件或服务，请保留现场并检查，不自动修改系统依赖。',
    'E_APT_UNAVAILABLE': '未找到系统 APT 或包查询工具，请检查 Ubuntu 基础系统。',
    'E_APT_LOCKED': '系统软件包管理器正在使用或锁状态异常，请等待现有操作结束并检查；不要删除锁文件。',
    'E_APT_TIMEOUT': '软件包操作超时，结果可能未完成；请检查系统包管理器状态后重试，不要删除锁文件。',
    'E_HOST_POLICY_CONFLICT': '系统已有软件包服务启动策略，请保留原文件并检查后重试。',
    'E_APT_FAILED': '系统软件包准备失败，请检查可信软件源、网络和系统包管理状态后重试。',
    'E_HOST_DEPENDENCIES': '缺少系统依赖；在全新工作室通过初始化入口执行依赖准备。',
}


def result(code, packages, missing=()):
    return {'ok': code == 'HOST_READY', 'code': code, 'next': ADVICE.get(code, ''),
            'packages': list(packages), 'missing': list(missing)}


def ubuntu_2404(os_release=Path('/etc/os-release'), platform=None):
    if (platform or sys.platform) != 'linux':
        return False
    try:
        fields = {}
        for line in os_release.read_text(encoding='utf8').splitlines():
            if '=' in line and not line.startswith('#'):
                key, value = line.split('=', 1)
                if key in ('ID', 'VERSION_ID'):
                    if key in fields: return False
                    fields[key] = value.strip().strip('"').strip("'")
        return fields.get('ID') == 'ubuntu' and fields.get('VERSION_ID') == '24.04'
    except (OSError, UnicodeError):
        return False


def prepare(*, execute=False, fresh=False, with_containers=False, with_https=False, os_release=Path('/etc/os-release'),
            platform=None, geteuid=None, markers=MARKERS, run=subprocess.run, policy_path=Path('/usr/sbin/policy-rc.d')):
    packages = BASE + (CONTAINERS if with_containers else ()) + (HTTPS if with_https else ())
    if (platform or sys.platform) != 'linux': return result('E_HOST_OS', packages)
    if execute and (geteuid or os.geteuid)() != 0: return result('E_HOST_ROOT', packages)
    if execute and not fresh: return result('E_HOST_FRESH_REQUIRED', packages)
    if execute and any(p.exists() or p.is_symlink() for p in markers): return result('E_EXISTING_NODE', packages)
    if not ubuntu_2404(os_release, platform):
        # Outside the reference distribution probe runtime capabilities, not Debian package names.
        commands = ['/usr/bin/sudo','/usr/bin/openssl','/usr/sbin/useradd','/usr/sbin/runuser',
                    '/usr/sbin/visudo','setfacl','getfacl','git']
        if with_containers: commands += ['/usr/bin/podman','crun','newuidmap','newgidmap','slirp4netns']
        if with_https: commands += ['/usr/sbin/nginx']
        missing = [c for c in commands if not shutil.which(c)]
        if not ctypes.util.find_library('GL'): missing.append('libGL.so.1')
        try:
            python_ready = run(['/usr/bin/python3','-c','import venv,ensurepip'], capture_output=True, timeout=10).returncode == 0
        except (OSError, subprocess.SubprocessError):
            python_ready = False
        if not python_ready: missing.append('/usr/bin/python3: venv + ensurepip')
        return result('E_HOST_PROVISION' if missing else 'HOST_READY', [], missing)
    env = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8',
           'DEBIAN_FRONTEND': 'noninteractive', 'NEEDRESTART_MODE': 'l'}
    def missing_packages():
        missing = []
        for package in packages:
            check = run(['/usr/bin/dpkg-query', '-W', '-f=${db:Status-Abbrev}', package],
                        shell=False, capture_output=True, text=True, timeout=15, env=env)
            if check.returncode != 0 or not check.stdout.startswith('ii '): missing.append(package)
        return missing
    try:
        missing = missing_packages()
        if not missing: return result('HOST_READY', packages)
        if not execute: return result('E_HOST_DEPENDENCIES', packages, missing)
        # Recheck immediately before any APT work. No apt configuration or repositories are altered.
        if any(p.exists() or p.is_symlink() for p in markers): return result('E_EXISTING_NODE', packages, missing)
        policy_stat = None
        policy_body = b'#!/bin/sh\nexit 101\n'
        if with_https and 'nginx-core' in missing:
            try:
                fd = os.open(policy_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o755)
            except FileExistsError:
                return result('E_HOST_POLICY_CONFLICT', packages, missing)
            with os.fdopen(fd, 'wb') as output:
                output.write(policy_body); output.flush(); os.fsync(output.fileno())
                policy_stat = os.fstat(output.fileno())
        try:
            for argv in (['/usr/bin/apt-get', 'update'],
                         ['/usr/bin/apt-get', 'install', '-y', '--no-install-recommends', *missing]):
                command = run(argv, shell=False, capture_output=True, text=True, timeout=900, env=env)
                if command.returncode:
                    diagnostic = (command.stderr or '') + (command.stdout or '')
                    code = 'E_APT_LOCKED' if any(x in diagnostic.lower() for x in ('could not get lock', 'unable to acquire the dpkg frontend lock', 'is another process using it')) else 'E_APT_FAILED'
                    return result(code, packages, missing)
        finally:
            if policy_stat is not None:
                try:
                    current = policy_path.lstat()
                    if (current.st_dev, current.st_ino) == (policy_stat.st_dev, policy_stat.st_ino) and policy_path.read_bytes() == policy_body:
                        policy_path.unlink()
                except OSError: pass
        missing = missing_packages()
        return result('HOST_READY' if not missing else 'E_APT_FAILED', packages, missing)
    except subprocess.TimeoutExpired:
        return result('E_APT_TIMEOUT', packages)
    except OSError:
        return result('E_APT_UNAVAILABLE', packages)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute', action='store_true')
    parser.add_argument('--fresh', action='store_true')
    parser.add_argument('--with-containers', action='store_true')
    parser.add_argument('--with-https', action='store_true')
    args = parser.parse_args()
    value = prepare(execute=args.execute, fresh=args.fresh, with_containers=args.with_containers, with_https=args.with_https)
    print(json.dumps(value, ensure_ascii=False))
    return 0 if value['ok'] else 1

if __name__ == '__main__': sys.exit(main())
