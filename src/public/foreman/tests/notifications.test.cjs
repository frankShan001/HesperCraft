'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { PushSender, createServiceJwt, appMessageId } = require('../src/notifications/push-sender');
const { NotificationOutbox } = require('../src/notifications/notification-outbox');
const { writePrivateJson } = require('../src/notifications/private-state-file');

const event = (id = 'task:12') => ({ id, token: 'A'.repeat(112), kind: 'task_succeeded',
  target: { kind: 'app', appId: 'app-1', taskId: 'task-1' } });

test('server appMessageId matches Courier local identifier', () => {
  assert.equal(appMessageId('task:12'), 'courier_51b2d1014a19652e');
  assert.equal(appMessageId('event:grant-1'), 'courier_4e9f815dacfbefba');
});

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'courier-push-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const accountPath = path.join(directory, 'service-account.json');
  const configPath = path.join(directory, 'push.json');
  const account = { project_id: '123456789', key_id: 'key-1', sub_account: 'service@example.invalid',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  await fs.writeFile(accountPath, JSON.stringify(account), { mode: 0o600 });
  const config = { version: 1, enabled: true, projectId: '123456789', serviceAccountPath: accountPath,
    category: 'MARKETING', entitlementConfirmed: true, testMessage: true };
  await fs.writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  return { directory, configPath, accountPath, account, config, publicKey };
}

test('service-account PS256 JWT has exact issuer, audience, lifetime and verifies', async t => {
  const f = await fixture(t);
  const jwt = createServiceJwt(f.account, 1700000000000);
  const [header, claims, signature] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { kid: 'key-1', typ: 'JWT', alg: 'PS256' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), {
    aud: 'https://oauth-login.cloud.huawei.com/oauth2/v3/token',
    iss: 'service@example.invalid', iat: 1700000000, exp: 1700003600
  });
  assert(crypto.verify('sha256', Buffer.from(header + '.' + claims),
    { key: f.publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
    Buffer.from(signature, 'base64url')));
});

test('sender is fail closed without config and never emits request', async t => {
  const f = await fixture(t);
  let requests = 0;
  const sender = new PushSender({ configPath: path.join(f.directory, 'missing.json'),
    fetchImpl: async () => { requests++; throw new Error('should not send'); } });
  assert.deepEqual(await sender.status(), { ready: false, code: 'E_PUSH_CONFIG_MISSING' });
  assert.deepEqual(await sender.send(event()), { disposition: 'blocked', code: 'E_PUSH_CONFIG_MISSING' });
  assert.equal(requests, 0);
});

test('sender rejects symlinked service-account key on Linux', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const link = path.join(f.directory, 'linked-account.json');
  await fs.symlink(f.accountPath, link);
  await fs.writeFile(f.configPath, JSON.stringify({ ...f.config, serviceAccountPath: link }), { mode: 0o600 });
  const sender = new PushSender({ configPath: f.configPath,
    fetchImpl: async () => { throw new Error('unexpected request'); } });
  assert.deepEqual(await sender.status(), { ready: false, code: 'E_PUSH_SERVICE_ACCOUNT' });
});

test('sender uses fixed v3 endpoint and only privacy-safe text; success requires business code', async t => {
  const f = await fixture(t);
  let request;
  const sender = new PushSender({ configPath: f.configPath, clock: () => 1700000000000,
    fetchImpl: async (url, options) => { request = { url, options }; return { status: 200,
      json: async () => ({ code: '80000000' }) }; } });
  assert.deepEqual(await sender.status(), { ready: true, code: 'PUSH_CONFIGURED_UNVERIFIED' });
  assert.deepEqual(await sender.send(event()), { disposition: 'accepted', code: 'PUSH_ACCEPTED' });
  assert.equal(request.url, 'https://push-api.cloud.huawei.com/v3/123456789/messages:send');
  assert.equal(request.options.headers['push-type'], '0');
  assert.match(request.options.headers.Authorization, /^Bearer [^.]+\.[^.]+\.[^.]+$/);
  const body = JSON.parse(request.options.body);
  assert.deepEqual(body.target.token, ['A'.repeat(112)]);
  assert.equal(body.payload.notification.title, '应用已安装');
  assert.deepEqual(body.payload.notification.clickAction.data,
    { courierTargetKind: 'app', courierNoticeId: 'task:12', courierTaskId: 'task-1', courierAppId: 'app-1' });
  assert(!request.options.body.includes('private requirement'));
});

test('outbox persists before send, deduplicates exact event ID and retries transient result once due', async t => {
  const f = await fixture(t);
  let now = 1000;
  const sent = [];
  const sender = { send: async item => { sent.push(item.id); return sent.length === 1 ?
    { disposition: 'retry', code: 'E_PUSH_TRANSIENT' } : { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
  const filePath = path.join(f.directory, 'state', 'push-outbox.json');
  const first = new NotificationOutbox({ filePath, sender, clock: () => now });
  assert.deepEqual(await first.enqueue(event()), { accepted: true, code: 'PUSH_QUEUED' });
  assert.deepEqual(await first.enqueue(event()), { accepted: false, code: 'PUSH_DUPLICATE' });
  assert.deepEqual(await first.drain(), { processed: 1, code: 'E_PUSH_TRANSIENT' });
  assert.equal((await first.status()).pending, 1);
  const reopened = new NotificationOutbox({ filePath, sender, clock: () => now });
  assert.equal((await reopened.drain()).processed, 0);
  now += 60000;
  assert.deepEqual(await reopened.drain(), { processed: 1, code: 'PUSH_ACCEPTED' });
  assert.equal((await reopened.status()).pending, 0);
  assert.deepEqual(await reopened.enqueue(event('task:12')), { accepted: false, code: 'PUSH_DUPLICATE' });
  assert.deepEqual(sent, ['task:12', 'task:12']);
});

test('permanent rejection is not retried and blocked configuration does not consume attempts', async t => {
  const f = await fixture(t);
  let mode = 'blocked';
  let calls = 0;
  const sender = { send: async () => { calls++; return { disposition: mode,
    code: mode === 'blocked' ? 'E_PUSH_CONFIG_MISSING' : 'E_PUSH_TOKEN_INVALID' }; } };
  const outbox = new NotificationOutbox({ filePath: path.join(f.directory, 'push-outbox.json'), sender });
  await outbox.enqueue(event());
  assert.equal((await outbox.drain()).processed, 1);
  assert.equal((await outbox.status()).pending, 1);
  mode = 'permanent';
  assert.equal((await outbox.drain()).processed, 1);
  assert.equal((await outbox.status()).dead, 1);
  assert.equal((await outbox.drain()).processed, 0);
  assert.equal(calls, 2);
});

test('outbox exact sent ranges survive recent-ID trimming without suppressing lower new seq', async t => {
  const f = await fixture(t);
  const filePath = path.join(f.directory, 'range-outbox.json');
  const sender = { send: async () => ({ disposition: 'accepted', code: 'PUSH_ACCEPTED' }) };
  const first = new NotificationOutbox({ filePath, sender });
  await first.enqueue(event('task:1'));
  await first.drain();
  await first.load();
  first.state.sentIds = Array.from({ length: 4096 }, (_, index) => `task:${index + 10}`);
  await first.save();
  const reopened = new NotificationOutbox({ filePath, sender });
  assert.equal((await reopened.enqueue(event('task:1'))).code, 'PUSH_DUPLICATE');
  assert.equal((await reopened.enqueue(event('task:5000'))).code, 'PUSH_QUEUED');
  assert.equal((await reopened.enqueue(event('task:4999'))).code, 'PUSH_QUEUED');
  assert.equal((await reopened.status()).pending, 2);
});

test('transient take persistence failure remains retryable in the same process', async t => {
  const f = await fixture(t);
  let sends = 0;
  const outbox = new NotificationOutbox({ filePath: path.join(f.directory, 'take-retry.json'),
    sender: { send: async () => { sends++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } } });
  await outbox.enqueue(event());
  const save = outbox.save.bind(outbox);
  let failOnce = true;
  outbox.save = async () => {
    if (failOnce) { failOnce = false; throw new Error('E_PUSH_OUTBOX_WRITE'); }
    return save();
  };
  await assert.rejects(outbox.drain(), /E_PUSH_OUTBOX_WRITE/);
  assert.equal(sends, 0);
  assert.deepEqual(await outbox.drain(), { processed: 1, code: 'PUSH_ACCEPTED' });
  assert.equal(sends, 1);
});

test('private state rejects symlink, hardlink and broad Linux permissions',
  { skip: process.platform === 'win32' }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'courier-private-state-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const source = path.join(directory, 'source.json');
    await fs.writeFile(source, JSON.stringify({ version: 2, taskHighWaterSeq: 0,
      sentIds: [], sentTaskSeqRanges: [], items: [] }), { mode: 0o600 });
    const filePath = path.join(directory, 'outbox.json');
    const sender = { send: async () => ({ disposition: 'accepted', code: 'PUSH_ACCEPTED' }) };
    for (const kind of ['symlink', 'hardlink', 'permissions']) {
      if (kind === 'symlink') await fs.symlink(source, filePath);
      else if (kind === 'hardlink') await fs.link(source, filePath);
      else {
        await fs.writeFile(filePath, await fs.readFile(source), { mode: 0o600 });
        await fs.chmod(filePath, 0o644);
      }
      const outbox = new NotificationOutbox({ filePath, sender });
      await assert.rejects(outbox.status(), { message: 'E_PUSH_OUTBOX_READ' });
      await fs.rm(filePath);
    }
  });

test('private write syncs file and directory and exposes post-rename uncertainty',
  { skip: process.platform === 'win32' }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'courier-private-sync-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const filePath = path.join(directory, 'state.json');
    const originalOpen = fs.open;
    let fileSyncs = 0, directorySyncs = 0, failDirectoryOnce = false;
    fs.open = async (...args) => {
      const handle = await originalOpen(...args);
      const originalSync = handle.sync.bind(handle);
      if (String(args[0]).startsWith(filePath + '.tmp-')) handle.sync = async () => {
        fileSyncs++; return originalSync();
      };
      if (args[0] === directory) handle.sync = async () => {
        directorySyncs++;
        if (failDirectoryOnce) { failDirectoryOnce = false; throw new Error('injected sync failure'); }
        return originalSync();
      };
      return handle;
    };
    try {
      await writePrivateJson(filePath, { version: 1 }, 1024, 'E_PUSH_TEST_WRITE');
      assert.equal(fileSyncs, 1);
      assert.equal(directorySyncs, 1);
      failDirectoryOnce = true;
      await assert.rejects(writePrivateJson(filePath, { version: 2 }, 1024,
        'E_PUSH_TEST_WRITE'), error => error.code === 'E_PUSH_TEST_WRITE' && error.committed === true);
      assert.equal(fileSyncs, 2);
      assert.equal(directorySyncs, 2);
      assert.deepEqual(JSON.parse(await fs.readFile(filePath, 'utf8')), { version: 2 });
    } finally { fs.open = originalOpen; }
  });

test('outbox directory sync uncertainty stops sends until a fresh load',
  { skip: process.platform === 'win32' }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'courier-outbox-sync-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    let sent = 0;
    const filePath = path.join(directory, 'outbox.json');
    const sender = { send: async () => { sent++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } };
    const outbox = new NotificationOutbox({ filePath, sender });
    const originalOpen = fs.open;
    let failed = false;
    fs.open = async (...args) => {
      const handle = await originalOpen(...args);
      if (args[0] === directory && !failed)
        handle.sync = async () => { failed = true; throw new Error('injected directory sync failure'); };
      return handle;
    };
    try { assert.equal((await outbox.enqueue(event())).code, 'E_PUSH_OUTBOX_WRITE'); }
    finally { fs.open = originalOpen; }
    assert.equal(failed, true);
    assert.equal(outbox.writeUncertain, true);
    assert.equal((await outbox.drain()).code, 'E_PUSH_OUTBOX_WRITE');
    assert.equal(sent, 0);
    const reopened = new NotificationOutbox({ filePath, sender });
    assert.equal((await reopened.status()).pending, 1);
  });

test('pre-rename file sync failure leaves outbox retryable',
  { skip: process.platform === 'win32' }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'courier-outbox-retry-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    let sent = 0;
    const filePath = path.join(directory, 'outbox.json');
    const outbox = new NotificationOutbox({ filePath,
      sender: { send: async () => { sent++; return { disposition: 'accepted', code: 'PUSH_ACCEPTED' }; } } });
    const originalOpen = fs.open;
    let failed = false;
    fs.open = async (...args) => {
      const handle = await originalOpen(...args);
      if (String(args[0]).startsWith(filePath + '.tmp-') && !failed)
        handle.sync = async () => { failed = true; throw new Error('injected file sync failure'); };
      return handle;
    };
    try { assert.equal((await outbox.enqueue(event())).code, 'E_PUSH_OUTBOX_WRITE'); }
    finally { fs.open = originalOpen; }
    assert.equal(failed, true);
    assert.equal(outbox.writeUncertain, false);
    await assert.rejects(fs.stat(filePath), { code: 'ENOENT' });
    assert.deepEqual(await outbox.enqueue(event()), { accepted: true, code: 'PUSH_QUEUED' });
    assert.equal((await outbox.drain()).processed, 1);
    assert.equal(sent, 1);
  });
