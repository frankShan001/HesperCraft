"""Local, fail-closed Courier upgrade identity verification."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from ..sdk_layout import sdk_layout


class ArtifactError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__('本地升级签名或身份检查未通过，请核对基线、SDK 和候选包。')


def _unique(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError()
        out[key] = value
    return out


def _read_json(path):
    try:
        with path.open('rb') as stream:
            raw = stream.read(2 * 1024 * 1024 + 1)
        if len(raw) > 2 * 1024 * 1024:
            raise ValueError()
        return json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
    except (OSError, ValueError, UnicodeError, RecursionError):
        raise ArtifactError('E_UPGRADE_VERIFY_OUTPUT') from None


def _profile(document):
    found = []
    def visit(value, depth=0):
        if depth > 8:
            raise ArtifactError('E_UPGRADE_VERIFY_OUTPUT')
        if isinstance(value, str) and value.lstrip().startswith('{'):
            try:
                visit(json.loads(value, object_pairs_hook=_unique), depth + 1)
            except ValueError:
                raise ArtifactError('E_UPGRADE_VERIFY_OUTPUT') from None
        elif isinstance(value, dict):
            if 'bundle-info' in value:
                found.append(value)
            for child in value.values():
                visit(child, depth + 1)
        elif isinstance(value, list):
            for child in value:
                visit(child, depth + 1)
    visit(document)
    if len(found) != 1:
        raise ArtifactError('E_UPGRADE_VERIFY_OUTPUT')
    return found[0]


def verify_upgrade(baseline, candidate, baseline_sha256, deveco_home, required_acls=(), *, bundle_name='com.harmonyfactory.courier.firstconnect'):
    """Verify snapshots using SDK; return only candidate digest and version metadata."""
    if not isinstance(bundle_name, str) or len(bundle_name) > 255 or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+', bundle_name):
        raise ArtifactError('E_UPGRADE_IDENTITY')
    if not isinstance(baseline_sha256, str) or not re.fullmatch(r'[a-fA-F0-9]{64}', baseline_sha256):
        raise ArtifactError('E_UPGRADE_BASELINE')
    if not isinstance(required_acls, (tuple, list)) or any(not isinstance(a, str) or not re.fullmatch(r'ohos\.permission\.[A-Z][A-Z0-9_]{0,99}', a) for a in required_acls):
        raise ArtifactError('E_UPGRADE_ACL')
    try:
        home = Path(deveco_home) if deveco_home else Path('')
        if not deveco_home or not home.is_absolute():
            raise ValueError()
        home = home.resolve(strict=True)
    except (OSError, TypeError, ValueError):
        raise ArtifactError('E_UPGRADE_SDK') from None
    try:
        supplied = [Path(baseline).absolute(), Path(candidate).absolute()]
        if any(path.is_symlink() for path in supplied):
            raise ArtifactError('E_HAP_ARTIFACT')
        original = [path.resolve(strict=True) for path in supplied]
    except (OSError, TypeError, ValueError):
        raise ArtifactError('E_HAP_ARTIFACT') from None
    try:
        layout = sdk_layout(home, required=('java', 'sign', 'unpack'))
        java, sign, unpack = layout['java'], layout['sign'], layout['unpack']
    except (OSError, TypeError, ValueError):
        raise ArtifactError('E_UPGRADE_SDK')
    def digest(path):
        try:
            if path.is_symlink() or not path.is_file() or path.stat().st_size < 1:
                raise ValueError()
            with path.open('rb') as stream:
                result = hashlib.sha256()
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    result.update(block)
                return result.hexdigest()
        except (OSError, ValueError):
            raise ArtifactError('E_HAP_ARTIFACT') from None
    hashes = [digest(p) for p in original]
    if hashes[0] != baseline_sha256.lower():
        raise ArtifactError('E_UPGRADE_BASELINE')
    def run(args, cwd):
        try:
            completed = subprocess.run([str(java), '-jar', str(args[0]), *map(str, args[1:])], cwd=cwd,
                                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                       shell=False, timeout=120, check=False)
            if completed.returncode:
                raise ValueError()
        except (OSError, subprocess.SubprocessError, ValueError):
            raise ArtifactError('E_UPGRADE_TOOL') from None
    with tempfile.TemporaryDirectory(prefix='courier-verify-') as temp:
        root = Path(temp)
        os.chmod(root, 0o700)
        records = []
        trusts = []
        fork_records = []
        requires_trust = bundle_name == 'com.harmonyfactory.courier.firstconnect'
        for index, source in enumerate(original):
            folder = root / str(index)
            folder.mkdir(mode=0o700)
            snap = folder / 'artifact.hap'
            shutil.copyfile(source, snap)
            if digest(snap) != hashes[index]:
                raise ArtifactError('E_HAP_CHANGED')
            cert, prof = folder / 'chain.cer', folder / 'profile.p7b'
            run([sign, 'verify-app', '-inFile', snap, '-outCertChain', cert, '-outProfile', prof], folder)
            if not cert.is_file() or not prof.is_file() or not cert.stat().st_size or not prof.stat().st_size or cert.stat().st_size > 2*1024*1024:
                raise ArtifactError('E_UPGRADE_VERIFY_OUTPUT')
            output = folder / 'profile.json'
            run([sign, 'verify-profile', '-inFile', prof, '-outFile', output], folder)
            profile = _profile(_read_json(output))
            info, validity = profile.get('bundle-info'), profile.get('validity')
            if not isinstance(info, dict) or info.get('bundle-name') != bundle_name or not isinstance(info.get('app-identifier'), str) or not info['app-identifier'].strip() or profile.get('type') != 'debug' or not isinstance(validity, dict):
                raise ArtifactError('E_UPGRADE_IDENTITY')
            before, after = validity.get('not-before'), validity.get('not-after')
            if type(before) is not int or type(after) is not int or before < 0 or after <= before or (index == 1 and not before <= time.time() <= after):
                raise ArtifactError('E_UPGRADE_VALIDITY')
            dest = folder / 'unpacked'
            run([unpack, '--mode', 'hap', '--hap-path', snap, '--out-path', dest], folder)
            if index == 0 and (dest / 'resources/rawfile/relay-trust.json').exists():
                requires_trust = True
            if requires_trust:
                try:
                    trust = dest / 'resources/rawfile/relay-trust.json'
                    if not trust.is_file() or trust.is_symlink() or not 0 < trust.stat().st_size <= 16384:
                        raise ValueError()
                    trusts.append(trust.read_bytes())
                    config = json.loads(trusts[-1], object_pairs_hook=_unique)
                    if not isinstance(config, dict) or config.get('version') != 2 or not config.get('host') or not config.get('ca') or not re.fullmatch(r'[a-fA-F0-9]{64}', config.get('serverCertSha256', '')):
                        raise ValueError()
                except (OSError, ValueError, TypeError):
                    raise ArtifactError('E_UPGRADE_TRUST') from None
            pack = _read_json(dest / 'pack.info')
            try:
                app = pack['summary']['app']
                version, code = app['version']['name'], app['version']['code']
                if app['bundleName'] != bundle_name or not isinstance(version, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', version) or type(code) is not int or code < 1:
                    raise ValueError()
            except (KeyError, TypeError, ValueError):
                raise ArtifactError('E_HAP_METADATA') from None
            if requires_trust:
                fork = None
                if len(version.split('.')) == 4:
                    fork = _read_json(dest / 'resources/rawfile/developer-version.json')
                    if (not isinstance(fork, dict) or not re.fullmatch(r'[a-f0-9]{32}',str(fork.get('lineage',''))) or
                            not re.fullmatch(r'[a-f0-9]{40}',str(fork.get('baseCommit',''))) or
                            version != f"{fork.get('baseVersion')}.{fork.get('revision')}" or fork.get('versionCode') != code):
                        raise ArtifactError('E_UPGRADE_FORK')
                fork_records.append(fork)
            if index == 1:
                acl_section = profile.get('acls')
                module = _read_json(dest / 'module.json')
                if not isinstance(module, dict) or not isinstance(module.get('module'), dict):
                    raise ArtifactError('E_UPGRADE_ACL')
                required = list(required_acls)
                if any(isinstance(ability, dict) and 'taskKeeping' in ability.get('backgroundModes', [])
                       for ability in module['module'].get('abilities', [])):
                    required.append('ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM')
                allowed = acl_section.get('allowed-acls', []) if isinstance(acl_section, dict) else []
                permissions = module['module'].get('requestPermissions', [])
                if not isinstance(allowed, list) or not isinstance(permissions, list) or any(a not in allowed or not any(isinstance(p, dict) and p.get('name') == a for p in permissions) for a in required):
                    raise ArtifactError('E_UPGRADE_ACL')
            records.append((hashlib.sha256(cert.read_bytes()).digest(), info['app-identifier'], version, code))
        if records[0][:2] != records[1][:2]:
            raise ArtifactError('E_UPGRADE_IDENTITY')
        if trusts and trusts[0] != trusts[1]:
            raise ArtifactError('E_UPGRADE_TRUST')
        if fork_records and fork_records[0]:
            old, new = fork_records
            if (not new or old['lineage'] != new['lineage'] or
                    tuple(map(int, records[1][2].split('.'))) <= tuple(map(int, records[0][2].split('.')))):
                raise ArtifactError('E_UPGRADE_FORK')
        if records[1][3] <= records[0][3]:
            raise ArtifactError('E_UPGRADE_VERSION')
        if [digest(p) for p in original] != hashes:
            raise ArtifactError('E_HAP_CHANGED')
        device_hashes=[hashlib.sha256(u.lower().encode()).hexdigest() for u in profile.get('debug-info',{}).get('device-ids',[]) if isinstance(u,str)]
        return {'verified': True, 'sha256': hashes[1], 'version': records[1][2], 'versionCode': records[1][3], 'deviceUdidHashes':device_hashes}
