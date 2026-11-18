"""Dedicated Huawei console HTTP session, separate from browser cookies.

Endpoints are derived from Huawei's published console frontend. They are not a
stable public API contract. Human confirmation of the official QR is required.
"""
import datetime
import http.cookiejar
import json
import os
from pathlib import Path
import time
from urllib import error, parse, request
from .agc_http import AGCError

REDIRECT = 'https://developer.huawei.com/consumer/cn/hdc-console/handleAllianceLogin.html'

class HuaweiRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        ConsoleSession.checked_url(newurl)
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected and parse.urlsplit(req.full_url).netloc != parse.urlsplit(newurl).netloc:
            for header in ('X-hd-csrf', 'Agcteamid', 'Authorization'):
                redirected.remove_header(header)
        return redirected

class ConsoleSession:
    def __init__(self, directory, project_id, team_id):
        self.directory = directory.resolve(strict=True)
        self.project_id, self.team_id = project_id, team_id
        self.cookies = http.cookiejar.MozillaCookieJar(str(self.directory / 'independent-auth-cookies.txt'))
        if Path(self.cookies.filename).exists():
            self.cookies.load(ignore_discard=True, ignore_expires=True)
        self.opener = request.build_opener(HuaweiRedirect(), request.HTTPCookieProcessor(self.cookies))

    def read(self, name):
        return json.loads((self.directory / name).read_text(encoding='utf-8'))

    def start(self):
        import secrets
        import re
        state = secrets.token_urlsafe(24)
        self.save('independent-auth-start-private.json', {'state': state})
        scopes = 'country base.profile loginid account.flags realname/state realname/identity realname/ctf.type state.register anonymous.mobile'.split()
        query = {'access_type': 'offline', 'response_type': 'code', 'client_id': '6099200',
                 'login_channel': '89000500', 'req_client_type': '89', 'lang': 'zh-cn',
                 'redirect_uri': REDIRECT, 'state': state,
                 'scope': ' '.join('https://www.huawei.com/auth/account/' + x for x in scopes)}
        authorize = 'https://oauth-login.cloud.huawei.com/oauth2/v2/authorize?' + parse.urlencode(query)
        self.call(authorize)
        _, ways = self.call('https://oauth-login.cloud.huawei.com/oauth2/ajax/getLoginWay', query,
                           headers={'interfaceVersion': 'v2', 'fromLoginAuth': 'false'})
        cas_url = (ways or {}).get('loginInteractInfo', {}).get('cas', {}).get('casLoginRedirectUrl')
        if not cas_url:
            raise AGCError('E_PUSH_LOGIN_PROTOCOL')
        # CAS headers use this dedicated session URL. Never read browser cookies.
        self.save('cas-login-url-private.json', {'url': cas_url})
        final, html = self.call(cas_url, raw_text=True)
        self.save('cas-login-url-private.json', {'url': final})
        version = re.search(r'UP_CAS_[0-9.]+_green', html or '')
        version = version.group() if version else 'UP_CAS_6.26.3.100_green'
        params = {k: v[0] for k, v in parse.parse_qs(parse.urlsplit(final).query, keep_blank_values=True).items()}
        params.update(pageName='login', interfaceName='login/getPageInfo',
                      urlParam=parse.urlsplit(final).query, supportHarmonyTheme='false')
        _, info = self.call('https://id1.cloud.huawei.com/CAS/IDM_W/ajaxHandler/login/getPageInfo?cVersion=' + version, params)
        if str((info or {}).get('isSuccess')) != '1':
            raise AGCError('E_PUSH_LOGIN_PROTOCOL')
        self.save('cas-page-info-private.json', info)
        url = info['localInfo']['getqrContent']
        params = {k: v[0] for k, v in parse.parse_qs(parse.urlsplit(url).query).items()}
        _, qr = self.call(url, params)
        if not isinstance(qr, dict) or not qr.get('qrToken') or not qr.get('content'):
            raise AGCError('E_PUSH_QR_PROTOCOL')
        self.checked_url(qr['content'])
        self.save('cas-qr-private.json', qr)
        return qr['content']

    @staticmethod
    def checked_url(url):
        parsed = parse.urlsplit(url)
        if (parsed.scheme != 'https' or parsed.port not in (None, 443) or parsed.username or
                parsed.password or not (parsed.hostname or '').endswith('.huawei.com')):
            raise AGCError('E_AUTH_DESTINATION')

    def step(self):
        if (self.directory / 'console-session-exchange-state.json').exists():
            state = self.read('console-session-exchange-state.json')['stage']
            if state == 'ready': return 'authorized'
            if state == 'exchange_pending': raise AGCError('E_SESSION_EXCHANGE_UNCERTAIN')
        info, qr = self.read('cas-page-info-private.json'), self.read('cas-qr-private.json')
        _, result = self.call(info['localInfo']['asyncURL'], {'qrToken': qr['qrToken']}, timeout=10)
        code = str((result or {}).get('resultCode'))
        if code == '103000201': return 'expired'
        if code == '103000202': return 'waiting_confirmation'
        if code != '0': return 'waiting_scan'
        self.save('cas-qr-confirmed-private.json', result)
        finished = self.complete(info, qr, result)
        if not finished.get('complete'): raise AGCError('E_PUSH_AUTH_ACTION_REQUIRED')
        return 'authorized'

    def save(self, name, data):
        path = self.directory / name
        path.write_text(json.dumps(data, ensure_ascii=True, indent=2), encoding='utf-8')
        os.chmod(path, 0o600)

    def call(self, url, body=None, headers=None, json_body=False, timeout=20, raw_text=False):
        parsed = parse.urlsplit(url)
        if (parsed.scheme != 'https' or parsed.port not in (None, 443) or parsed.username or
                parsed.password or not (parsed.hostname or '').endswith('.huawei.com')):
            raise AGCError('E_AUTH_DESTINATION')
        hdr = {'User-Agent': 'Mozilla/5.0', 'Accept': '*/*'}
        if parsed.hostname == 'id1.cloud.huawei.com':
            hdr['Origin'] = 'https://id1.cloud.huawei.com'
            hdr['Referer'] = self.read('cas-login-url-private.json')['url']
        data = None
        if body is not None:
            hdr['Content-Type'] = 'application/json;charset=UTF-8' if json_body else 'application/x-www-form-urlencoded'
            data = (json.dumps(body) if json_body else parse.urlencode(body)).encode()
        hdr.update(headers or {})
        try:
            with self.opener.open(request.Request(url, data=data, headers=hdr), timeout=timeout) as response:
                raw = response.read(1048577)
                final = response.url
        except error.HTTPError as exc:
            raise AGCError('E_AUTH_HTTP_' + str(exc.code)) from None
        except (error.URLError, TimeoutError, OSError):
            raise AGCError('E_AUTH_TRANSPORT') from None
        finally:
            self.cookies.save(ignore_discard=True, ignore_expires=True)
            os.chmod(self.cookies.filename, 0o600)
        if len(raw) > 1048576:
            raise AGCError('E_AUTH_RESPONSE_SIZE')
        if raw_text:
            return final, raw.decode('utf-8', errors='replace')
        try:
            return final, json.loads(raw)
        except (ValueError, UnicodeError):
            return final, None

    def poll(self, seconds):
        if (self.directory / 'console-session-exchange-state.json').is_file():
            if self.read('console-session-exchange-state.json').get('stage') == 'ready':
                return self.query()
        info = self.read('cas-page-info-private.json')
        qr = self.read('cas-qr-private.json')
        local = info['localInfo']
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            _, result = self.call(local['asyncURL'], {'qrToken': qr['qrToken']}, timeout=35)
            code = str((result or {}).get('resultCode'))
            if code == '0':
                self.save('cas-qr-confirmed-private.json', result)
                return self.complete(info, qr, result)
            if code == '103000201':
                raise AGCError('E_QR_EXPIRED')
            time.sleep(2)
        return {'stage': 'waiting_scan', 'complete': False}

    def complete(self, info, qr, result):
        if (self.directory / 'console-session-exchange-state.json').is_file():
            stage = self.read('console-session-exchange-state.json').get('stage')
            if stage == 'ready':
                return self.query()
            if stage == 'exchange_pending':
                raise AGCError('E_SESSION_EXCHANGE_UNCERTAIN')
        # The login page token can expire while a QR is displayed. Refresh its
        # metadata in the same independent cookie session before redeeming code.
        cas = self.read('cas-login-url-private.json')['url']
        query = {key: values[0] for key, values in parse.parse_qs(parse.urlsplit(cas).query, keep_blank_values=True).items()}
        query.update(pageName='login', interfaceName='login/getPageInfo',
                     urlParam=parse.urlsplit(cas).query, supportHarmonyTheme='false')
        _, fresh = self.call(info['localInfo']['localHttpsAjaxPath'] + '/ajaxHandler/login/getPageInfo?cVersion=' +
                             parse.quote(info['localInfo']['cookieVersion']), query)
        if str((fresh or {}).get('isSuccess')) != '1' or not fresh.get('pageToken'):
            raise AGCError('E_LOGIN_PAGE_REFRESH')
        self.save('cas-page-info-private.json', fresh)
        info = fresh
        local = info['localInfo']
        params = {key: local.get(key, '') for key in ('loginUrl', 'reqClientType', 'service', 'loginChannel', 'lang', 'clientID', 'state')}
        params.update({key: result[key] for key in ('userID', 'siteID', 'accountType', 'code', 'userAccount', 'opType') if key in result})
        params.update(appID='com.huawei.hwidweb', qrCode=qr.get('qrCode') or parse.parse_qs(parse.urlsplit(qr['content']).query).get('qRCode', [''])[0],
                      pageToken=info.get('pageToken', ''), pageTokenKey=info.get('pageTokenKey', ''))
        url = local['localHttpsAjaxPath'] + '/ajaxHandler/codeRemoteLogin?cVersion=' + parse.quote(local['cookieVersion'])
        _, completed = self.call(url, params)
        self.save('cas-login-completed-private.json', completed)
        if str((completed or {}).get('isSuccess')) != '1' or not completed.get('callbackURL'):
            return {'stage': 'official_login_action_required', 'errorCode': (completed or {}).get('errorCode'), 'complete': False}
        final, _ = self.call(completed['callbackURL'])
        self.save('oauth-callback-private.json', {'url': final})
        query = {key: values[0] for key, values in parse.parse_qs(parse.urlsplit(final).query).items()}
        code = query.get('authorization_code') or (query.get('code') if parse.urlsplit(final).path.endswith('handleAllianceLogin.html') else None)
        if not code:
            _, oauth = self.call('https://oauth-login.cloud.huawei.com/oauth2/ajax/login', query,
                headers={'interfaceVersion': 'v2', 'fromLoginAuth': 'false'})
            self.save('oauth-login-result-private.json', oauth)
            possible = (oauth or {}).get('code', '')
            if isinstance(possible, str) and possible.startswith(REDIRECT):
                final, _ = self.call(possible)
                query = {key: values[0] for key, values in parse.parse_qs(parse.urlsplit(final).query).items()}
                code = query.get('authorization_code') or query.get('code')
        if not code:
            return {'stage': 'official_oauth_action_required', 'complete': False}
        expected = self.read('independent-auth-start-private.json')['state']
        if query.get('state') != expected:
            raise AGCError('E_OAUTH_STATE')
        self.save('console-session-exchange-state.json', {'stage': 'exchange_pending'})
        date = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        _, session = self.call('https://svc-drcn.developer.huawei.com/codeserver/oauth2/v1/getAccessToken',
            {'authorizeCode': code, 'redirectUrl': REDIRECT}, json_body=True,
            headers={'X-HD-DATE': date, 'X-HD-SERIALNO': str(time.time_ns() % 10000000), 'Origin': 'https://developer.huawei.com'})
        self.save('console-session-private.json', session)
        if str((session or {}).get('returnCode')) != '0' or not session.get('csrfToken'):
            return {'stage': 'console_session_not_ready', 'returnCode': (session or {}).get('returnCode'), 'complete': False}
        self.save('console-session-exchange-state.json', {'stage': 'ready'})
        return self.query()

    def query(self):
        session = self.read('console-session-private.json')
        headers = {'X-HD-CSRF': session['csrfToken'], 'agcTeamId': self.team_id,
                   'Origin': 'https://developer.huawei.com', 'Referer': REDIRECT}
        url = 'https://agc-drcn.developer.huawei.com/agc/edge/apios/invokeService/AGCOpenGwOrchestration/GetProjectCredentialList'
        _, result = self.call(url, {'inputParameters': {'credentailType': 3, 'level': 0, 'originService': 4, 'projectID': self.project_id}}, headers, json_body=True)
        self.save('console-credential-list-private.json', result)
        nested = (result or {}).get('body', {}).get('getProjectCredentialListRsp', {})
        return {'stage': 'credential_list', 'ret': (result or {}).get('ret'),
                'resultCode': nested.get('resultCode'), 'accountCount': len(nested.get('subAccountInfoList', [])),
                'complete': (result or {}).get('ret', {}).get('code') == 0 and nested.get('resultCode') == 0}

