"""Explicit inference-only adapter to the node's existing authenticated CodeBuddy.

No source upload or deployment. Used by the local discovery live check; stdout
contains only the real model's final reply. SSH credentials remain in Delivery.
"""
import argparse
import json
from pathlib import Path
import re
import shlex
import sys

ROOT = Path(__file__).resolve().parents[4]
REMOTE = r'''
import json,pathlib,re,subprocess,sys
try:
 c=json.loads(pathlib.Path('/etc/harmony-node/executor.json').read_text())
 p=json.loads(pathlib.Path(c['activeProfileFile']).read_text())
 if p.get('toolId')!='codebuddy':raise ValueError('E_CODEBUDDY_NOT_ACTIVE')
 payload=sys.stdin.buffer.read(128*1024+1)
 if not payload or len(payload)>128*1024:raise ValueError('E_AI_INPUT')
 command=['/usr/sbin/runuser','-u','harmony-foreman','--',
  '/opt/harmony-node/runtime/node-v24.22.2-linux-x64/bin/node',
  '/opt/harmony-factory/node/src/public/control-plane/scripts/ai-cloud-client.cjs']
 result=subprocess.run(command,input=payload,capture_output=True,timeout=245)
 if result.returncode:
  code=result.stderr.decode('utf8',errors='replace').strip()
  raise ValueError(code if re.fullmatch(r'E_[A-Z0-9_]{1,60}',code) else 'E_AI_EXEC')
 if not result.stdout or len(result.stdout)>128*1024:raise ValueError('E_AI_OUTPUT_LIMIT')
 sys.stdout.buffer.write(result.stdout)
except Exception as e:
 code=str(e)
 sys.stderr.write(code if re.fullmatch(r'E_[A-Z0-9_]{1,60}',code) else 'E_CODEBUDDY_BRIDGE')
 sys.exit(1)
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true', required=True)
    parser.add_argument('stdin_marker', nargs='?', choices=['-'])
    parser.parse_args()
    payload = sys.stdin.buffer.read(128 * 1024 + 1)
    if not payload or len(payload) > 128 * 1024:
        raise ValueError('E_AI_INPUT')
    sys.path.insert(0, str(ROOT / 'src/public/delivery'))
    from harmony_delivery import ssh
    client = ssh.connect()
    try:
        stdin, stdout, stderr = client.exec_command('python3 -c ' + shlex.quote(REMOTE), timeout=260)
        stdin.write(payload)
        stdin.channel.shutdown_write()
        output = stdout.read(128 * 1024 + 1)
        error = stderr.read(4096).decode('utf8', errors='replace').strip()
        if stdout.channel.recv_exit_status() != 0:
            raise ValueError(error if re.fullmatch(r'E_[A-Z0-9_]{1,60}', error) else 'E_AI_EXEC')
        if not output or len(output) > 128 * 1024:
            raise ValueError('E_AI_OUTPUT_LIMIT')
        sys.stdout.buffer.write(output)
    finally:
        client.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        code = str(error)
        sys.stderr.write(code if re.fullmatch(r'E_[A-Z0-9_]{1,60}', code) else 'E_CODEBUDDY_BRIDGE')
        sys.exit(1)
