'use strict';
const fs = require('node:fs');
const path = require('node:path');
const REPO = path.resolve(__dirname, '../../../..');
const LOCAL = path.join(REPO, 'local');
const HASH = /^[a-f0-9]{64}$/;
const BUNDLE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const fail = code => Object.assign(new Error(code), {code});

// These are operator-configured paths. Never accept a path from a workspace request.
function localPath(value) {
  const target = path.resolve(REPO, value);
  if (!target.startsWith(LOCAL + path.sep)) throw fail('E_UPDATE_STATE');
  let part = REPO;
  for (const segment of path.relative(REPO, target).split(path.sep)) {
    part = path.join(part, segment);
    try {
      const entry = fs.lstatSync(part);
      if (entry.isSymbolicLink() || (part === target && !entry.isFile()) ||
          (part !== target && !entry.isDirectory())) throw fail('E_UPDATE_STATE');
    } catch (error) {
      if (error.code === 'ENOENT') break;
      throw fail('E_UPDATE_STATE');
    }
  }
  return target;
}
function readJson(file) {
  let bytes;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw fail('E_UPDATE_STATE');
    bytes = fs.readFileSync(file);
    if (bytes.length > 1024 * 1024) throw fail('E_UPDATE_STATE');
    return JSON.parse(bytes.toString('utf8'));
  } catch { throw fail('E_UPDATE_STATE'); }
}
function exists(file) {
  try { fs.lstatSync(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw fail('E_UPDATE_STATE'); }
}

function createDeviceGate({store, profile, env = process.env, wake = () => {}}) {
  const manifest = localPath(env.COURIER_UPDATE_MANIFEST || 'local/config/courier-update.json');
  const originalReceipt = localPath(env.COURIER_UPDATE_RECEIPT || 'local/state/courier-update-receipt.json');
  function receiptPath(){const physical=require('./device-context').current();if(!physical||physical===profile.deviceId)return originalReceipt;
    const key=require('node:crypto').createHash('sha256').update(physical).digest('hex');
    const receipt=localPath(path.join(path.dirname(originalReceipt),'devices',key,path.basename(originalReceipt)));fs.mkdirSync(path.dirname(receipt),{recursive:true,mode:0o700});return receipt;}
  let inFlight = false;
  let onWake = wake;
  const tasks = () => store.list(profile.ownerId, profile.deviceId);
  const deviceTask = task => ['create','improve','external_install','workspace_install'].includes(task.kind);
  function phase() {
    const receipt=receiptPath(),state=localPath(receipt+'.state'),lock=localPath(receipt+'.lock');
    for (const file of [manifest,receipt,state,lock]) localPath(file);
    // The Python bridge can write a receipt before its state transition. Treat
    // every incomplete or inconsistent pair as uncertain.
    if (exists(lock)) return 'pending';
    const hasState = exists(state), hasReceipt = exists(receipt);
    if (!exists(manifest)) {
      if (hasState || hasReceipt) throw fail('E_UPDATE_STATE');
      return 'available';
    }
    const m = readJson(manifest);
    if (!m || typeof m !== 'object' || !HASH.test(m.sha256 || '') ||
        typeof m.bundleName !== 'string' || m.bundleName.length > 255 || !BUNDLE.test(m.bundleName) ||
        typeof m.version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(m.version) ||
        !Number.isSafeInteger(m.versionCode) || m.versionCode < 1) throw fail('E_UPDATE_STATE');
    if (!hasState) {
      if (hasReceipt) throw fail('E_UPDATE_STATE');
      return 'available';
    }
    const s = readJson(state);
    if (!s || typeof s !== 'object' || !HASH.test(s.sha256 || '') || s.sha256 !== m.sha256 || s.bundleName !== m.bundleName ||
        !['available','dispatching','dispatched','verification_pending','verified','failed'].includes(s.status))
      throw fail('E_UPDATE_STATE');
    if (s.status === 'available') {
      if (hasReceipt) throw fail('E_UPDATE_STATE');
      return 'available';
    }
    if (['dispatching','dispatched','verification_pending'].includes(s.status)) {
      if (!hasReceipt) return 'pending';
      const r = readJson(receipt);
      if (!r || typeof r !== 'object' || r.version !== 1 || r.sha256 !== m.sha256 ||
          r.bundleName !== m.bundleName || r.versionName !== m.version || r.versionCode !== m.versionCode ||
          (r.status === 'verified' && (!r.actualApplicationInfo || r.actualApplicationInfo.bundleName !== m.bundleName ||
            r.actualApplicationInfo.versionName !== m.version || r.actualApplicationInfo.versionCode !== m.versionCode)) ||
          !['dispatched','verification_pending','verified','failed'].includes(r.status)) throw fail('E_UPDATE_STATE');
      return ['verified','failed'].includes(r.status) ? r.status : 'pending';
    }
    if (!hasReceipt) throw fail('E_UPDATE_STATE');
    const r = readJson(receipt);
    if (!r || typeof r !== 'object' || r.version !== 1 || r.sha256 !== m.sha256 ||
        r.bundleName !== m.bundleName || r.versionName !== m.version || r.versionCode !== m.versionCode ||
          (r.status === 'verified' && (!r.actualApplicationInfo || r.actualApplicationInfo.bundleName !== m.bundleName ||
            r.actualApplicationInfo.versionName !== m.version || r.actualApplicationInfo.versionCode !== m.versionCode)) || r.status !== s.status)
      throw fail('E_UPDATE_STATE');
    return s.status;
  }
  function assertTaskAdmission(task) {
    if (!deviceTask(task)) return;
    if (inFlight || phase() === 'pending') throw fail('E_DEVICE_BUSY');
  }
  function assertDeviceOperation(op) {
    if (inFlight || tasks().some(t => deviceTask(t) &&
        (t.state === 'running' || (['courier.upgrade','courier.installUpdate'].includes(op) && t.state === 'queued')))) throw fail('E_DEVICE_BUSY');
    const current = phase();
    if (['courier.upgrade','courier.installUpdate'].includes(op) && current !== 'available') throw fail('E_DEVICE_BUSY');
    inFlight = true;
  }
  async function run(op, action) {
    assertDeviceOperation(op);
    try { return await action(); }
    finally { inFlight = false; onWake(); }
  }
  return {assertTaskAdmission, run, phase, manifestPath:manifest, get receiptPath(){return receiptPath();},
    setWake(fn) { onWake = fn; }};
}
module.exports = {createDeviceGate};
