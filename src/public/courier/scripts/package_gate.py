"""Courier build artifact gate. Standard library only; no credentials or network."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import zipfile

TRUST = 'resources/rawfile/relay-trust.json'


def checked_trust(raw):
    if not 0 < len(raw) <= 16384:
        raise ValueError('E_PACKAGE_TRUST')
    value = json.loads(raw)
    if (not isinstance(value, dict) or value.get('version') != 2 or
            not isinstance(value.get('host'), str) or not value['host'] or
            type(value.get('port')) is not int or not 1 <= value['port'] <= 65535 or
            not isinstance(value.get('serverName'), str) or not value['serverName'] or
            not isinstance(value.get('ca'), str) or '-----BEGIN CERTIFICATE-----' not in value['ca'] or
            not re.fullmatch(r'[a-fA-F0-9]{64}', value.get('serverCertSha256', ''))):
        raise ValueError('E_PACKAGE_TRUST')
    return raw


def check_hap(hap, expected):
    hap = Path(hap)
    if hap.is_symlink() or not hap.is_file() or hap.stat().st_size < 22:
        raise ValueError('E_PACKAGE_ARTIFACT')
    with zipfile.ZipFile(hap) as archive:
        def member(name, limit):
            if archive.namelist().count(name) != 1:
                raise ValueError('E_PACKAGE_MEMBER')
            item = archive.getinfo(name)
            if item.file_size > limit:
                raise ValueError('E_PACKAGE_SIZE')
            return archive.read(item)
        actual = checked_trust(member(TRUST, 16384))
        if actual != expected:
            raise ValueError('E_PACKAGE_TRUST_MISMATCH')
        pack = json.loads(member('pack.info', 2 * 1024 * 1024))['summary']['app']
        if (not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+', pack.get('bundleName', '')) or
                type(pack.get('version', {}).get('code')) is not int or pack['version']['code'] < 1):
            raise ValueError('E_PACKAGE_IDENTITY')
    with hap.open('rb') as stream:
        result = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(block)
        digest = result.hexdigest()
    return {'verified': True, 'sha256': digest,
            'trustSha256': hashlib.sha256(actual).hexdigest(), 'bundleName': pack['bundleName'],
            'version': pack['version']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, required=True)
    parser.add_argument('--outputs', type=Path)
    parser.add_argument('--hap', type=Path)
    args = parser.parse_args()
    trust = args.project / 'entry/src/main/resources/rawfile/relay-trust.json'
    if trust.is_symlink() or not trust.is_file():
        raise ValueError('E_PACKAGE_TRUST_MISSING')
    expected = checked_trust(trust.read_bytes())
    files = [args.hap] if args.hap else sorted(args.outputs.glob('*-signed.hap')) + sorted(args.outputs.glob('*-unsigned.hap')) if args.outputs else []
    if args.outputs and not files:
        raise ValueError('E_PACKAGE_OUTPUT_MISSING')
    checks = [check_hap(file, expected) for file in files]
    print(json.dumps({'verified': True, 'packages': checks, 'trustSha256': hashlib.sha256(expected).hexdigest()}))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error) if str(error).startswith('E_PACKAGE_') else 'E_PACKAGE_INVALID')
        raise SystemExit(1)
