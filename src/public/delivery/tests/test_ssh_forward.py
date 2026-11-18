import contextlib
import socket
import threading
import unittest
from unittest.mock import patch

from harmony_delivery.ssh_forward import ForwardError, ForwardServer, LOOPBACK, main


class FakeTransport:
    def __init__(self):
        self.calls = []
        self.remote = None
        self.keepalive = None
        self.opened = threading.Event()
        self.reject = False
    def is_active(self): return True
    def set_keepalive(self, value): self.keepalive = value
    def open_channel(self, kind, destination, origin, timeout=None):
        self.calls.append((kind, destination, origin))
        if self.reject: raise RuntimeError('private remote output')
        channel, self.remote = socket.socketpair()
        self.remote.settimeout(3)
        self.opened.set()
        return channel


class FakeClient:
    def __init__(self): self.transport = FakeTransport(); self.closed = False
    def get_transport(self): return self.transport
    def close(self): self.closed = True


@contextlib.contextmanager
def listener(client, reports):
    server = ForwardServer(client, local_port=0, remote_port=7101, report=reports.append)
    thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval':.02})
    thread.start()
    try: yield server
    finally:
        server.shutdown(); server.server_close(); thread.join(timeout=3)
        if client.transport.remote: client.transport.remote.close()
        if thread.is_alive(): raise AssertionError('listener did not stop')


class ForwardTests(unittest.TestCase):
    def test_loopback_bidirectional_bytes_and_cleanup(self):
        client = FakeClient(); reports = []
        with listener(client, reports) as server:
            address, port = server.server_address
            self.assertEqual(address, LOOPBACK)
            self.assertEqual(client.transport.keepalive, 30)
            with socket.create_connection((LOOPBACK,port), timeout=3) as local:
                local.settimeout(3)
                self.assertTrue(client.transport.opened.wait(3))
                self.assertEqual(client.transport.calls[0][0:2], ('direct-tcpip',(LOOPBACK,7101)))
                payload = b'\x00\xffHDC\n' * 5000
                local.sendall(payload)
                received = b''
                while len(received) < len(payload): received += client.transport.remote.recv(65536)
                self.assertEqual(received,payload)
                response = b'\xfe\x00reply\n' * 1000
                client.transport.remote.sendall(response)
                received = b''
                while len(received) < len(response): received += local.recv(65536)
                self.assertEqual(received,response)
        with self.assertRaises(OSError): socket.create_connection((LOOPBACK,port),timeout=.2)
        self.assertEqual(reports,[])

    def test_open_channel_error_is_sanitized_and_listener_survives(self):
        client = FakeClient(); client.transport.reject = True; reports = []
        with listener(client, reports) as server:
            for _ in range(2):
                with socket.create_connection(server.server_address, timeout=3) as local:
                    local.settimeout(3); self.assertEqual(local.recv(1),b'')
        self.assertEqual(reports,['E_FORWARD_CHANNEL','E_FORWARD_CHANNEL'])
        self.assertNotIn('private',str(reports))

    def test_closed_server_closes_live_channel(self):
        client = FakeClient(); reports = []
        with listener(client, reports) as server:
            local = socket.create_connection(server.server_address, timeout=3)
            local.settimeout(3); self.assertTrue(client.transport.opened.wait(3))
        try: self.assertEqual(local.recv(1),b'')
        finally: local.close()

    def test_rejects_invalid_ports_and_main_hides_connection_errors(self):
        client = FakeClient()
        with self.assertRaises(ForwardError): ForwardServer(client, remote_port=0)
        with patch('harmony_delivery.ssh_forward.ssh.connect', side_effect=RuntimeError('private credential')):
            with patch('sys.stderr') as stderr:
                self.assertEqual(main([]),1)
                self.assertNotIn('private', ''.join(str(x) for x in stderr.write.call_args_list))


if __name__ == '__main__': unittest.main()

