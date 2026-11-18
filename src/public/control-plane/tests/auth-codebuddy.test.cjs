'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../src/auth-codebuddy.cjs');

test('account login uses the CLI local account route and bearer authentication', () => {
  const request = auth.accountRequest('login', 'x'.repeat(32));
  assert.equal(request.method, 'POST');
  assert.equal(request.path, '/api/v1/auth/account/login');
  assert.deepEqual(JSON.parse(request.body), { method: 'internal' });
  assert.equal(request.headers['X-CodeBuddy-Request'], '1');
  assert.equal(request.headers.Authorization, `Bearer ${'x'.repeat(32)}`);
  assert.equal(auth.accountRequest('status', 'x'.repeat(32)).path,
    '/api/v1/auth/account/status');
});

test('authorization URL is restricted to the official China endpoint', () => {
  const safe = 'https://copilot.tencent.com/login?state=opaque';
  assert.deepEqual(auth.parseLoginResponse({ data: { success: true, authUrl: safe } }),
    { state: 'awaiting_user', authUrl: safe });
  for (const bad of [
    'http://copilot.tencent.com/login',
    'https://copilot.tencent.com.evil.test/login',
    'https://evil.test/login',
    'https://user@copilot.tencent.com/login',
    'https://copilot.tencent.com:8443/login',
    'https://copilot.tencent.com/login#token'
  ]) assert.throws(() => auth.parseAuthUrl(bad), { code: 'E_AUTH_URL_ORIGIN' });
});

test('account status reveals no account identity or raw error', () => {
  assert.deepEqual(auth.parseStatusResponse({ data: {
    authenticated: true, account: { userId: 'private' }
  } }), { state: 'authenticated' });
  assert.deepEqual(auth.parseStatusResponse({ data: {
    authenticated: false, loginError: 'private service response'
  } }), { state: 'failed', code: 'E_AUTH_LOGIN_FAILED' });
  assert.deepEqual(auth.parseStatusResponse({ data: {
    authenticated: false, loginPending: true
  } }), { state: 'pending' });
});

test('malformed gateway responses fail closed', () => {
  assert.throws(() => auth.parseLoginResponse('{bad'), { code: 'E_AUTH_RESPONSE_JSON' });
  assert.throws(() => auth.parseLoginResponse({ data: { success: false } }),
    { code: 'E_AUTH_START_FAILED' });
  assert.throws(() => auth.parseStatusResponse({ data: { authenticated: 'yes' } }),
    { code: 'E_AUTH_RESPONSE' });
});
