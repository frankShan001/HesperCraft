"""UI controls for an explicitly selected HarmonyOS emulator.

Importing this module has no device or filesystem side effects. The device is
queried only when Emulator is instantiated, and physical devices are refused.
"""

import json
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import time


def flatten(node):
    yield node.get('attributes', {})
    for child in node.get('children', []):
        yield from flatten(child)


class Emulator:
    def __init__(self, executable, index=0, target=None):
        self.hdc = executable
        result = subprocess.check_output([executable, 'list', 'targets'], text=True)
        targets = sorted(line.strip() for line in result.splitlines() if re.fullmatch(r'[\w.:-]+', line.strip()))
        if target is not None:
            if target not in targets:
                raise RuntimeError('Requested emulator target is unavailable')
            self.target = target
        else:
            if index < 0 or index >= len(targets):
                raise RuntimeError('Requested emulator index is unavailable')
            self.target = targets[index]
        if self.shell('param get const.product.model').strip() != 'emulator':
            raise RuntimeError('Refusing to operate a physical device; select an emulator')
        self.rows = []

    def run(self, *args):
        result = subprocess.run([self.hdc, '-t', self.target, *args], capture_output=True, text=True,
                                encoding='utf-8', errors='replace', timeout=30)
        if result.returncode or '[Fail]' in result.stdout:
            raise RuntimeError('Emulator command failed (device identifiers omitted)')
        return result.stdout

    def shell(self, command):
        return self.run('shell', command)

    def layout(self):
        remote = '/data/local/tmp/courier-smoke-layout.json'
        self.shell(f'uitest dumpLayout -p {remote}')
        with tempfile.TemporaryDirectory() as directory:
            local = Path(directory) / 'layout.json'
            self.run('file', 'recv', remote, str(local))
            raw = json.loads(local.read_text(encoding='utf-8'))
        self.rows = list(flatten(raw))
        return self.rows

    def wait(self, predicate, timeout=12):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            rows = self.layout()
            if predicate(rows):
                return rows
            time.sleep(.25)
        raise AssertionError('Expected native Courier state was not reached')

    def node(self, identifier=None, text=None):
        self.layout()
        for row in self.rows:
            if (identifier is not None and row.get('id') == identifier) or (text is not None and row.get('text') == text):
                return row
        raise AssertionError(f'Expected Courier control unavailable: {identifier or text}')

    def click(self, identifier=None, text=None):
        row = self.node(identifier, text)
        left, top, right, bottom = map(int, re.findall(r'\d+', row['bounds']))
        self.shell(f'uitest uiInput click {(left + right) // 2} {(top + bottom) // 2}')

    def fill(self, identifier, value, keyboard=False):
        self.click(identifier)
        self.shell('uitest uiInput keyEvent 2072 2017')
        self.shell('uitest uiInput keyEvent 2055')
        self.shell('uitest uiInput text ' + shlex.quote(value))
        if not keyboard:
            self.shell('uitest uiInput keyEvent Back')

    def contains(self, text):
        return lambda rows: any(text in row.get('text', '') for row in rows)
