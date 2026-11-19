#!/usr/bin/env python3
"""Read-only inventory for planning a personal workshop installation."""
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess


def listens(proc=Path('/proc/net'), ports_of_interest=(80, 443, 9443, 8765, 8766, 7101, 9100)):
    ports = set()
    readable = False
    for name in ('tcp', 'tcp6'):
        try:
            rows = (proc / name).read_text().splitlines()
        except OSError:
            continue
        if not rows or 'local_address' not in rows[0]: continue
        readable = True
        for row in rows[1:]:
            fields = row.split()
            if len(fields) > 3 and fields[3] == '0A':
                ports.add(int(fields[1].rsplit(':', 1)[1], 16))
    if not readable:
        try:
            result = subprocess.run(['ss', '-H', '-ltn'], capture_output=True, text=True, timeout=3)
            if result.returncode or result.stderr.strip(): return None
            for row in result.stdout.splitlines():
                ports.add(int(row.split()[3].rsplit(':', 1)[1]))
        except (OSError, subprocess.SubprocessError, IndexError, ValueError):
            return None
    return sorted(ports.intersection(ports_of_interest))


def version(argv):
    try:
        result = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                universal_newlines=True, timeout=3)
        lines = result.stdout.splitlines()
        return lines[0][:160] if result.returncode == 0 and lines else None
    except (OSError, subprocess.SubprocessError):
        return None


def inspect():
    release = {}
    path = Path('/etc/os-release')
    if path.is_file():
        for line in path.read_text().splitlines():
            key, _, value = line.partition('=')
            if key in ('ID', 'VERSION_ID'):
                release[key] = value.strip('"')
    occupied = listens()
    markers = ('/opt/harmony-factory/node', '/opt/harmony-factory/relay', '/etc/harmony-node/executor.json',
               '/var/lib/harmony-node/control', '/etc/systemd/system/harmony-control.service',
               '/etc/systemd/system/harmony-foreman.service', '/etc/systemd/system/hm-tunnel.service',
               '/usr/lib/systemd/system/hm-tunnel.service', '/lib/systemd/system/hm-tunnel.service')
    existing = [p for p in markers if os.path.lexists(p)]
    root = hasattr(os, 'geteuid') and os.geteuid() == 0
    manifest = root and Path('/root/harmony-install/output/setup-manifest.json').is_file()
    intent = os.path.lexists('/var/lib/harmony-node/setup-intent.json')
    proxy = 'verify-on-host' if occupied is None else 'choose-ingress'
    if set(occupied or ()).intersection((80, 443, 9443)):
        proxy = 'existing-proxy'
    native = platform.machine()
    issues = []
    systemd = version(['systemctl', 'show', '--property=Version', '--value'])
    if not systemd:
        issues.append('请在实际服务宿主机确认 systemd 与 D-Bus；沙箱中的结果只代表沙箱。')
    system_python = version(['/usr/bin/python3', '--version'])
    system_python_ready = bool(system_python and tuple(map(int, system_python.split()[1].split('.')[:2])) >= (3, 10))
    route = 'plan-install' if system_python_ready and systemd else 'check-host'
    if existing or intent:
        route = 'review-existing'
    memory = None
    try:
        for row in Path('/proc/meminfo').read_text().splitlines():
            if row.startswith('MemTotal:'):
                memory = int(row.split()[1]) // 1024
                break
    except OSError:
        pass
    if not system_python_ready:
        issues.append('正式安装及服务需要系统 Python 3.10+；请先核对 /usr/bin/python3。')
    if native in ('aarch64', 'arm64'):
        issues.append('需验证华为 CLT 的原生工具能在 ARM64 宿主运行；默认不登记 x64 码道 CLI。')
    elif native not in ('x86_64', 'amd64'):
        issues.append('当前源码安装器没有该架构的固定运行材料。')
    if occupied is None:
        issues.append('当前环境看不到 TCP 监听表，请在实际宿主机检查端口归属。')
        if route == 'plan-install': route = 'check-host'
    if route == 'plan-install' and set(occupied or ()).intersection((8765, 8766, 7101, 9100)):
        issues.append('内部服务或 Relay 端口被占用，先识别现有服务。')
    if proxy == 'existing-proxy':
        issues.append('查明公网端口占用者及证书归属；可选择复用已有反向代理。')
    # The caller's PATH can contain user-managed executables. Discovery must not run them.
    commands = ('codearts','codebuddy','qwen','gemini','codex','claude','dsh','opencode','kimi',
                'copilot','cline','crush','iflow','qoder','kiro-cli','goose','aider','vibe','openhands')
    cli_paths = {cmd: shutil.which(cmd) for cmd in commands}
    return {'os': release, 'architecture': native, 'root': root, 'systemd': systemd,
            'cpu': os.cpu_count(), 'memoryMiB': memory, 'diskFreeGiB': shutil.disk_usage('/').free // 2**30,
            'systemPython': system_python, 'systemPythonReady': system_python_ready,
            'externalReachability': 'verify-from-phone-and-admin-network',
            'aiCliOnPath': {cmd: path for cmd, path in cli_paths.items() if path},
            'python': platform.python_version(), 'node': version(['node', '--version']),
            'java': version(['java', '-version']), 'listeningPorts': occupied,
            'availableTools': [c for c in ('apt-get','dnf','yum','git','skopeo','podman','nginx','caddy')
                               if shutil.which(c)],
            'missingCommands': [c for c in ('git','skopeo','sudo','useradd','runuser','visudo','setfacl',
                                            'getfacl','podman','crun','newuidmap','newgidmap','slirp4netns')
                                if not shutil.which(c, path='/usr/sbin:/usr/bin:/sbin:/bin')],
            'existingWorkshop': existing, 'hasInstallIntent': intent,
            'hasSavedManifest': manifest if root else None, 'route': route, 'ingress': proxy, 'notes': issues}


if __name__ == '__main__':
    print(json.dumps(inspect(), ensure_ascii=False, indent=2))
