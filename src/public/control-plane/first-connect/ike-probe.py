"""Unauthenticated IKE_SA_INIT reachability check for an explicitly named node."""
import argparse
import json
import secrets
import socket
import struct
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


def packet():
    transforms = b''
    for index, (kind, value, attributes) in enumerate(((1, 12, struct.pack('!HH', 0x800e, 256)),
                                                      (2, 5, b''), (3, 12, b''), (4, 31, b''))):
        transforms += struct.pack('!BBHBBH', 0 if index == 3 else 3, 0, 8 + len(attributes), kind, 0, value) + attributes
    proposal = struct.pack('!BBHBBBB', 0, 0, 8 + len(transforms), 1, 1, 0, 4) + transforms
    sa = struct.pack('!BBH', 34, 0, 4 + len(proposal)) + proposal
    public = X25519PrivateKey.generate().public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    ke = struct.pack('!BBHHH', 40, 0, 8 + len(public), 31, 0) + public
    nonce = struct.pack('!BBH', 0, 0, 36) + secrets.token_bytes(32)
    payload = sa + ke + nonce
    spi = secrets.token_bytes(8)
    return spi, spi + b'\0' * 8 + struct.pack('!BBBBII', 33, 0x20, 34, 8, 0, 28 + len(payload)) + payload


def probe(host, port):
    spi, data = packet()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(4)
        sock.sendto((b'\0' * 4 if port == 4500 else b'') + data, (host, port))
        try:
            response, _ = sock.recvfrom(8192)
        except TimeoutError:
            return False
    if port == 4500:
        response = response[4:]
    return len(response) >= 28 and response[:8] == spi and response[18] == 34 and bool(response[19] & 0x20)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('host')
    args = parser.parse_args()
    print(json.dumps({'udp500IkeResponse': probe(args.host, 500), 'udp4500IkeResponse': probe(args.host, 4500)}))
