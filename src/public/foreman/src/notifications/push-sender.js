'use strict';

const fs = require('node:fs/promises');
const fsConstants = require('node:fs').constants;
const path = require('node:path');
const crypto = require('node:crypto');

const AUDIENCE = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token';
const PUSH_HOST = 'https://push-api.cloud.huawei.com';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function publicError(code, disposition = 'blocked') { return { disposition, code }; }

function privateMode(stat) {
  return process.platform === 'win32' || (stat.mode & 0o077) === 0;
}

function validTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.kind === 'session') return typeof target.sessionId === 'string' && ID.test(target.sessionId);
  if (target.kind === 'task') return typeof target.taskId === 'string' && ID.test(target.taskId);
  if (target.kind === 'app') return typeof target.appId === 'string' && ID.test(target.appId) &&
    (target.taskId === undefined || (typeof target.taskId === 'string' && ID.test(target.taskId)));
  return target.kind === 'settings' && typeof target.section === 'string' && ID.test(target.section);
}

function contentFor(kind) {
  const content = {
    chat_reply: ['收到新回复', '有一条新回复，打开任务记录查看。'],
    task_succeeded: ['应用已安装', '设备验证已完成，打开长庚开物查看详情。'],
    artifact_ready: ['应用构建和签名已完成', '正在交付手机；请保持长庚开物连接，安装结果以任务状态为准。'],
    task_failed: ['应用任务未完成', '请打开长庚开物查看原因和下一步。'],
    task_device_waiting: ['任务等待手机连接', '请打开长庚开物并连接工作室，随后查看任务的继续方式。'],
    task_action_required: ['任务需要处理', '请打开长庚开物查看原因和下一步。'],
    task_interrupted: ['应用任务已中断', '请打开长庚开物查看恢复方式。'],
    task_cancelled: ['应用任务已取消', '打开长庚开物查看任务记录。'],
    chat_failed: ['聊天回复暂未完成', '请打开长庚开物查看原因和下一步。'],
    chat_interrupted: ['会话处理已中断', '请打开长庚开物查看恢复方式。'],
    chat_cancelled: ['聊天请求已取消', '打开长庚开物查看任务记录。'],
    authorization_required: ['授权需要处理', '请打开长庚开物查看授权状态和下一步。'],
    authorization_expiring: ['授权即将到期', '请打开长庚开物检查并续领授权。'],
    connection_attention: ['工作室连接需要检查', '请打开长庚开物检查连接状态。']
  };
  return Object.hasOwn(content, kind) ? content[kind] : undefined;
}

function validPushEvent(event) {
  return event && typeof event.id === 'string' && ID.test(event.id) &&
    typeof event.token === 'string' && event.token.length >= 40 && event.token.length <= 512 &&
    /^[\x21-\x7e]+$/.test(event.token) && !!contentFor(event.kind) && validTarget(event.target);
}

function appMessageId(id) {
  let first = 2166136261;
  let second = 2166136261 ^ 0x9e3779b9;
  for (let index = 0; index < id.length; index++) {
    const value = id.charCodeAt(index);
    first = Math.imul(first ^ value, 16777619);
    second = Math.imul(second ^ value, 16777619);
  }
  return 'courier_' + ('00000000' + (first >>> 0).toString(16)).slice(-8) +
    ('00000000' + (second >>> 0).toString(16)).slice(-8);
}

function createServiceJwt(serviceAccount, now = Date.now()) {
  const header = { kid: serviceAccount.key_id, typ: 'JWT', alg: 'PS256' };
  const iat = Math.floor(now / 1000);
  const payload = { aud: AUDIENCE, iss: serviceAccount.sub_account, iat, exp: iat + 3600 };
  const encoded = [header, payload].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  const signature = crypto.sign('sha256', Buffer.from(encoded), {
    key: serviceAccount.private_key,
    padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
    saltLength: 32
  });
  return encoded + '.' + signature.toString('base64url');
}

async function readSmallPrivateJson(filePath, maxBytes) {
  const before = await fs.lstat(filePath);
  if (!before.isFile() || before.size > maxBytes || !privateMode(before)) throw new Error('private file invalid');
  const handle = await fs.open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > maxBytes || !privateMode(opened) ||
        opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('private file changed');
    const content = await handle.readFile('utf8');
    if (Buffer.byteLength(content, 'utf8') > maxBytes) throw new Error('private file grew');
    return JSON.parse(content);
  } finally { await handle.close(); }
}

class PushSender {
  constructor({ configPath, fetchImpl = globalThis.fetch, clock = () => Date.now(), timeoutMs = 8000 } = {}) {
    if (configPath !== undefined && (typeof configPath !== 'string' || !path.isAbsolute(configPath)))
      throw new Error('E_PUSH_CONFIG_PATH');
    this.configPath = configPath || null;
    this.fetchImpl = fetchImpl;
    this.clock = clock;
    this.timeoutMs = Math.min(15000, Math.max(1000, timeoutMs));
  }

  async load() {
    if (!this.configPath) return { code: 'E_PUSH_CONFIG_MISSING' };
    let config;
    try { config = await readSmallPrivateJson(this.configPath, 8192); }
    catch (error) { return { code: error?.code === 'ENOENT' ? 'E_PUSH_CONFIG_MISSING' : 'E_PUSH_CONFIG_INVALID' }; }
    if (config?.version !== 1 || config.enabled !== true) return { code: 'E_PUSH_DISABLED' };
    if (!/^[0-9]{4,32}$/.test(config.projectId || '') || !path.isAbsolute(config.serviceAccountPath || '') ||
        !/^[A-Z_]{2,40}$/.test(config.category || '') || config.entitlementConfirmed !== true ||
        typeof config.testMessage !== 'boolean') return { code: 'E_PUSH_CONFIG_INVALID' };
    let account;
    try { account = await readSmallPrivateJson(config.serviceAccountPath, 32768); }
    catch { return { code: 'E_PUSH_SERVICE_ACCOUNT' }; }
    if (account.project_id !== config.projectId || !ID.test(account.key_id || '') ||
        typeof account.sub_account !== 'string' || !account.sub_account ||
        typeof account.private_key !== 'string') return { code: 'E_PUSH_SERVICE_ACCOUNT' };
    account.private_key = account.private_key.replace(/\\n/g, '\n');
    try {
      if (crypto.createPrivateKey(account.private_key).asymmetricKeyType !== 'rsa')
        return { code: 'E_PUSH_SERVICE_ACCOUNT' };
    } catch { return { code: 'E_PUSH_SERVICE_ACCOUNT' }; }
    return { code: 'PUSH_CONFIGURED_UNVERIFIED', config, account };
  }

  async status() {
    const loaded = await this.load();
    return { ready: !!loaded.config, code: loaded.code };
  }

  async send(event) {
    if (!validPushEvent(event))
      return publicError('E_PUSH_EVENT', 'permanent');
    const loaded = await this.load();
    if (!loaded.config) return publicError(loaded.code);
    const [title, body] = contentFor(event.kind);
    const params = { courierTargetKind: event.target.kind, courierNoticeId: event.id };
    if (event.target.sessionId) params.courierSessionId = event.target.sessionId;
    if (event.target.taskId) params.courierTaskId = event.target.taskId;
    if (event.target.appId) params.courierAppId = event.target.appId;
    if (event.target.section) params.courierSettingsSection = event.target.section;
    const payload = {
      payload: { notification: { category: loaded.config.category, title, body,
        appMessageId: appMessageId(event.id), clickAction: { actionType: 0, data: params } } },
      target: { token: [event.token] },
      pushOptions: { testMessage: loaded.config.testMessage }
    };
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > 4096)
      return publicError('E_PUSH_PAYLOAD', 'permanent');
    let jwt;
    try { jwt = createServiceJwt(loaded.account, this.clock()); }
    catch { return publicError('E_PUSH_SIGNING'); }
    let response;
    try {
      response = await this.fetchImpl(`${PUSH_HOST}/v3/${loaded.config.projectId}/messages:send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}`, 'push-type': '0' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch { return publicError('E_PUSH_TRANSPORT', 'retry'); }
    if ([429, 500, 502, 503, 504].includes(response.status)) return publicError('E_PUSH_TRANSIENT', 'retry');
    if (response.status !== 200) return publicError('E_PUSH_HTTP', 'permanent');
    let result;
    try { result = await response.json(); }
    catch { return publicError('E_PUSH_RESPONSE', 'permanent'); }
    if (result?.code === '80000000') return { disposition: 'accepted', code: 'PUSH_ACCEPTED' };
    if (result?.code === '81000001' || result?.code === '80300029')
      return publicError('E_PUSH_TRANSIENT', 'retry');
    if (result?.code === '80300002' || result?.code === '80200001' || result?.code === '80200005')
      return publicError('E_PUSH_AUTH_OR_RIGHTS', 'permanent');
    if (result?.code === '80300007') return publicError('E_PUSH_TOKEN_INVALID', 'permanent');
    return publicError('E_PUSH_REJECTED', 'permanent');
  }
}

module.exports = { PushSender, createServiceJwt, appMessageId, validPushEvent };
