"""Explicit loopback-only SSH forwarding for the local HDC target."""
import argparse
import select
import socket
import socketserver
import sys
import threading

from . import ssh

LOOPBACK = '127.0.0.1'


class ForwardError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def _port(value):
    try:
        number = int(value)
    except (ValueError, TypeError):
        raise argparse.ArgumentTypeError('端口必须是 1–65535 的整数') from None
    if number < 1 or number > 65535:
        raise argparse.ArgumentTypeError('端口必须是 1–65535 的整数')
    return number


class _Handler(socketserver.BaseRequestHandler):
    def handle(self):
        channel = None
        try:
            channel = self.server.transport.open_channel(
                'direct-tcpip', (LOOPBACK, self.server.remote_port), self.client_address, timeout=10)
            if channel is None:
                raise ForwardError('E_FORWARD_CHANNEL')
            if not self.server.register(self.request, channel):
                return
            while not self.server.closing.is_set():
                readable, _, exceptional = select.select([self.request, channel], [], [self.request, channel], 1)
                if exceptional:
                    break
                for source in readable:
                    data = source.recv(32768)
                    if not data:
                        return
                    (channel if source is self.request else self.request).sendall(data)
        except Exception:
            if not self.server.closing.is_set():
                self.server.report('E_FORWARD_CHANNEL')
        finally:
            self.server.unregister(self.request, channel)
            if channel is not None:
                try: channel.close()
                except Exception: pass


class ForwardServer(socketserver.ThreadingTCPServer):
    """One SSH transport and a strictly loopback TCP listener."""
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, client, local_port=27101, remote_port=7101, report=None):
        if not isinstance(local_port, int) or not 0 <= local_port <= 65535:
            raise ForwardError('E_FORWARD_CONFIG')
        if not isinstance(remote_port, int) or not 1 <= remote_port <= 65535:
            raise ForwardError('E_FORWARD_CONFIG')
        self.client = client
        self.remote_port = remote_port
        self.report = report or (lambda code: print(code, file=sys.stderr))
        self.closing = threading.Event()
        self._channels = set()
        self._channels_lock = threading.Lock()
        try:
            self.transport = client.get_transport()
            if self.transport is None or not self.transport.is_active():
                raise ForwardError('E_FORWARD_SSH')
            self.transport.set_keepalive(30)
            super().__init__((LOOPBACK, local_port), _Handler)
        except ForwardError:
            raise
        except Exception:
            raise ForwardError('E_FORWARD_LISTEN') from None

    def register(self, local, channel):
        with self._channels_lock:
            if self.closing.is_set(): return False
            self._channels.add((local, channel)); return True

    def unregister(self, local, channel):
        with self._channels_lock:
            self._channels.discard((local, channel))

    def server_close(self):
        self.closing.set()
        with self._channels_lock:
            channels = tuple(self._channels)
        for pair in channels:
            for stream in pair:
                try: stream.close()
                except Exception: pass
        super().server_close()


def main(argv=None):
    parser = argparse.ArgumentParser(description='为本机 HDC 创建 SSH 回环转发，按 Ctrl+C 停止。')
    parser.add_argument('--local-port', type=_port, default=27101)
    parser.add_argument('--remote-port', type=_port, default=7101)
    args = parser.parse_args(argv)
    try:
        client = ssh.connect()
    except Exception:
        print('E_FORWARD_SSH: 无法连接 SSH 工作室，请检查私有配置与工作室状态。', file=sys.stderr)
        return 1
    try:
        with ForwardServer(client, args.local_port, args.remote_port) as server:
            print(f'FORWARD_READY: 127.0.0.1:{args.local_port} -> 远端回环:{args.remote_port}', flush=True)
            try: server.serve_forever(poll_interval=.25)
            except KeyboardInterrupt: pass
        return 0
    except ForwardError as error:
        print(f'{error.code}: 无法启动本机转发，请检查 SSH 和本机端口。', file=sys.stderr)
        return 1
    finally:
        client.close()


if __name__ == '__main__':
    raise SystemExit(main())

