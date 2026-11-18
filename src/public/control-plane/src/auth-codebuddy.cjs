'use strict';

// CodeBuddy Code 2.179.3 local Gateway account endpoints. These are separate
// from /api/v1/auth/login, which authenticates to the Gateway itself.
const AUTH_TIMEOUT_MS = 300_000;
const LOGIN_PATH = '/api/v1/auth/account/login';
const STATUS_PATH = '/api/v1/auth/account/status';
const AUTH_HOSTS = new Set(['copilot.tencent.com']);

function authError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function parseEnvelope(input) {
  let value = input;
  if (typeof value === 'string') {
    if (value.length > 16_384) throw authError('E_AUTH_RESPONSE_SIZE');
    try { value = JSON.parse(value); } catch { throw authError('E_AUTH_RESPONSE_JSON'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw authError('E_AUTH_RESPONSE');
  if (value.error) throw authError('E_AUTH_GATEWAY');
  const data = value.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw authError('E_AUTH_RESPONSE');
  return data;
}

function parseAuthUrl(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 4096) throw authError('E_AUTH_URL');
  let url;
  try { url = new URL(value); } catch { throw authError('E_AUTH_URL'); }
  if (url.protocol !== 'https:' || !AUTH_HOSTS.has(url.hostname.toLowerCase()) ||
      url.port || url.username || url.password || url.hash) throw authError('E_AUTH_URL_ORIGIN');
  return url.toString();
}

function parseLoginResponse(input) {
  const data = parseEnvelope(input);
  if (data.success !== true) throw authError('E_AUTH_START_FAILED');
  // The CLI may still be fetching state. Caller can poll account/status and
  // retry a bounded local login-response check; never synthesize a URL.
  if (data.authUrl == null) return { state: 'waiting_for_url' };
  return { state: 'awaiting_user', authUrl: parseAuthUrl(data.authUrl) };
}

function parseStatusResponse(input) {
  const data = parseEnvelope(input);
  if (data.authenticated === true) return { state: 'authenticated' };
  if (data.authenticated !== false) throw authError('E_AUTH_RESPONSE');
  if (data.unavailable === true) return { state: 'unavailable' };
  if (data.loginPending === true) return { state: 'pending' };
  if (data.loginError) return { state: 'failed', code: 'E_AUTH_LOGIN_FAILED' };
  return { state: 'not_authenticated' };
}

function accountRequest(method, password) {
  if (method !== 'login' && method !== 'status') throw authError('E_AUTH_OPERATION');
  if (typeof password !== 'string' || password.length < 24 || password.length > 512) throw authError('E_AUTH_GATEWAY_PASSWORD');
  return {
    method: method === 'login' ? 'POST' : 'GET',
    path: method === 'login' ? LOGIN_PATH : STATUS_PATH,
    headers: {
      'X-CodeBuddy-Request': '1',
      Authorization: `Bearer ${password}`,
      ...(method === 'login' ? { 'Content-Type': 'application/json' } : {})
    },
    ...(method === 'login' ? { body: JSON.stringify({ method: 'internal' }) } : {})
  };
}

module.exports = { AUTH_TIMEOUT_MS, LOGIN_PATH, STATUS_PATH, accountRequest,
  parseAuthUrl, parseLoginResponse, parseStatusResponse };
