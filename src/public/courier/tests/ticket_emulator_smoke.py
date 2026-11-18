"""Emulator-only HDC ticket enrollment through pinned TLS and PAIR/AUTH."""

import argparse
import base64
import json
import os
from pathlib import Path
import socket
import time

from native_bootstrap_emulator import BUNDLE, FILES_RELATIVE, build_signed, signed_project
from tls_emulator_smoke import (DEVECO, RelayFixture, certificate_files,
                                temporary_fixture)
from ui_driver import Emulator


class TicketRelay(RelayFixture):
    def __init__(self, certfile, keyfile, credential, code, wrong_scope):
        super().__init__(certfile, keyfile, credential)
        self.code = code
        self.wrong_scope = wrong_scope

    def serve(self):
        try:
            raw, _ = self.listener.accept()
            self.accepted = True
            with raw, self.context.wrap_socket(raw, server_side=True) as secure:
                self.handshake = True
                secure.settimeout(20)
                file = secure.makefile('rwb')
                paired = False
                authenticated = False
                while True:
                    try: line = file.readline(24577)
                    except socket.timeout: break
                    if not line: break
                    command, _, payload = line.decode().strip().partition(' ')
                    self.events.append(command)
                    if command == 'PAIR':
                        if paired or json.loads(payload) != {'version': 2, 'code': self.code}:
                            raise AssertionError('wrong pair request')
                        paired = True
                        result = dict(self.credential)
                        if self.wrong_scope: result['ownerId'] = 'different-owner'
                        self.send(file, 'PAIRED', result)
                    elif command == 'AUTH':
                        if not paired or json.loads(payload) != {
                                'version': 2, 'credentialId': self.credential['credentialId'],
                                'token': self.credential['token']}:
                            raise AssertionError('wrong auth request')
                        authenticated = True
                        self.send(file, 'AUTH_OK', {'version': 2, 'ownerId': self.credential['ownerId'],
                            'deviceId': self.credential['deviceId'], 'role': 'courier', 'foremanReady': True})
                    elif command == 'SYNC':
                        if not authenticated: raise AssertionError('sync before auth')
                        self.send(file, 'SYNC_DONE', {'cursor': 0, 'ownerId': self.credential['ownerId'],
                            'deviceId': self.credential['deviceId']})
                    elif command == 'PING':
                        file.write(b'PONG\n'); file.flush()
                    elif command in ('ACK', 'PONG'):
                        pass
                    else:
                        raise AssertionError('unexpected command')
        except Exception as error:
            self.errors.append(type(error).__name__)


def absent_in_app(device, name):
    listing = device.run('shell', '-b', BUNDLE, 'ls', FILES_RELATIVE + name)
    return 'No such file or directory' in listing


def main(args):
    device = Emulator(args.hdc, args.target_index)
    with temporary_fixture() as directory:
        ca, pin, certfile, keyfile = certificate_files(directory)
        code = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
        if len(code) != 43: raise RuntimeError('E_FIXTURE_TICKET_CODE')
        credential = {'version': 2, 'credentialId': 'ticket-fixture-courier',
                      'token': os.urandom(24).hex(), 'ownerId': 'fixture-owner',
                      'deviceId': 'fixture-phone', 'role': 'courier'}
        ticket = {'version': 1, 'code': code, 'ownerId': credential['ownerId'],
                  'deviceId': credential['deviceId']}
        server = TicketRelay(certfile, keyfile, credential, code, args.wrong_scope)
        delayed_port = server.port if args.delayed_listener else None
        if args.delayed_listener: server.listener.close()
        trust_ca = ca
        if args.bad_ca:
            alternate = directory / 'untrusted-ca'
            alternate.mkdir()
            trust_ca, _, _, _ = certificate_files(alternate)
        trust = {'version': 2, 'host': '127.0.0.1', 'port': 19138,
                 'serverName': 'localhost', 'ca': trust_ca,
                 'serverCertSha256': '0' * 64 if args.bad_pin else pin}
        hap = build_signed(signed_project(directory, trust))
        installed = False
        mapping = None
        try:
            if 'success' not in device.run('install', '-r', str(hap)).lower():
                raise RuntimeError('E_FIXTURE_INSTALL')
            installed = True
            if not args.delayed_listener: server.start()
            if 'tcp:19138 ' in device.run('fport', 'ls'):
                raise RuntimeError('E_FIXTURE_PORT_BUSY')
            device.run('rport', 'tcp:19138', f'tcp:{server.port}')
            mapping = f'tcp:19138 tcp:{server.port}'
            device.shell(f'aa start -b {BUNDLE} -a EntryAbility')
            device.wait(lambda rows: any(row.get('id') == 'nav-connection' for row in rows), timeout=20)
            for attempt in range(20):
                try:
                    device.run('shell', '-b', BUNDLE, 'pwd')
                    break
                except RuntimeError:
                    if attempt == 19: raise RuntimeError('E_FIXTURE_APP_MOUNT')
                    time.sleep(.5)
            if server.events: raise RuntimeError('E_FIXTURE_PREMATURE_SECRET')
            ticket_file = directory / 'factory-bootstrap-ticket.json'
            ticket_file.write_text(json.dumps(ticket), encoding='utf-8')
            device.run('file', 'send', '-b', BUNDLE, str(ticket_file),
                       FILES_RELATIVE + 'factory-bootstrap-ticket.json')
            device.click('nav-connection')
            if args.delayed_listener:
                device.wait(device.contains('E_TLS_CONNECT'), timeout=20)
                if server.events: raise RuntimeError('E_FIXTURE_PREMATURE_SECRET')
                server.listener = socket.socket()
                server.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                server.listener.bind(('127.0.0.1', delayed_port))
                server.listener.listen(1)
                server.start()
            if args.bad_pin:
                device.wait(device.contains('E_TLS_PIN'), timeout=20)
                if server.events: raise RuntimeError('E_FIXTURE_PIN_LEAK')
                if absent_in_app(device, 'factory-bootstrap-ticket.json'):
                    raise RuntimeError('E_FIXTURE_TICKET_LOST')
                print('PASS: wrong TLS pin blocks PAIR and preserves ticket', flush=True)
                return
            if args.bad_ca:
                rows = device.wait(lambda rows: any('E_TLS_CA' in row.get('text', '') or
                    'E_TLS_CONNECT' in row.get('text', '') for row in rows), timeout=20)
                if server.events: raise RuntimeError('E_FIXTURE_CA_LEAK')
                if absent_in_app(device, 'factory-bootstrap-ticket.json'):
                    raise RuntimeError('E_FIXTURE_TICKET_LOST')
                category = 'E_TLS_CA' if any('E_TLS_CA' in row.get('text', '') for row in rows) else 'E_TLS_CONNECT'
                print('PASS: wrong TLS CA blocks PAIR and preserves ticket; class=' + category, flush=True)
                return
            if args.wrong_scope:
                device.wait(device.contains('E_PAIR_FORMAT'), timeout=20)
                device.wait(device.contains('E_TICKET_ATTEMPTED'), timeout=10)
                if server.events != ['PAIR']: raise RuntimeError('E_FIXTURE_SCOPE_LEAK')
                if absent_in_app(device, 'factory-bootstrap-ticket.json'):
                    raise RuntimeError('E_FIXTURE_TICKET_LOST')
                print('PASS: mismatched PAIRED scope rejected before AUTH; ticket preserved without retry', flush=True)
                return
            device.wait(device.contains('设备通道已连接'), timeout=20)
            if server.events[:3] != ['PAIR', 'AUTH', 'SYNC'] or server.errors:
                raise RuntimeError('E_FIXTURE_AUTH_ORDER')
            if not absent_in_app(device, 'factory-bootstrap-ticket.json'):
                raise RuntimeError('E_FIXTURE_TICKET_CLEANUP')
            print('PASS: HDC ticket auto PAIR, scoped PAIRED, persisted credential, AUTH/SYNC, ticket deleted',
                  flush=True)
        finally:
            if mapping:
                try: device.run('fport', 'rm', *mapping.split())
                except Exception: pass
            if installed:
                device.run('uninstall', BUNDLE)
            server.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hdc', default=str(DEVECO / 'sdk/default/openharmony/toolchains/hdc.exe'))
    parser.add_argument('--target-index', type=int, default=0)
    parser.add_argument('--bad-pin', action='store_true')
    parser.add_argument('--bad-ca', action='store_true')
    parser.add_argument('--wrong-scope', action='store_true')
    parser.add_argument('--delayed-listener', action='store_true')
    main(parser.parse_args())
