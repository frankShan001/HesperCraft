"""Fake SSH channel that executes the real Relay mutation against a local fixture."""
import importlib.util
from pathlib import Path
import json
from unittest.mock import patch

path = Path(__file__).resolve().parents[2] / 'relay/scripts/registry_mutate.py'
spec = importlib.util.spec_from_file_location('relay_registry_fixture', path)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class Channel:
    def __init__(self, directory, owner):
        self.directory = directory
        self.owner = owner
        self.data = ''
        self.output = b''
        self.error = b''
        self.status = 1

    def shutdown_write(self):
        request = json.loads(self.data)
        self.owner.registry_requests.append(request)
        try:
            if self.owner.before_registry:
                self.owner.before_registry()
            if getattr(self.owner.sftp, 'fail_rename', False):
                with patch.object(helper.os, 'replace', side_effect=OSError('fixture')):
                    helper.mutate(self.directory, request)
            else:
                helper.mutate(self.directory, request)
            if self.owner.after_registry_failure:
                raise OSError('fixture after replace')
            self.output = b'REGISTRY_UPDATED\n'; self.status = 0
        except Exception as error:
            code = str(error)
            self.error = (code if code.startswith('E_REGISTRY_') else 'E_REGISTRY_UPDATE').encode()

    def recv_exit_status(self): return self.status


class Input:
    def __init__(self, channel): self.channel = channel
    def write(self, data): self.channel.data += data
    def flush(self): pass


class Output:
    def __init__(self, channel, error=False): self.channel = channel; self.error = error
    def read(self, size=-1): return self.channel.error if self.error else self.channel.output


def execute(owner, command, directory):
    assert command == '/usr/sbin/runuser -u harmony-relay -- /usr/bin/python3 /opt/harmony-factory/relay/scripts/registry_mutate.py'
    channel = Channel(directory, owner)
    return Input(channel), Output(channel), Output(channel, True)
