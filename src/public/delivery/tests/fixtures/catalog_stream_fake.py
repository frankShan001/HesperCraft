"""Test-only SSH channel backed by a real Node subprocess, no network."""
import os
from pathlib import Path
import subprocess
import sys
from harmony_delivery import catalog_sandbox

class Channel:
    def __init__(self, process):
        self.process = process
        self.eof = False
    def shutdown_write(self):
        self.process.stdin.close()
    def recv_ready(self):
        return not self.eof
    def recv(self, size):
        data = self.process.stdout.read1(size)
        if not data:
            self.eof = True
        return data
    def recv_stderr_ready(self):
        return False
    def exit_status_ready(self):
        return self.eof
    def recv_exit_status(self):
        return self.process.wait()

class Input:
    def __init__(self, channel):
        self.channel = channel
    def write(self, data):
        self.channel.process.stdin.write(data.encode())
        self.channel.process.stdin.flush()

class Client:
    def exec_command(self, command, timeout):
        script = Path(__file__).resolve().parents[3] / 'catalog/tests/fixtures/stream-worker.cjs'
        self.process = subprocess.Popen([os.environ['TEST_NODE'], str(script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        channel = Channel(self.process)
        return Input(channel), type('Out', (), {'channel': channel})(), None
    def close(self):
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait()

catalog_sandbox.connect = Client
try:
    catalog_sandbox.main()
except Exception:
    sys.exit(1)
