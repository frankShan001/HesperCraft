"""Local AGC debug key generation and DevEco-compatible password protection."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import ctypes
import hashlib
import os
import re
from pathlib import Path
import secrets
import stat
import sys
from contextlib import contextmanager

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa, padding, dsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

from .agc_http import AGCError

_COMPONENT = bytes((49, 243, 9, 115, 214, 175, 91, 184, 211, 190, 177, 88, 101, 131, 192, 119))

@contextmanager
def identity_lock(path, busy_code):
    """Stable inode lock; the kernel releases it on process exit, including SIGKILL."""
    fd = None
    try:
        fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or
            (os.name == 'posix' and (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o600))):
            raise AGCError('E_SIGNING_MATERIAL_PERMISSIONS')
        try:
            if os.name == 'nt':
                import msvcrt
                if info.st_size == 0: os.write(fd, b'\0')
                os.lseek(fd, 0, os.SEEK_SET); msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except (OSError, BlockingIOError):
            raise AGCError(busy_code) from None
        yield
    except AGCError:
        raise
    except OSError:
        raise AGCError('E_SIGNING_MATERIAL_PERMISSIONS') from None
    finally:
        if fd is not None: os.close(fd)


def _secure_tree(root):
    """Only accept the exact private material layout under the current UID."""
    if os.name != 'posix' or not hasattr(os, 'geteuid'):
        raise AGCError('E_SIGNING_MATERIAL_PERMISSIONS')
    expected_dirs = {'.','material','material/fd','material/fd/a','material/fd/b','material/fd/c','material/ac','material/ce'}
    expected_files = {'material/fd/a/data','material/fd/b/data','material/fd/c/data','material/ac/data','material/ce/data'}
    actual_dirs, actual_files = set(), set()
    try:
        for base, dirs, files in os.walk(root, followlinks=False):
            current=Path(base); info=current.lstat(); rel=current.relative_to(root).as_posix()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
                raise ValueError()
            actual_dirs.add(rel)
            for name in dirs:
                if (current/name).is_symlink(): raise ValueError()
            for name in files:
                item=current/name; info=item.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_uid!=os.geteuid() or stat.S_IMODE(info.st_mode)!=0o600:
                    raise ValueError()
                actual_files.add(item.relative_to(root).as_posix())
        if actual_dirs != expected_dirs or actual_files != expected_files: raise ValueError()
        material_key(root)
    except AGCError:
        raise
    except (OSError, ValueError):
        raise AGCError('E_SIGNING_MATERIAL_PERMISSIONS') from None


def _rename_noreplace(source, target):
    libc=ctypes.CDLL(None,use_errno=True)
    rename=getattr(libc,'renameat2',None)
    if rename is None: raise AGCError('E_SIGNING_MATERIAL_UNCERTAIN')
    rename.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]
    rename.restype=ctypes.c_int
    if rename(-100,os.fsencode(source),-100,os.fsencode(target),1)!=0:
        raise AGCError('E_SIGNING_MATERIAL_UNCERTAIN')


def ensure_material(config_dir, private_root):
    """Create one node-only material tree once, or strictly validate the existing tree."""
    if not sys.platform.startswith('linux'):
        raise AGCError('E_SIGNING_MATERIAL_PERMISSIONS')
    root, target=Path(private_root),Path(config_dir)
    if not root.is_absolute() or target != root/'crypto' or any(p.is_symlink() for p in (root,*root.parents,target)):
        raise AGCError('E_SIGNING_MATERIAL_PERMISSIONS')
    try:
        info=root.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid!=os.geteuid() or stat.S_IMODE(info.st_mode)!=0o700:
            raise ValueError()
    except (OSError, ValueError):
        raise AGCError('E_SIGNING_MATERIAL_PERMISSIONS') from None
    with identity_lock(root/'.crypto-init.lock','E_SIGNING_MATERIAL_BUSY'):
      try:
        if any(p.name.startswith('.crypto-stage-') for p in root.iterdir()):
            raise AGCError('E_SIGNING_MATERIAL_UNCERTAIN')
        if target.exists() or target.is_symlink():
            if target.is_symlink() or not target.is_dir(): raise AGCError('E_SIGNING_MATERIAL_PERMISSIONS')
            _secure_tree(target)
            return target
        if any(p.name.startswith('app-') for p in root.iterdir()):
            raise AGCError('E_SIGNING_MATERIAL_UNCERTAIN')
        stage=root/('.crypto-stage-'+secrets.token_hex(12));stage.mkdir(mode=0o700)
        parts=[secrets.token_bytes(16) for _ in range(3)];salt=secrets.token_bytes(16);work_key=secrets.token_bytes(16)
        mixed=bytearray(_COMPONENT)
        for part in parts:
            for index,value in enumerate(part): mixed[index] ^= value
        phrase=bytes(mixed).decode('utf-8',errors='replace').encode('utf-8')
        root_key=hashlib.pbkdf2_hmac('sha256',phrase,salt,10000,16)
        nonce=secrets.token_bytes(12);encrypted=AESGCM(root_key).encrypt(nonce,work_key,None)
        values={'material/fd/a/data':parts[0],'material/fd/b/data':parts[1],
                'material/fd/c/data':parts[2],'material/ac/data':salt,
                'material/ce/data':len(encrypted).to_bytes(4,'big')+nonce+encrypted}
        for relative,data in values.items():
            file=stage/relative;file.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
            fd=os.open(file,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,'wb') as stream: stream.write(data);stream.flush();os.fsync(stream.fileno())
        for base,_,_ in os.walk(stage): os.chmod(base,0o700)
        _secure_tree(stage)
        for directory in sorted((p for p in stage.rglob('*') if p.is_dir()),key=lambda p:len(p.parts),reverse=True):
            fd=os.open(directory,os.O_RDONLY)
            try: os.fsync(fd)
            finally: os.close(fd)
        fd=os.open(stage,os.O_RDONLY)
        try: os.fsync(fd)
        finally: os.close(fd)
        _rename_noreplace(stage,target)
        fd=os.open(root,os.O_RDONLY)
        try: os.fsync(fd)
        finally: os.close(fd)
        _secure_tree(target)
        return target
      except AGCError:
        raise
      except Exception:
        raise AGCError('E_SIGNING_MATERIAL_UNCERTAIN') from None


def _only_file(folder):
    try:
        root = Path(folder)
        if root.is_symlink() or not root.is_dir():
            raise ValueError()
        items = [p for p in root.iterdir() if p.name != '.DS_Store']
        if len(items) != 1 or items[0].is_symlink() or not items[0].is_file():
            raise ValueError()
        data = items[0].read_bytes()
        if not data or len(data) > 4096:
            raise ValueError()
        return data
    except (OSError, ValueError):
        raise AGCError('E_SIGNING_MATERIAL') from None


def material_key(config_dir):
    """Derive the DevEco material key; do not expose the key or material paths."""
    root = Path(config_dir) / 'material'
    try:
        fd = root / 'fd'
        if root.is_symlink() or fd.is_symlink() or not fd.is_dir():
            raise ValueError()
        parts = [_only_file(item) for item in fd.iterdir() if item.name != '.DS_Store']
        if len(parts) != 3 or any(len(item) != len(_COMPONENT) for item in parts):
            raise ValueError()
        merged = bytearray(_COMPONENT)
        for item in parts:
            for index, value in enumerate(item):
                merged[index] ^= value
        # Node Buffer.toString() uses replacement for invalid UTF-8 sequences.
        password = bytes(merged).decode('utf-8', errors='replace').encode('utf-8')
        derived = hashlib.pbkdf2_hmac('sha256', password, _only_file(root / 'ac'), 10000, 16)
        encoded = _only_file(root / 'ce')
        if len(encoded) < 4 + 12 + 16:
            raise ValueError()
        payload_len = int.from_bytes(encoded[:4], 'big')
        nonce_len = len(encoded) - 4 - payload_len
        if nonce_len != 12 or payload_len < 16:
            raise ValueError()
        key = AESGCM(derived).decrypt(encoded[4:16], encoded[16:], None)
        if len(key) != 16:
            raise ValueError()
        return key
    except AGCError:
        raise
    except Exception:
        raise AGCError('E_SIGNING_MATERIAL') from None


def encrypt_password(key, password):
    if not isinstance(key, bytes) or len(key) != 16 or not isinstance(password, str) or not password:
        raise AGCError('E_SIGNING_MATERIAL')
    nonce = secrets.token_bytes(12)
    ciphertext = AESGCM(key).encrypt(nonce, password.encode('utf-8'), None)
    return (len(ciphertext).to_bytes(4, 'big') + nonce + ciphertext).hex().upper()


def decrypt_password(key, encoded):
    try:
        data = bytes.fromhex(encoded)
        if len(data) < 32 or int.from_bytes(data[:4], 'big') != len(data) - 16:
            raise ValueError()
        return AESGCM(key).decrypt(data[4:16], data[16:], None).decode('utf-8')
    except Exception:
        raise AGCError('E_SIGNING_MATERIAL') from None


def new_key_and_csr(password, alias='app'):
    """Use a fresh P-256 key; the initial placeholder never leaves the key store."""
    if not isinstance(password, str) or len(password) < 16:
        raise AGCError('E_SIGNING_PASSWORD')
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COUNTRY_NAME, 'CN'),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, 'OpenHarmony'),
        x509.NameAttribute(NameOID.ORGANIZATIONAL_UNIT_NAME, 'OpenHarmony Community'),
        x509.NameAttribute(NameOID.COMMON_NAME, 'App Release')])
    csr = x509.CertificateSigningRequestBuilder().subject_name(subject).sign(key, hashes.SHA256())
    now = datetime.now(timezone.utc)
    placeholder = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=1)).sign(key, hashes.SHA256()))
    p12 = pkcs12.serialize_key_and_certificates(alias.encode('ascii'), key, placeholder, None,
        serialization.BestAvailableEncryption(password.encode('utf-8')))
    return p12, csr.public_bytes(serialization.Encoding.PEM)


def _certificate_chain(p12_bytes, password, cert_bytes):
    try:
        key, _, _ = pkcs12.load_key_and_certificates(p12_bytes, password.encode('utf-8'))
        if key is None: raise ValueError()
        if b'-----BEGIN CERTIFICATE-----' in cert_bytes:
            pattern = rb'-----BEGIN CERTIFICATE-----\s+.*?-----END CERTIFICATE-----'
            blocks = re.findall(pattern, cert_bytes, re.DOTALL)
            if not blocks or re.sub(pattern, b'', cert_bytes, flags=re.DOTALL).strip(): raise ValueError()
            certs = [x509.load_pem_x509_certificate(block) for block in blocks]
        else:
            certs = [x509.load_der_x509_certificate(cert_bytes)]
        if len(certs) > 16 or len({cert.fingerprint(hashes.SHA256()) for cert in certs}) != len(certs): raise ValueError()
        now = datetime.now(timezone.utc)
        for cert in certs:
            before = getattr(cert, 'not_valid_before_utc', None)
            after = getattr(cert, 'not_valid_after_utc', None)
            if before is None: before = cert.not_valid_before.replace(tzinfo=timezone.utc)
            if after is None: after = cert.not_valid_after.replace(tzinfo=timezone.utc)
            if not before <= now <= after: raise ValueError()
        expected = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        matches = [cert for cert in certs if cert.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) == expected]
        if len(matches) != 1: raise ValueError()
        leaf = matches[0]
        try:
            if leaf.extensions.get_extension_for_class(x509.BasicConstraints).value.ca: raise ValueError()
        except x509.ExtensionNotFound: pass
        chain = [leaf]
        remaining = [cert for cert in certs if cert is not leaf]
        def verify(child, issuer):
            public = issuer.public_key()
            if isinstance(public, rsa.RSAPublicKey):
                public.verify(child.signature, child.tbs_certificate_bytes, getattr(child, 'signature_algorithm_parameters', None) or padding.PKCS1v15(), child.signature_hash_algorithm)
            elif isinstance(public, ec.EllipticCurvePublicKey):
                public.verify(child.signature, child.tbs_certificate_bytes, ec.ECDSA(child.signature_hash_algorithm))
            elif isinstance(public, dsa.DSAPublicKey):
                public.verify(child.signature, child.tbs_certificate_bytes, child.signature_hash_algorithm)
            else: raise ValueError()
        if remaining:
            while chain[-1].issuer != chain[-1].subject:
                candidates = [cert for cert in remaining if cert.subject == chain[-1].issuer]
                if len(candidates) != 1: raise ValueError()
                issuer = candidates[0]
                if not issuer.extensions.get_extension_for_class(x509.BasicConstraints).value.ca: raise ValueError()
                verify(chain[-1], issuer)
                chain.append(issuer); remaining.remove(issuer)
            if remaining: raise ValueError()
            verify(chain[-1], chain[-1])
        return key, chain
    except Exception:
        raise AGCError('E_AGC_CERT_MISMATCH') from None


def normalize_certificate(p12_bytes, password, cert_bytes):
    _, chain = _certificate_chain(p12_bytes, password, cert_bytes)
    return b''.join(cert.public_bytes(serialization.Encoding.PEM) for cert in chain)


def bind_certificate(p12_bytes, password, cert_bytes, alias='app'):
    try:
        key, chain = _certificate_chain(p12_bytes, password, cert_bytes)
        return pkcs12.serialize_key_and_certificates(alias.encode('ascii'), key, chain[0], chain[1:] or None,
            serialization.BestAvailableEncryption(password.encode('utf-8')))
    except Exception:
        raise AGCError('E_AGC_CERT_MISMATCH') from None
