"""Local Courier update coordination; all device actions require an explicit call."""
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from . import upgrade_courier


class UpdateError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__('更新状态或本地更新清单无效，请在工作室核对后重试。')


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError()
        result[key] = value
    return result


def _read(path):
    try:
        with Path(path).open('rb') as source:
            data = source.read(1024 * 1024 + 1)
        if len(data) > 1024 * 1024:
            raise ValueError()
        return json.loads(data.decode('utf-8'), object_pairs_hook=_unique)
    except (OSError, ValueError, UnicodeError):
        raise UpdateError('E_UPDATE_MANIFEST') from None


class CourierUpdateService:
    def __init__(self, manifest_path, receipt_path, deveco_home, *, local_hdc=False, target=None, device_udid_sha256=None):
        self.manifest_path = Path(manifest_path).absolute()
        self.receipt_path = Path(receipt_path).absolute()
        self.state_path = self.receipt_path.with_name(self.receipt_path.name + '.state')
        self.lock_path = self.receipt_path.with_name(self.receipt_path.name + '.lock')
        self.deveco_home = deveco_home
        self.local_hdc = local_hdc
        self.target=target
        if device_udid_sha256 is not None and not re.fullmatch(r'[a-f0-9]{64}',device_udid_sha256):raise UpdateError('E_DEVICE_IDENTITY')
        self.device_udid_sha256=device_udid_sha256

    def _manifest(self):
        m = _read(self.manifest_path)
        expected = {'version', 'versionCode', 'notes', 'sha256', 'hap', 'baselineHap', 'baselineSha256', 'baselineVersion', 'baselineVersionCode', 'bundleName'}
        if not isinstance(m, dict) or set(m) != expected or not isinstance(m.get('bundleName'), str) or len(m['bundleName']) > 255 or not upgrade_courier.BUNDLE_PATTERN.fullmatch(m['bundleName']) or not isinstance(m.get('baselineVersion'), str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:\.[1-9][0-9]*)?', m['baselineVersion']) or type(m.get('baselineVersionCode')) is not int or m['baselineVersionCode'] < 1 or not isinstance(m.get('version'), str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', m['version']) or type(m.get('versionCode')) is not int or m['versionCode'] < 1 or not isinstance(m.get('notes'), str) or len(m['notes']) > 2000 or any(ord(c) < 32 and c not in '\n\t' for c in m['notes']) or any(not isinstance(m.get(k), str) or not re.fullmatch(r'[a-f0-9]{64}', m[k]) for k in ('sha256','baselineSha256')) or any(not isinstance(m.get(k), str) or not Path(m[k]).is_absolute() for k in ('hap','baselineHap')):
            raise UpdateError('E_UPDATE_MANIFEST')
        return m

    def _state(self):
        if not self.state_path.exists():
            return {'status': 'available'}
        state = _read(self.state_path)
        if not isinstance(state, dict) or state.get('status') not in ('available', 'dispatching', 'dispatched', 'verified', 'failed', 'verification_pending') or not re.fullmatch(r'[a-f0-9]{64}', state.get('sha256', '')):
            raise UpdateError('E_UPDATE_STATE')
        return state

    def _save(self, state):
        name = None
        try:
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=self.state_path.parent, delete=False) as out:
                name = out.name
                os.chmod(name, 0o600)
                json.dump(state, out, separators=(',', ':'))
                out.flush(); os.fsync(out.fileno())
            os.replace(name, self.state_path)
        except OSError:
            if name:
                try: os.unlink(name)
                except OSError: pass
            raise UpdateError('E_UPDATE_STATE') from None

    def check(self):
        m, state = self._manifest(), self._state()
        if state.get('sha256') not in (None, m['sha256']) or (state.get('sha256') is not None and state.get('bundleName') != m['bundleName']):
            raise UpdateError('E_UPDATE_STATE')
        return {'version':m['version'], 'versionCode':m['versionCode'], 'notes':m['notes'],
                'sha256':m['sha256'], 'bundleName':m['bundleName'], 'status':state['status']}

    def notes(self):
        return self.check()

    def preflight(self):
        m = self._manifest()
        self.check()
        try:
            upgrade_courier._pack_info(Path(m['baselineHap']), m['baselineVersion'], m['baselineVersionCode'], m['bundleName'])
            checked = upgrade_courier.check_upgrade(m['hap'], m['version'], m['versionCode'],
                baseline_hap=m['baselineHap'], baseline_sha256=m['baselineSha256'], deveco_home=self.deveco_home, bundle_name=m['bundleName'])
        except upgrade_courier.UpgradeError as error:
            raise UpdateError(error.code) from None
        if checked.get('verified') is not True or checked.get('sha256') != m['sha256']:
            raise UpdateError('E_UPDATE_HASH')
        if self.device_udid_sha256 and self.device_udid_sha256 not in checked.get('deviceUdidHashes',[]):raise UpdateError('E_COURIER_PROFILE_REQUIRED')
        return {**self.check(), 'verified':True}

    def dispatch(self, phone_package_id=None):
        try:
            fd = os.open(self.lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        except OSError:
            raise UpdateError('E_UPDATE_LOCKED') from None
        try:
            m = self._manifest()
            if self._state()['status'] != 'available' or self.receipt_path.exists():
                raise UpdateError('E_UPDATE_ALREADY_ATTEMPTED')
            self.preflight()
            self._save({'status':'dispatching', 'sha256':m['sha256'], 'bundleName':m['bundleName']})
            try:
                upgrade_courier.dispatch_upgrade(m['hap'], m['version'], m['versionCode'], self.receipt_path,
                    baseline_hap=m['baselineHap'], baseline_sha256=m['baselineSha256'], deveco_home=self.deveco_home, bundle_name=m['bundleName'], phone_package_id=phone_package_id,
                    client=upgrade_courier.LocalHdcClient(self.target) if self.local_hdc else None)
            except upgrade_courier.UpgradeError as error:
                if error.code == 'E_UPDATE_PRE_DISPATCH':
                    upgrade_courier._write_receipt(self.receipt_path, {'version':1, 'status':'failed', 'bundleName':m['bundleName'], 'versionName':m['version'], 'versionCode':m['versionCode'], 'sha256':m['sha256'], 'verificationError':error.code})
                    self._save({'status':'failed', 'sha256':m['sha256'], 'bundleName':m['bundleName']})
                    raise UpdateError(error.code) from None
                raise UpdateError('E_UPDATE_UNCERTAIN') from None
            except Exception:
                # Dispatch may have reached the device; preserve the durable guard.
                raise UpdateError('E_UPDATE_UNCERTAIN') from None
            self._save({'status':'dispatched', 'sha256':m['sha256'], 'bundleName':m['bundleName']})
            return self.check()
        finally:
            try: self.lock_path.unlink()
            except OSError: pass

    def status(self):
        info = self.check()
        if info['status'] in ('dispatching', 'dispatched', 'verification_pending') and self.receipt_path.is_file():
            receipt = _read(self.receipt_path)
            if not isinstance(receipt, dict) or receipt.get('sha256') != info['sha256'] or receipt.get('bundleName') != info['bundleName']:
                raise UpdateError('E_UPDATE_STATE')
            if receipt.get('status') in ('dispatched','verification_pending','verified','failed'):
                info['status'] = receipt['status']
        return info

    def verify(self, timeout=300):
        info = self.status()
        if info['status'] not in ('dispatched','verification_pending'):
            raise UpdateError('E_UPDATE_STATE')
        try:
            receipt = upgrade_courier.wait_for_upgrade(self.receipt_path, timeout=timeout, bundle_name=info['bundleName'], client=upgrade_courier.LocalHdcClient(self.target) if self.local_hdc else None)
        except upgrade_courier.UpgradeError as error:
            raise UpdateError(error.code) from None
        if receipt.get('status') != 'verified' or receipt.get('sha256') != info['sha256'] or receipt.get('bundleName') != info['bundleName']:
            raise UpdateError('E_UPDATE_STATE')
        self._save({'status':'verified', 'sha256':info['sha256'], 'bundleName':info['bundleName']})
        return self.status()

    def adopt_verified(self, next_manifest_path, next_receipt_path):
        """Explicitly bind a new update to this verified installation."""
        current = self.status()
        if current['status'] != 'verified':
            raise UpdateError('E_UPDATE_STATE')
        successor = CourierUpdateService(next_manifest_path, next_receipt_path, self.deveco_home)
        incoming = successor._manifest()
        if incoming['bundleName'] != current['bundleName'] or incoming['baselineSha256'] != current['sha256'] or incoming['baselineVersion'] != current['version'] or incoming['baselineVersionCode'] != current['versionCode']:
            raise UpdateError('E_UPDATE_BASELINE')
        if successor.receipt_path.exists() or successor.state_path.exists() or successor.lock_path.exists():
            raise UpdateError('E_UPDATE_ALREADY_ATTEMPTED')
        try:
            fd = os.open(successor.lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        except OSError:
            raise UpdateError('E_UPDATE_LOCKED') from None
        try:
            if successor.receipt_path.exists() or successor.state_path.exists():
                raise UpdateError('E_UPDATE_ALREADY_ATTEMPTED')
            successor._save({'status':'available', 'sha256':incoming['sha256'], 'bundleName':incoming['bundleName']})
            return successor.check()
        finally:
            try: successor.lock_path.unlink()
            except OSError: pass
