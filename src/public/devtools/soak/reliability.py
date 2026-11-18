"""Real loopback TLS and durable-task soak; AI/build/device are test fixtures.

Run from src/public/devtools: python -m soak.reliability --seconds 14400 --output ../../local/soak/night
No production credentials, server or phone are accessed.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

from tests.integration.support import ROOT, Relay, Wire, stop_process


def atomic(path, value):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')
    temporary.replace(path)


def source_hash(module):
    digest = hashlib.sha256()
    directory = ROOT / 'src' / module / 'src'
    for file in sorted(directory.rglob('*.js')):
        digest.update(file.relative_to(directory).as_posix().encode()); digest.update(file.read_bytes())
    return digest.hexdigest()


class Exercise:
    def __init__(self, output, seconds, interval):
        self.output = output; self.seconds = seconds; self.interval = interval
        self.started = time.monotonic(); self.foreman = None; self.peer = None
        self.credential = None; self.cursor = 0; self.expected_tasks = 0
        self.log = None; self.segments = []; self.phase = 'startup'
        self.counts = {'cycles': 0, 'completed': 0, 'interrupted': 0, 'duplicateChecks': 0,
                       'courierReconnects': 0, 'foremanRestarts': 0, 'relayRestarts': 0, 'failures': 0}

    def event(self, event, **fields):
        entry = {'elapsedSeconds': round(time.monotonic()-self.started, 3), 'event': event, **fields}
        with (self.output / 'events.jsonl').open('a', encoding='utf-8') as stream:
            stream.write(json.dumps(entry) + '\n')
        self.report('running')

    def report(self, status):
        atomic(self.output / 'status.json', {'version': 1, 'status': status, 'pid': os.getpid(),
            'startedUtc': self.wall_started, 'targetSeconds': self.seconds,
            'elapsedSeconds': round(time.monotonic()-self.started, 3), 'counts': self.counts,
            'processes': {'foreman': self.foreman.pid if self.foreman else None,
                          'relay': self.relay.process.pid if hasattr(self,'relay') else None},
            'coverage': 'real loopback TLS and TaskStore; delayed Echo fixture; no AI/build/device',
            'sourceSegments': self.segments})

    def start_foreman(self):
        env = {**os.environ, 'FACTORY_PAIRING_FILE': str(self.relay.foreman_profile),
               'FACTORY_TASK_DIR': str(self.output / '.private/tasks'), 'PYTHONDONTWRITEBYTECODE': '1'}
        self.foreman = subprocess.Popen(['node', str(ROOT / 'src/public/devtools/soak/foreman-fixture.cjs')],
            cwd=ROOT, env=env, stdout=self.log, stderr=self.log,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        self.segments.append({'component': 'foreman', 'sha256': source_hash('foreman'),
                              'fixtureSha256': hashlib.sha256((ROOT/'src/public/devtools/soak/foreman-fixture.cjs').read_bytes()).hexdigest(),
                              'elapsedSeconds': round(time.monotonic()-self.started, 3)})

    def connect(self):
        self.peer = Wire(self.relay)
        if self.credential is None:
            self.credential = self.peer.pair(self.relay.invite())
        auth = self.peer.auth(self.credential)
        if not auth.get('foremanReady'):
            self.ready()

    def ready(self):
        deadline = time.monotonic() + 20
        original_timeout = self.peer.sock.gettimeout()
        try:
            # A frame already buffered before the worker restart cannot prove
            # that the new executor is ready. All discarded state is durable
            # and is requested again by the caller's subsequent SYNC.
            self.peer.buffer = b''
            self.peer.sock.settimeout(.02)
            while True:
                try:
                    if not self.peer.sock.recv(65536): raise EOFError()
                except TimeoutError: break
            self.peer.sock.settimeout(1)
            while time.monotonic() < deadline:
                self.peer.send_json('SYNC', {'version': 1, 'afterSeq': self.cursor})
                try:
                    value = json.loads(self.peer.line('SYNC_DONE ')[10:])
                except TimeoutError:
                    # The old Relay map entry may briefly consume a request
                    # after its worker died; retry readiness, never the task.
                    continue
                if not value.get('offline'): return
                time.sleep(.1)
        finally:
            self.peer.sock.settimeout(original_timeout)
        raise RuntimeError('E_SOAK_EXECUTOR_READY')

    def terminal(self, task_id=None):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            value = json.loads(self.peer.line('TASK ')[5:])
            if task_id is not None and value.get('taskId') != task_id: continue
            self.cursor = max(self.cursor, value['seq'])
            if value['state'] in ('succeeded', 'interrupted', 'failed'): return value
        raise RuntimeError('E_SOAK_TERMINAL')

    def sync(self):
        self.peer.send_json('SYNC', {'version': 1, 'afterSeq': max(0,self.cursor-1)})

    def restart_relay(self):
        if self.peer: self.peer.sock.close(); self.peer = None
        stop_process(self.relay.process)
        env = {**os.environ, 'REG_HOST': '127.0.0.1', 'REG_PORT': str(self.relay.reg_port),
               'PROXY_PORT': str(self.relay.proxy_port),
               'TLS_CERT_FILE': str(self.relay.directory / 'server-cert.pem'),
               'TLS_KEY_FILE': str(self.relay.directory / 'server-key.pem'),
               'RELAY_STATE_FILE': str(self.relay.directory / 'relay-state.json')}
        self.relay.process = subprocess.Popen(['node', str(ROOT/'src/public/relay/src/server.js')],
            cwd=ROOT, env=env, stdout=self.log, stderr=self.log,
            creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        self.segments.append({'component':'relay','sha256':source_hash('relay'),
                              'elapsedSeconds':round(time.monotonic()-self.started,3)})
        for attempt in range(30):
            try: self.connect(); return
            except Exception:
                if self.peer: self.peer.sock.close(); self.peer = None
                time.sleep(.3)
        raise RuntimeError('E_SOAK_RELAY_RESTART')

    def cycle(self, number):
        self.phase = 'submit'
        request = {'version':2,'requestId':f'soak-{number}','sessionId':'default',
                   'text':'durable soak interruption' if number % 17 == 0 else 'durable soak check','kind':'chat'}
        self.peer.send_json('CHAT', request)
        first = json.loads(self.peer.line('TASK ')[5:])
        self.expected_tasks += 1
        if number % 17 == 0:
            # Receipt of queued is not proof that execution began. Killing in
            # that window correctly lets the next worker execute the queued
            # job; its deliberate 60s fixture delay then looks like a timeout.
            # TASK is emitted after the transition is durable. Observe the
            # protocol rather than repeatedly opening the file while Windows
            # atomically replaces it; the observer must not lock the snapshot.
            self.phase = 'wait_for_durable_running'
            active = first
            while True:
                if active.get('taskId') == first['taskId'] and active['state'] == 'running': break
                if active.get('taskId') == first['taskId'] and active['state'] in ('failed','succeeded','interrupted'):
                    raise RuntimeError('E_SOAK_NOT_RUNNING')
                active = json.loads(self.peer.line('TASK ')[5:])
            self.event('planned_inflight_crash',firstState=first['state'],persistedState=active['state'])
            self.phase = 'restart_inflight'
            self.foreman.kill(); self.foreman.wait(timeout=5)
            self.start_foreman(); self.ready(); self.counts['foremanRestarts'] += 1
            self.phase = 'sync_interrupted'
            self.sync(); result = self.terminal(first['taskId'])
            if result['state'] == 'interrupted': self.counts['interrupted'] += 1
            elif result['state'] == 'succeeded':
                # A completed result that beat the deliberate kill is safe.
                self.counts['completed'] += 1
                self.event('completed_before_planned_kill')
            else: raise RuntimeError('E_SOAK_INTERRUPTED')
        else:
            if number % 4 == 0:
                self.peer.sock.close(); self.peer = None; time.sleep(.5)
                self.connect(); self.sync(); self.counts['courierReconnects'] += 1
            self.phase = 'terminal'
            result = self.terminal(first['taskId'])
            if result['state'] != 'succeeded': raise RuntimeError('E_SOAK_RESULT')
            self.counts['completed'] += 1
        self.phase = 'duplicate'
        self.peer.send_json('CHAT', request)
        duplicate = json.loads(self.peer.line('TASK ')[5:])
        if duplicate['taskId'] != first['taskId'] or duplicate['state'] != result['state']:
            raise RuntimeError('E_SOAK_DUPLICATE')
        self.counts['duplicateChecks'] += 1
        data = json.loads((self.output / '.private/tasks/tasks.json').read_text(encoding='utf-8'))
        if len(data['tasks']) != self.expected_tasks: raise RuntimeError('E_SOAK_TASK_COUNT')
        if number % 5 == 0:
            self.phase = 'restart_foreman'
            stop_process(self.foreman); self.start_foreman(); self.ready()
            self.counts['foremanRestarts'] += 1
        if number % 10 == 0:
            self.phase = 'restart_relay'
            self.restart_relay(); self.counts['relayRestarts'] += 1
        self.counts['cycles'] += 1
        self.phase = 'idle'
        self.event('cycle_passed')

    def recover(self, error):
        self.counts['failures'] += 1
        code = str(error)
        self.event('failure',code=code if re.fullmatch(r'E_SOAK_[A-Z_]+',code) else 'E_SOAK_TRANSPORT',
                   errorType=type(error).__name__,phase=self.phase)
        if self.peer: self.peer.sock.close(); self.peer = None
        if self.foreman: stop_process(self.foreman)
        self.start_foreman(); self.restart_relay()
        data=json.loads((self.output/'.private/tasks/tasks.json').read_text(encoding='utf-8'))
        self.expected_tasks=len(data['tasks'])

    def run(self):
        self.wall_started = time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
        self.output.mkdir(parents=True, exist_ok=False)
        (self.output/'.private').mkdir(mode=0o700)
        self.log = (self.output/'.private/process.log').open('ab',buffering=0)
        try:
            with Relay() as relay:
                self.relay = relay
                self.segments.append({'component':'relay','sha256':source_hash('relay'),'elapsedSeconds':0})
                self.start_foreman(); self.connect(); self.event('started')
                number = 0
                while time.monotonic()-self.started < self.seconds:
                    number += 1; beginning = time.monotonic()
                    try: self.cycle(number)
                    except Exception as error:
                        self.recover(error)
                    until = min(self.started+self.seconds, beginning+self.interval)
                    while time.monotonic() < until:
                        try:
                            self.peer.send('PING'); self.peer.line('PONG')
                            self.event('heartbeat')
                        except Exception as error:
                            self.recover(error)
                        time.sleep(min(5,max(0,until-time.monotonic())))
                if self.seconds >= 17*self.interval and not self.counts['interrupted']:
                    self.counts['failures'] += 1
                    self.event('failure',code='E_SOAK_MISSING_CRASH_COVERAGE')
                self.report('passed' if self.counts['failures']==0 else 'completed_with_failures')
        finally:
            if self.peer: self.peer.sock.close()
            if self.foreman: stop_process(self.foreman)
            if self.log: self.log.close()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds',type=int,default=14400)
    parser.add_argument('--interval',type=float,default=20)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    output=args.output.resolve()
    if not output.is_relative_to((ROOT/'local').resolve()) or args.seconds<1 or args.interval<1:
        raise SystemExit('E_SOAK_CONFIG')
    Exercise(output,args.seconds,args.interval).run()


if __name__=='__main__': main()
