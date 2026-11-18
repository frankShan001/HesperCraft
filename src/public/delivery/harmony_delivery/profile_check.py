"""Bounded, structural inspection of a CMS-encapsulated Harmony profile.

This does not verify the CMS signature or establish device authorization.
"""
import json
import re
import time

MAX_BYTES = 2 * 1024 * 1024
MAX_DEPTH = 32
MAX_NODES = 50000
SIGNED_DATA = bytes.fromhex('2a864886f70d010702')
DATA = bytes.fromhex('2a864886f70d010701')


class ProfileError(Exception):
    def __init__(self, code, action):
        self.code = code
        self.action = action
        super().__init__(code)


def _bad():
    return ProfileError('E_PROFILE_FORMAT', '请提供结构完整的调试 Profile。')


def _element(data, offset, end, depth, budget):
    if depth > MAX_DEPTH or offset >= end or budget[0] <= 0:
        raise _bad()
    budget[0] -= 1
    start = offset
    tag = data[offset]
    offset += 1
    # High-tag-number form is not needed by CMS/profile structures accepted here.
    if tag & 31 == 31 or offset >= end:
        raise _bad()
    length = data[offset]
    offset += 1
    if length & 128:
        count = length & 127
        if not 1 <= count <= 4 or offset + count > end or data[offset] == 0:
            raise _bad()
        length = int.from_bytes(data[offset:offset + count], 'big')
        offset += count
        if length < 128:
            raise _bad()
    stop = offset + length
    if stop > end:
        raise _bad()
    children = []
    if tag & 32:
        position = offset
        while position < stop:
            child, position = _element(data, position, stop, depth + 1, budget)
            children.append(child)
        if position != stop:
            raise _bad()
    return (tag, data[offset:stop], children, start), stop


def _expect(node, tag):
    if node[0] != tag:
        raise _bad()
    return node[2]


def _payload(data):
    root, end = _element(data, 0, len(data), 0, [MAX_NODES])
    if end != len(data):
        raise _bad()
    content = _expect(root, 0x30)
    if len(content) != 2 or content[0][0] != 6 or content[0][1] != SIGNED_DATA:
        raise _bad()
    wrapper = _expect(content[1], 0xa0)
    if len(wrapper) != 1:
        raise _bad()
    signed = _expect(wrapper[0], 0x30)
    if (len(signed) < 4 or signed[0][0] != 2 or not signed[0][1] or
            signed[1][0] != 0x31 or not signed[1][2] or
            any(node[0] != 0x30 for node in signed[1][2])):
        raise _bad()
    encapsulated = _expect(signed[2], 0x30)
    if len(encapsulated) != 2 or encapsulated[0][0] != 6 or encapsulated[0][1] != DATA:
        raise _bad()
    inner = _expect(encapsulated[1], 0xa0)
    if len(inner) != 1 or inner[0][0] != 4:
        raise _bad()
    tail = signed[3:]
    if tail[-1][0] != 0x31 or [node[0] for node in tail[:-1]] not in ([], [0xa0], [0xa1], [0xa0, 0xa1]):
        raise _bad()
    if not tail[-1][2]:
        raise _bad()
    for signer in tail[-1][2]:
        parts = _expect(signer, 0x30)
        if len(parts) < 5 or parts[0][0] != 2 or parts[1][0] not in (0x30, 0x80) or parts[2][0] != 0x30:
            raise _bad()
        pos = 3
        if parts[pos][0] == 0xa0:
            pos += 1
        if (len(parts) not in (pos + 2, pos + 3) or parts[pos][0] != 0x30 or
                parts[pos + 1][0] != 4 or not parts[pos + 1][1] or
                (len(parts) == pos + 3 and parts[pos + 2][0] != 0xa1)):
            raise _bad()
    return inner[0][1]


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise _bad()
        result[key] = value
    return result


def check_profile(filename, bundle, required_acls, now=None):
    """Return only safe status; never return the profile, bundle, or identity fields."""
    if not re.fullmatch(r'(?:[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+|com\.atomicservice\.[0-9]+)', bundle or ''):
        raise ProfileError('E_PROFILE_INPUT', '请填写有效的应用包名。')
    if any(not re.fullmatch(r'ohos\.permission\.[A-Z][A-Z0-9_]{0,99}', item or '') for item in required_acls):
        raise ProfileError('E_PROFILE_INPUT', '请填写有效的权限名称。')
    try:
        with open(filename, 'rb') as stream:
            raw = stream.read(MAX_BYTES + 1)
    except OSError:
        raise ProfileError('E_PROFILE_READ', '请检查 Profile 文件是否存在且可读取。') from None
    if not raw or len(raw) > MAX_BYTES:
        raise _bad()
    try:
        obj = json.loads(_payload(raw).decode('utf-8'), object_pairs_hook=_unique_pairs,
                         parse_constant=lambda _: (_ for _ in ()).throw(_bad()))
        if not isinstance(obj, dict):
            raise _bad()
        validity = obj.get('validity')
        bundle_info = obj.get('bundle-info')
        acls = obj.get('acls', {})
        if not isinstance(validity, dict) or not isinstance(bundle_info, dict) or not isinstance(acls, dict):
            raise _bad()
        before, after = validity.get('not-before'), validity.get('not-after')
        allowed = acls.get('allowed-acls', [])
        if (type(before) is not int or type(after) is not int or before < 0 or after <= before or
                not isinstance(allowed, list) or any(not isinstance(item, str) for item in allowed) or
                not isinstance(bundle_info.get('bundle-name'), str) or not isinstance(obj.get('type'), str)):
            raise _bad()
    except (UnicodeError, ValueError, RecursionError, TypeError, KeyError):
        raise _bad() from None
    if obj['type'] != 'debug':
        raise ProfileError('E_PROFILE_TYPE', '请使用与应用对应的调试 Profile。')
    current = time.time() if now is None else now
    if not before <= current <= after:
        raise ProfileError('E_PROFILE_VALIDITY', '请使用当前有效的调试 Profile。')
    if bundle_info['bundle-name'] != bundle:
        raise ProfileError('E_PROFILE_BUNDLE', '请使用与目标应用包名完全一致的 Profile。')
    missing = [item for item in required_acls if item not in allowed]
    if missing:
        raise ProfileError('E_PROFILE_ACL', '请在独立调试工程声明所需 ACL 并重新生成对应 Profile，再运行此检查。')
    return {'status': 'passed', 'permissions': list(dict.fromkeys(required_acls)),
            'signatureVerified': False, 'deviceAuthorizationVerified': False,
            'next': '请另行验证签名、设备授权和实际后台行为。'}
