"""Minimal AppGallery Connect client. Never logs credentials or API bodies."""
from __future__ import annotations

import json
import re
import socket
import time
from urllib import error, parse, request

MAX_JSON = 1024 * 1024
MAX_DOWNLOAD = 4 * 1024 * 1024
_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$')
_BUNDLE = re.compile(r'^[A-Za-z][A-Za-z0-9_.]{2,255}$')


class AGCError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class _NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _open(method, url, body, headers, timeout, limit):
    req = request.Request(url, data=body, method=method, headers=headers)
    try:
        with request.build_opener(_NoRedirect()).open(req, timeout=timeout) as response:
            if response.status != 200:
                raise AGCError('E_AGC_HTTP')
            value = response.read(limit + 1)
            if len(value) > limit:
                raise AGCError('E_AGC_RESPONSE')
            return value
    except error.HTTPError as exc:
        if exc.code in (401, 403):
            raise AGCError('E_AGC_AUTH') from None
        raise AGCError('E_AGC_HTTP') from None
    except (error.URLError, TimeoutError, socket.timeout, OSError):
        raise AGCError('E_AGC_NETWORK') from None


class AGCClient:
    """Explicit China endpoint and developer client-credentials authentication."""
    def __init__(self, client_id, client_secret, *, transport=_open, timeout=30):
        if not isinstance(client_id, str) or not client_id or not isinstance(client_secret, str) or not client_secret:
            raise AGCError('E_AGC_CREDENTIALS')
        if not callable(transport) or not isinstance(timeout, (int, float)) or not 1 <= timeout <= 120:
            raise AGCError('E_AGC_CONFIG')
        self._client_id, self._client_secret, self._transport, self._timeout = client_id, client_secret, transport, timeout
        self._token = None
        self._token_until = 0
        self._base = 'https://connect-api.cloud.huawei.com'

    def _json(self, method, path, *, body=None, params=None, headers=None, authenticated=True, mutation=False,
              success_list=None):
        url = self._base + path
        if params:
            url += '?' + parse.urlencode(params)
        request_headers = {'Content-Type': 'application/json', 'Accept': 'application/json'}
        if authenticated:
            if not self._token or time.monotonic() >= self._token_until:
                self.authenticate()
            request_headers.update({'Authorization': 'Bearer ' + self._token, 'client_id': self._client_id})
        if headers:
            request_headers.update(headers)
        data = None if body is None else json.dumps(body, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        try:
            raw = self._transport(method, url, data, request_headers, self._timeout, MAX_JSON)
        except AGCError as exc:
            # A mutating request may have committed despite transport/HTTP failure.
            if mutation and exc.code not in ('E_AGC_AUTH',):
                raise AGCError('E_AGC_UNCERTAIN') from None
            raise
        except (OSError, TimeoutError):
            raise AGCError('E_AGC_UNCERTAIN' if mutation else 'E_AGC_NETWORK') from None
        try:
            value = json.loads(raw.decode('utf-8'))
        except (ValueError, UnicodeError, AttributeError):
            raise AGCError('E_AGC_UNCERTAIN' if mutation else 'E_AGC_RESPONSE') from None
        if not isinstance(value, dict):
            raise AGCError('E_AGC_UNCERTAIN' if mutation else 'E_AGC_RESPONSE')
        # ACL status has a documented response containing only aclPermissionList.
        list_response = success_list is not None and 'ret' not in value and isinstance(value.get(success_list), list)
        if authenticated and not list_response and (not isinstance(value.get('ret'), dict) or type(value['ret'].get('code')) is not int or value['ret']['code'] != 0):
            raise AGCError('E_AGC_REJECTED' if isinstance(value.get('ret'), dict) else
                           ('E_AGC_UNCERTAIN' if mutation else 'E_AGC_RESPONSE'))
        return value

    def authenticate(self):
        result = self._json('POST', '/api/oauth2/v1/token', authenticated=False,
            body={'grant_type': 'client_credentials', 'client_id': self._client_id, 'client_secret': self._client_secret})
        token, expires = result.get('access_token'), result.get('expires_in')
        # AGC documents a 48-hour API-client token. Bound local reuse to one day
        # so a cached credential is refreshed before its full server lifetime.
        if not isinstance(token, str) or not token or type(expires) is not int or not 0 < expires <= 172800:
            raise AGCError('E_AGC_AUTH')
        self._token = token
        cache_seconds = min(expires, 86400)
        self._token_until = time.monotonic() + max(1, cache_seconds - min(60, cache_seconds / 2))

    def projects(self):
        return self._json('GET', '/api/project-service/v1/projects')

    def app_ids(self, bundle):
        if not isinstance(bundle, str) or not _BUNDLE.fullmatch(bundle):
            raise AGCError('E_AGC_INPUT')
        return self._json('GET', '/api/publish/v2/appid-list', params={'packageName': bundle})

    def create_app(self, project_id, name, bundle, *, bundle_type="app"):
        if (not _valid_id(project_id) or not isinstance(name, str) or not 1 <= len(name.strip()) <= 60 or
                any(ord(c) < 32 for c in name) or bundle_type not in ('app', 'atomicService') or
                (bundle_type == 'app' and (not isinstance(bundle, str) or not _BUNDLE.fullmatch(bundle)))):
            raise AGCError('E_AGC_INPUT')
        body = {'appName': name.strip(), 'parentType': 13, 'installationFree': 1 if bundle_type == 'atomicService' else 0}
        if bundle_type == 'app': body['packageName'] = bundle
        return self._json('POST', '/api/publish/v3/app', params={'projectId': project_id}, mutation=True, body=body)

    def certificates(self):
        return self._json('POST', '/api/publish/v3/cert/list', body={'certType': 1})

    def create_certificate(self, name, csr):
        if not isinstance(name, str) or not _valid_id(name) or not isinstance(csr, str) or len(csr) > 16384 or 'BEGIN CERTIFICATE REQUEST' not in csr:
            raise AGCError('E_AGC_INPUT')
        return self._json('POST', '/api/publish/v3/cert', mutation=True,
            body={'certName': name, 'certType': 1, 'csr': csr})

    def devices(self, *, page=1, limit=100):
        if type(page) is not int or page < 1 or type(limit) is not int or not 1 <= limit <= 100:
            raise AGCError('E_AGC_INPUT')
        return self._json('GET', '/api/publish/v2/device/list',params={'fromRecCount':page,'maxReqCount':limit})

    def add_device(self, udid):
        if not isinstance(udid,str) or not re.fullmatch(r'[A-Fa-f0-9]{8,128}',udid):
            raise AGCError('E_AGC_INPUT')
        return self._json('POST','/api/publish/v2/device',mutation=True,
            body={'deviceList':[{'deviceName':'Harmony Factory Phone','udid':udid,'deviceType':4}]})

    def profiles(self, app_id):
        if not _valid_id(app_id):
            raise AGCError('E_AGC_INPUT')
        return self._json('GET', '/api/publish/v3/provision/list', headers={'appId': app_id})

    def acl_status(self, app_id):
        """Read application-scoped ACL status: 0 pending, 1 approved."""
        if not _valid_id(app_id):
            raise AGCError('E_AGC_INPUT')
        value = self._json('GET', '/api/provision/v1/user/permission/apply/status',
                           headers={'appId': app_id}, success_list='aclPermissionList')
        entries = value.get('aclPermissionList', [])
        if not isinstance(entries, list) or any(not isinstance(item, dict) or
                not isinstance(item.get('name'), str) or type(item.get('status')) is not int or
                item['status'] not in (0, 1) for item in entries):
            raise AGCError('E_AGC_RESPONSE')
        return entries

    def create_profile(self, name, app_id, cert_id, device_id, *, acl_permissions=()):
        device_ids = device_id if isinstance(device_id, (list, tuple)) else [device_id]
        if not 1 <= len(device_ids) <= 100 or len(set(device_ids)) != len(device_ids) or not all(_valid_id(value) for value in (name, app_id, cert_id, *device_ids)):
            raise AGCError('E_AGC_INPUT')
        if not isinstance(acl_permissions, (tuple, list)) or any(not isinstance(value, str) or
                not re.fullmatch(r'ohos\.permission\.[A-Z][A-Z0-9_]{0,99}', value) for value in acl_permissions):
            raise AGCError('E_AGC_INPUT')
        body = {'provisionName': name, 'provisionType': 1, 'appId': app_id,
                'certId': cert_id, 'deviceIdList': list(device_ids)}
        # Public Connect API only accepts ACLs already approved for this app.
        if acl_permissions:
            body['aclPermissionList'] = list(dict.fromkeys(acl_permissions))
        return self._json('POST', '/api/publish/v3/provision', mutation=True,
            body=body)

    def download(self, url):
        try:
            parsed = parse.urlsplit(url)
            host = (parsed.hostname or '').lower()
            if (parsed.scheme != 'https' or parsed.username or parsed.password or parsed.port not in (None, 443)
                    or not (host == 'nsp-appgallery-agcfs-drcn.obs.cn-north-2.myhuaweicloud.cn'
                            or any(host.endswith('.' + suffix) for suffix in ('huawei.com', 'myhuaweicloud.com', 'hicloud.com')))):
                raise ValueError()
        except (ValueError, TypeError):
            raise AGCError('E_AGC_DOWNLOAD_URL') from None
        return self._transport('GET', url, None, {}, self._timeout, MAX_DOWNLOAD)


def _valid_id(value):
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def _remote_id(value):
    if isinstance(value, str) and _valid_id(value): return value
    if type(value) is int and value > 0: return str(value)
    return None


def check_config(client_id, client_secret, project_id=None, *, client=None):
    """Read-only token and project check; returns only selection-safe fields."""
    if project_id is not None and not _valid_id(project_id):
        raise AGCError('E_AGC_INPUT')
    service = client or AGCClient(client_id, client_secret)
    raw = service.projects().get('projectList')
    if not isinstance(raw, list) or len(raw) > 1000:
        raise AGCError('E_AGC_RESPONSE')
    if not raw:
        raise AGCError('E_AGC_PROJECT_NOT_FOUND')
    projects, seen = [], set()
    for item in raw:
        if not isinstance(item, dict): raise AGCError('E_AGC_RESPONSE')
        identity, name = _remote_id(item.get('projectId')), item.get('name')
        if not _valid_id(identity) or identity in seen or not isinstance(name, str) or not name.strip() or len(name) > 200 or any(ord(c) < 32 for c in name):
            raise AGCError('E_AGC_RESPONSE')
        seen.add(identity); projects.append({'projectId':identity,'name':name})
    if project_id is not None and project_id not in seen:
        raise AGCError('E_AGC_PROJECT_NOT_FOUND')
    return {'status':'ready' if project_id is not None else 'selection_required','projects':projects}
