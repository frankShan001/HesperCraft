"""Upload one selected application and invoke the existing cloud build chain."""
import os
from pathlib import Path, PurePosixPath
import shlex
import tempfile
import time

from . import ssh
from .config import load_config
from .project import generated_path, iter_project_files


def mkdirs(sftp, directory):
    current = ''
    for part in directory.strip('/').split('/'):
        current += '/' + part
        try:
            sftp.stat(current)
        except IOError:
            sftp.mkdir(current)


def build_project(project, remote_root):
    project = Path(project).resolve()
    files = list(iter_project_files(project))
    remote = PurePosixPath(remote_root)
    if not remote.is_absolute() or '..' in remote.parts or str(remote) == '/':
        raise ValueError('E_REMOTE_PATH: 请指定绝对的远程应用目录，且不能为根目录或包含 ..')
    remote_root = str(remote)
    signing_dir = Path(load_config().get('SIGNING_DIR') or Path.home() / '.ohos/config')
    client = ssh.connect()
    try:
        sftp = client.open_sftp()
        for source, relative in files:
            destination = remote_root + '/' + relative
            mkdirs(sftp, os.path.dirname(destination))
            if source.name == 'build-profile.json5':
                text = source.read_text(encoding='utf-8')
                for prefix in (signing_dir, project):
                    text = text.replace(str(prefix).replace('\\', '\\\\') + '\\\\', '')
                    text = text.replace(prefix.as_posix() + '/', '')
                with tempfile.NamedTemporaryFile('w', suffix='.json5', delete=False, encoding='utf-8') as file:
                    file.write(text)
                    temporary = Path(file.name)
                try:
                    sftp.put(str(temporary), destination)
                finally:
                    temporary.unlink()
            else:
                sftp.put(str(source), destination)
        if signing_dir.is_dir():
            for source in signing_dir.iterdir():
                if source.is_file() and source.suffix.lower() in {'.cer', '.p12', '.p7b'}:
                    sftp.put(str(source), remote_root + '/' + source.name)
            material = signing_dir / 'material'
            for directory, _, names in os.walk(material):
                relative = Path(directory).relative_to(material).as_posix()
                destination = remote_root + '/material' + ('' if relative == '.' else '/' + relative)
                mkdirs(sftp, destination)
                for name in names:
                    sftp.put(str(Path(directory) / name), destination + '/' + name)
        script = (
            '#!/bin/bash\n'
            f'cd {shlex.quote(remote_root)} || exit 1\n'
            'export PATH=/opt/command-line-tools/bin:/opt/command-line-tools/tool/node/bin:$PATH\n'
            'export DEVECO_SDK_HOME=/opt/command-line-tools/sdk\n'
            'hvigorw assembleHap --mode module -p product=default --no-daemon > /tmp/build-app.log 2>&1\n'
            'echo BUILD_EXIT=$? >> /tmp/build-app.log\n'
        )
        script_path = generated_path('build-app.sh')
        script_path.write_text(script, encoding='utf-8', newline='\n')
        sftp.put(str(script_path), '/tmp/build-app.sh')
        ssh.run(client, 'nohup bash /tmp/build-app.sh > /dev/null 2>&1 < /dev/null & disown', timeout=30)
        print('工程已上传，等待云端构建结果')
        for attempt in range(60):
            time.sleep(10)
            out, _ = ssh.run(client, 'grep -c BUILD_EXIT /tmp/build-app.log 2>/dev/null; tail -3 /tmp/build-app.log 2>/dev/null')
            lines = out.strip().splitlines()
            if lines and lines[0] == '1':
                print('\n'.join(lines[1:]))
                if 'BUILD_EXIT=0' not in out:
                    raise RuntimeError('E_BUILD_FAILED: 构建失败，请检查远端 /tmp/build-app.log 后重试')
                return
            print(f'构建中，已等待 {(attempt + 1) * 10} 秒')
        raise TimeoutError('E_BUILD_TIMEOUT: 请先检查远端 /tmp/build-app.log 的最终结果，再决定是否重试')
    finally:
        client.close()
