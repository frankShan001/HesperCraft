const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Registry } = require('../src/auth');

function hash(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function temporaryRegistry(t, state) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-auth-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'relay-state.json');
  fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
  return new Registry(file);
}

function stateFixture(invitation) {
  return {
    version: 2,
    credentials: [],
    invitations: [invitation],
    proxy: { ownerId: 'owner-1', deviceId: 'device-1' },
  };
}

function invitation(code, overrides = {}) {
  return {
    codeHash: hash(code),
    ownerId: 'owner-1',
    deviceId: 'device-1',
    role: 'courier',
    expiresAt: Date.now() + 60_000,
    used: false,
    ...overrides,
  };
}

test('pair rejects an otherwise-valid invitation scoped to a different device', t => {
  const code = crypto.randomBytes(18).toString('base64url');
  const registry = temporaryRegistry(t, stateFixture(invitation(code, {
    ownerId: 'owner-2',
    deviceId: 'device-2',
  })));

  let accepted = false;
  try {
    registry.pair({ version: 2, code });
    accepted = true;
  } catch (error) {
    assert.equal(error.code, 'E_PAIR_CODE');
  }
  assert.equal(accepted, false, 'a pair code must not mint credentials outside the configured proxy scope');
});

test('a revoked pairing code stays unusable until an explicit fresh invitation', t => {
  const revokedCode = crypto.randomBytes(18).toString('base64url');
  const registry = temporaryRegistry(t, stateFixture(invitation(revokedCode, { used: true })));
  assert.throws(() => registry.pair({ version: 2, code: revokedCode }), error => error.code === 'E_PAIR_CODE');

  const freshCode = crypto.randomBytes(18).toString('base64url');
  const state = registry.read();
  state.invitations.push(invitation(freshCode));
  fs.writeFileSync(registry.file, JSON.stringify(state), { mode: 0o600 });
  const credential = registry.pair({ version: 2, code: freshCode });
  assert.equal(credential.ownerId, state.proxy.ownerId);
  assert.equal(credential.deviceId, state.proxy.deviceId);
  assert.equal(credential.role, 'courier');
});

test('pairing respects the state lock and atomically replaces private state', t => {
  const code = crypto.randomBytes(18).toString('base64url');
  const registry = temporaryRegistry(t, stateFixture(invitation(code)));
  const original = fs.readFileSync(registry.file);
  fs.writeFileSync(registry.file + '.lock', 'held', { mode: 0o600 });
  assert.throws(() => registry.pair({ version: 2, code }), { code: 'E_PAIRING_BUSY' });
  assert.deepEqual(fs.readFileSync(registry.file), original);
  fs.unlinkSync(registry.file + '.lock');
  const credential = registry.pair({ version: 2, code });
  assert.equal(registry.authenticate({ version: 2, credentialId: credential.credentialId, token: credential.token }).role, 'courier');
  assert.equal(registry.read().invitations[0].used, true);
  assert.equal(fs.existsSync(registry.file + '.lock'), false);
  assert.equal(fs.readdirSync(path.dirname(registry.file)).some(name => name.endsWith('.tmp')), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(registry.file).mode & 0o077, 0);
});
