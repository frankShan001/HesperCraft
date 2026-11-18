#!/usr/bin/env python3
"""External HTTPS/API acceptance for an explicitly authorized disposable node.

The owner token is read from stdin, never from argv or written to the receipt.
No AI authorization, model invocation, signing, device enrollment or install occurs
unless an operator explicitly selects CLI installation below.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
import uuid

TOOLS = ('gemini', 'codex', 'claude', 'qwen', 'codebuddy', 'codearts', 'deepseek_harness')


def verify(origin, token, selected=(), deadline=420, expect_installed=()):
    parsed = urlsplit(origin)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.port != 9443 or
            parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment):
        raise ValueError('E_PRIVATE_ORIGIN')
    if not re.fullmatch(r'[A-Za-z0-9_-]{40,}', token):
        raise ValueError('E_OWNER_TOKEN')
    state = {}
    checks = []
    base = origin + '/console/api/v1'

    def request(route, method='GET', body=None, *, anonymous=False, mobile=False, extra=None, raw=False):
        headers = {'Accept': 'application/json'}
        if method != 'GET':
            headers.update({'Origin': origin, 'Content-Type': 'application/json'})
        if not anonymous and state.get('sessionToken'):
            headers['X-Node-Session'] = state['sessionToken']
            if method != 'GET':
                headers['X-CSRF-Token'] = state['csrf']
        headers.update(extra or {})
        endpoint = ('https://' + parsed.hostname + '/console/api/v1') if mobile else base
        req = Request(endpoint + route, method=method, headers=headers,
                      data=None if body is None else json.dumps(body).encode())
        try:
            with urlopen(req, timeout=40) as response:
                code, data = response.status, response.read(1024 * 1024 + 1)
        except HTTPError as error:
            code, data = error.code, error.read(1024 * 1024 + 1)
        if len(data) > 1024 * 1024:
            raise ValueError('E_RESPONSE_LIMIT')
        if raw:
            return code, data
        try:
            value = json.loads(data)
        except ValueError:
            value = {}
        return code, value

    def check(name, condition, **safe_details):
        item = {'check': name, 'passed': bool(condition), **safe_details}
        checks.append(item)
        print(json.dumps(item, ensure_ascii=False), flush=True)
        return bool(condition)

    code, _ = request('/session', 'POST', {'token': token}, anonymous=True, mobile=True)
    check('mobile_ingress_refuses_owner_login', code == 404, http=code)
    code, value = request('/session', 'POST', {'token': token}, anonymous=True)
    if not check('private_login', code == 200 and bool(value.get('sessionToken')) and bool(value.get('csrf')), http=code):
        return {'ok': False, 'checks': checks}
    state.update(value)
    try:
        code, value = request('/health')
        check('management_health', code == 200 and value.get('status') == 'ok')
        code, value = request('/status')
        check('core_services_active', code == 200 and value.get('foreman') == 'active' and value.get('relay') == 'active',
              foreman=value.get('foreman'), relay=value.get('relay'))
        code, value = request('/tools')
        tools = value.get('tools', [])
        check('multiple_agent_choices', code == 200 and len(tools) >= 21 and all(any(x.get('id') == tool for x in tools) for tool in TOOLS),
              count=len(tools))
        code, descriptor = request('/onboarding/descriptor', anonymous=True, mobile=True, raw=True)
        check('public_descriptor', code == 200, sha256=hashlib.sha256(descriptor).hexdigest() if code == 200 else None)
        for tool in selected:
            code, value = request('/tools/plan', 'POST', {'toolId': tool})
            plan = value
            if not check(tool + '_plan', code == 200 and plan.get('toolId') == tool, http=code,
                         offline=plan.get('offline'), version=plan.get('version')):
                continue
            code, value = request('/tools/install', 'POST', {'planId': plan.get('planId')},
                                  extra={'Idempotency-Key': str(uuid.uuid4())})
            job = value.get('job', {})
            if code != 202 or not re.fullmatch(r'[a-f0-9-]{36}', job.get('id', '')):
                check(tool + '_install', False, http=code)
                continue
            until = time.monotonic() + deadline
            while job.get('state') in ('queued', 'running') and time.monotonic() < until:
                time.sleep(2)
                code, value = request('/jobs/' + job['id'])
                job = value.get('job', job)
            error = job.get('error')
            error_code = error.get('code') if isinstance(error, dict) else None
            check(tool + '_install', job.get('state') == 'succeeded', state=job.get('state'),
                  code=error_code if isinstance(error_code, str) and re.fullmatch(r'E_[A-Z0-9_]+', error_code) else None)
        code, value = request('/tools')
        by_id = {x.get('id'): x for x in value.get('tools', [])}
        for tool in tuple(dict.fromkeys([*selected, *expect_installed])):
            item = by_id.get(tool, {})
            version=item.get('nodeVersion')
            check(tool + '_installed_version', code == 200 and item.get('nodeInstalled') is True and item.get('nodeVersionVerified') is True
                  and isinstance(version,str) and bool(re.fullmatch(r'\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?',version)),
                  installed=item.get('nodeInstalled'), version=version)
            check(tool + '_not_claimed_ready', item.get('readiness') == 'not_ready', readiness=item.get('readiness'))
            if tool == 'codearts':
                check('codearts_execution_not_enabled', item.get('executionAdapter') is False, executionAdapter=item.get('executionAdapter'))
        code, value = request('/setup')
        check('no_account_or_model_readiness_invented', code == 200 and isinstance(value.get('state'),str) and value['state'] != 'ready', state=value.get('state'))
    finally:
        request('/session', 'DELETE')
        state.clear()
    return {'ok': all(x['passed'] for x in checks), 'checks': checks,
            'aiModelCalled': False, 'phoneModified': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--install-tools', nargs='*', choices=TOOLS, default=[])
    parser.add_argument('--expect-installed', nargs='*', choices=TOOLS, default=[])
    parser.add_argument('--ack-disposable-test-node', action='store_true')
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    if args.install_tools and not args.ack_disposable_test_node:
        parser.error('Installing CLIs requires --ack-disposable-test-node')
    token = sys.stdin.read(1024).strip()
    try:
        result = verify(args.origin, token, args.install_tools, expect_installed=args.expect_installed)
    except (ValueError, OSError, URLError):
        result = {'ok': False, 'code': 'E_LIVE_VERIFICATION', 'aiModelCalled': False}
    token = ''
    Path(args.output).write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    print(json.dumps({'ok': result['ok'], 'output': str(Path(args.output).absolute())}))
    return 0 if result['ok'] else 1


if __name__ == '__main__':
    sys.exit(main())
