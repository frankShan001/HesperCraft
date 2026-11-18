#!/usr/bin/env python3
"""Offline cold-node input verification and conservative readiness checks."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

KINDS = {'node', 'jdk', 'harmony-clt', 'ai-oci', 'python-wheels', 'npm-cache', 'os-packages'}


def verify(manifest_path):
    # The manifest and hashes must arrive through a separately trusted channel.
    manifest = json.loads(Path(manifest_path).read_text(encoding='utf-8'))
    if not isinstance(manifest, dict) or set(manifest) != {'version', 'artifacts'} or manifest['version'] != 1:
        raise ValueError('E_MANIFEST_SCHEMA')
    items = manifest['artifacts']
    if not isinstance(items, list) or not items:
        raise ValueError('E_MANIFEST_SCHEMA')
    seen = set()
    result = []
    for item in items:
        if not isinstance(item, dict) or set(item) != {'kind', 'path', 'sha256'}:
            raise ValueError('E_MANIFEST_SCHEMA')
        kind, name, expected = item['kind'], item['path'], item['sha256']
        if kind not in KINDS or kind in seen or not isinstance(name, str) or not isinstance(expected, str) or not re.fullmatch(r'[a-f0-9]{64}', expected):
            raise ValueError('E_MANIFEST_SCHEMA')
        seen.add(kind)
        p = Path(name)
        if not p.is_absolute():
            raise ValueError('E_ARTIFACT_PATH')
        # Reject links in every component to avoid checking a different input.
        cur = Path(p.anchor)
        for part in p.parts[1:]:
            cur = cur / part
            if cur.is_symlink():
                raise ValueError('E_ARTIFACT_LINK')
        if not p.is_file():
            raise ValueError('E_ARTIFACT_MISSING')
        digest = hashlib.sha256()
        with p.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        if digest.hexdigest() != expected:
            raise ValueError('E_ARTIFACT_HASH')
        result.append({'kind': kind, 'status': 'hash-matched'})
    return {'version': 1, 'artifacts': result, 'note': 'Hash match does not authenticate the manifest or install the artifact.'}


def command_ok(command):
    try:
        return subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, check=False).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def check(args):
    checks = []
    def add(code, ok, next_step):
        checks.append({'code': code, 'status': 'present' if ok else 'missing', 'next': next_step})
    runtime = Path(args.runtime_bin) if args.runtime_bin else None
    node = next((p for p in (runtime/'node', runtime/'bin/node') if p.is_file()), None) if runtime else None
    add('NODE_RUNTIME', node is not None and command_ok([str(node), '--version']), 'Run bootstrap with a verified complete Node 24 and npm; bootstrap validates its version and ownership.')
    add('JAVA', bool(args.java_home) and command_ok([str(Path(args.java_home) / 'bin/java'), '-version']), 'Prepare a verified JDK 17 and pass its absolute path to bootstrap.')
    sdk = Path(args.sdk_home) if args.sdk_home else None
    add('HARMONY_CLT', bool(sdk) and all((sdk / p).is_file() for p in ('hvigor/bin/hvigorw.js', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar', 'sdk/default/openharmony/toolchains/lib/app_unpacking_tool.jar')), 'Obtain and verify Huawei Command Line Tools and matching SDK; run an independent build and signature check.')
    add('PODMAN', shutil.which('podman') is not None and command_ok(['podman', '--version']), 'Install verified distribution packages and test the offline image and loopback networking.')
    add('SYSTEMD', Path('/run/systemd/system').is_dir() and command_ok(['systemctl', 'is-system-running']), 'Use a supported Linux host with working systemd; degraded state needs inspection.')
    for code, step in [
        ('DEPENDENCIES', 'Install locked Python and npm dependencies offline, then verify them.'),
        ('AI_IMAGE', 'Import a digest-verified image and test it offline under the actual runtime identity.'),
        ('AI_AUTH', 'Choose a supported CLI, complete official authorization and a minimal real call.'),
        ('RELAY_FOREMAN', 'Configure and verify Relay pairing and a single active Foreman.'),
        ('SIGNING', 'Configure AGC Connect API in the private Web console, run a read-only project check, then prepare and verify each new application signing identity.'),
        ('DEVICE', 'Authorize the device and verify actual installation and installed package version.')]:
        checks.append({'code': code, 'status': 'unverified', 'next': step})
    return {'version': 1, 'ready': False, 'checks': checks, 'note': 'Presence is not functional validation; this command never enables services or contacts external endpoints.'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='operation', required=True)
    verify_parser = sub.add_parser('verify-artifacts')
    verify_parser.add_argument('--manifest', required=True)
    check_parser = sub.add_parser('check')
    check_parser.add_argument('--runtime-bin')
    check_parser.add_argument('--java-home')
    check_parser.add_argument('--sdk-home')
    args = parser.parse_args()
    try:
        output = verify(args.manifest) if args.operation == 'verify-artifacts' else check(args)
        print(json.dumps(output, indent=2))
    except (OSError, ValueError, TypeError) as exc:
        code = str(exc) if str(exc) in {'E_MANIFEST_SCHEMA', 'E_ARTIFACT_PATH', 'E_ARTIFACT_LINK', 'E_ARTIFACT_MISSING', 'E_ARTIFACT_HASH'} else 'E_INPUT_INVALID'
        print(json.dumps({'error': code, 'next': 'Check the manifest, absolute paths, link-free files and independently trusted SHA-256 values.'}), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
