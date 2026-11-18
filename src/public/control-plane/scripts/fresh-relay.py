#!/usr/bin/env python3
"""Fresh-only Relay material generation and validation; no network or services."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import ssl


def fail(code): raise ValueError(code)


def generate(directory, host, port, python, pairing):
    directory = Path(directory)
    if directory.exists() or directory.is_symlink(): fail('E_RELAY_EXISTS')
    if not directory.is_absolute() or not directory.parent.is_dir() or directory.parent.is_symlink(): fail('E_RELAY_PATH')
    result = subprocess.run([str(python),str(pairing),'init','--directory',str(directory),'--host',host,'--port',str(port)],
        stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=120,
        env={'PATH':'/usr/bin:/bin','HOME':'/nonexistent','LANG':'C.UTF-8','PYTHONNOUSERSITE':'1'})
    if result.returncode: fail('E_RELAY_GENERATE')
    return validate(directory,host,port)


def validate(directory, host, port):
    directory = Path(directory)
    names = ('relay-state.json','foreman-pairing.json','trust.json','server-cert.pem','server-key.pem','ca.pem','ca-key.pem','pairing-code.txt')
    if directory.is_symlink() or not directory.is_dir(): fail('E_RELAY_PATH')
    for name in names:
        p=directory/name
        if p.is_symlink() or not p.is_file() or p.stat().st_nlink != 1 or p.stat().st_size > 100000: fail('E_RELAY_MATERIAL')
    state=json.loads((directory/'relay-state.json').read_text()); profile=json.loads((directory/'foreman-pairing.json').read_text())
    trust=json.loads((directory/'trust.json').read_text()); ca=(directory/'ca.pem').read_text()
    der=ssl.PEM_cert_to_DER_cert((directory/'server-cert.pem').read_text())
    pin=hashlib.sha256(der).hexdigest()
    if (state.get('version') != 2 or profile.get('version') != 2 or trust.get('version') != 2 or
        trust.get('host') != host or trust.get('port') != port or trust.get('serverName') != 'harmony-factory.local' or
        trust.get('ca') != ca or trust.get('serverCertSha256') != pin or
        any(profile.get(k) != trust.get(k) for k in ('host','port','serverName','ca','serverCertSha256'))): fail('E_RELAY_MATERIAL')
    proxy=state.get('proxy')
    if not isinstance(proxy,dict) or set(proxy) != {'ownerId','deviceId'} or any(not re.fullmatch(r'[a-f0-9]{32}',str(proxy[k])) for k in proxy): fail('E_RELAY_MATERIAL')
    credentials=state.get('credentials')
    if not isinstance(credentials,list): fail('E_RELAY_MATERIAL')
    matches=[item for item in credentials if isinstance(item,dict) and item.get('credentialId')==profile.get('credentialId')]
    if len(matches)!=1: fail('E_RELAY_MATERIAL')
    item=matches[0]
    if (item.get('role')!='foreman' or item.get('revoked') is not False or
        item.get('ownerId')!=proxy['ownerId'] or item.get('deviceId')!=proxy['deviceId'] or
        profile.get('ownerId')!=proxy['ownerId'] or profile.get('deviceId')!=proxy['deviceId'] or
        profile.get('role')!='foreman' or profile.get('credentialId')!=item.get('credentialId') or
        not isinstance(profile.get('token'),str) or hashlib.sha256(profile['token'].encode()).hexdigest()!=item.get('tokenHash')): fail('E_RELAY_MATERIAL')
    return trust, proxy, profile
