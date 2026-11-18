'use strict';
// Run as the dedicated Foreman user. No secrets or token are printed.
const fs = require('node:fs/promises');
const constants = require('node:fs').constants;
const path = require('node:path');
const crypto = require('node:crypto');
const { PushSender } = require('./push-sender');
function failure(code) { return Object.assign(new Error(code), { code }); }
async function privateDirectory(dir) {
  if (!path.isAbsolute(dir)) throw failure('E_PUSH_DIRECTORY');
  const st = await fs.lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink() || (process.platform !== 'win32' &&
      ((st.mode & 0o077) !== 0 || st.uid !== process.getuid()))) throw failure('E_PUSH_DIRECTORY');
}
async function readAccount(source) {
  if (!path.isAbsolute(source)) throw failure('E_PUSH_ACCOUNT_PATH');
  const before = await fs.lstat(source);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 32768)
    throw failure('E_PUSH_ACCOUNT_PATH');
  const handle = await fs.open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const st = await handle.stat();
    if (st.dev !== before.dev || st.ino !== before.ino || st.size > 32768) throw failure('E_PUSH_ACCOUNT_PATH');
    const bytes = await handle.readFile();
    if (bytes.length > 32768) throw failure('E_PUSH_ACCOUNT_PATH');
    return bytes;
  } finally { await handle.close(); }
}
async function writeExclusive(file, content) {
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
}
async function install({ directory, accountPath, projectId, category, mode, entitlementConfirmed }) {
  await privateDirectory(directory);
  if (!/^[0-9]{4,32}$/.test(projectId || '') || !/^[A-Z_]{2,40}$/.test(category || '') ||
      !['test','production'].includes(mode) || entitlementConfirmed !== true) throw failure('E_PUSH_INPUT');
  const account = await readAccount(accountPath);
  const nonce = crypto.randomBytes(12).toString('hex');
  const tempAccount = path.join(directory, '.push-account-' + nonce);
  const tempConfig = path.join(directory, '.push-config-' + nonce);
  const finalAccount = path.join(directory, 'service-account.json');
  const finalConfig = path.join(directory, 'push-config.json');
  let installedAccount = false;
  try {
    await writeExclusive(tempAccount, account);
    const config = { version:1, enabled:true, projectId, serviceAccountPath:tempAccount,
      category, entitlementConfirmed:true, testMessage:mode === 'test' };
    await writeExclusive(tempConfig, JSON.stringify(config));
    const status = await new PushSender({configPath:tempConfig}).status();
    if (!status.ready) throw failure(status.code);
    // Exclusive hard links guarantee an existing account/config is never overwritten.
    await fs.link(tempAccount, finalAccount); installedAccount = true;
    config.serviceAccountPath = finalAccount;
    await fs.unlink(tempConfig);
    await writeExclusive(tempConfig, JSON.stringify(config));
    await fs.link(tempConfig, finalConfig);
    return { code:'PUSH_CONFIGURED_UNVERIFIED', mode, configPath:finalConfig,
      message:'本地结构和项目编号匹配；应用身份、权益及实际送达尚未验证。' };
  } catch (error) {
    if (installedAccount) await fs.unlink(finalAccount).catch(() => {});
    if (error.code === 'EEXIST') throw failure('E_PUSH_ALREADY_EXISTS');
    throw error;
  } finally { await fs.unlink(tempAccount).catch(() => {}); await fs.unlink(tempConfig).catch(() => {}); }
}
async function doctor(configPath) {
  if (!path.isAbsolute(configPath || '')) throw failure('E_PUSH_CONFIG_PATH');
  const loaded = await new PushSender({configPath}).load();
  if (!loaded.config) return { ready:false, code:loaded.code,
    message:'请核对私有文件权限、项目编号、服务账户、通知类别及权益确认。' };
  return { ready:true, code:loaded.code, projectId:loaded.config.projectId,
    category:loaded.config.category, mode:loaded.config.testMessage ? 'test' : 'production',
    message:'本地结构有效；应用身份、权益和实际送达尚未验证。' };
}
function argumentsFor(argv) {
  const op = argv.shift(), result = {};
  while (argv.length) {
    const key = argv.shift();
    if (key === '--confirm-entitlement') { if (result.entitlementConfirmed) throw failure('E_PUSH_INPUT'); result.entitlementConfirmed = true; continue; }
    const names = {'--directory':'directory','--account':'accountPath','--project':'projectId','--category':'category','--mode':'mode','--config':'configPath'};
    if (!names[key] || result[names[key]] !== undefined || !argv.length) throw failure('E_PUSH_INPUT');
    result[names[key]] = argv.shift();
  }
  if (op === 'install' && Object.keys(result).every(k => ['directory','accountPath','projectId','category','mode','entitlementConfirmed'].includes(k))) return {op,result};
  if (op === 'doctor' && Object.keys(result).length === 1 && result.configPath) return {op,result};
  throw failure('E_PUSH_INPUT');
}
if (require.main === module) (async () => {
  try {
    const {op,result} = argumentsFor(process.argv.slice(2));
    const value = op === 'install' ? await install(result) : await doctor(result.configPath);
    process.stdout.write(JSON.stringify(value) + '\n');
    if (value.ready === false) process.exitCode = 1;
  } catch (error) { process.stderr.write((/^E_PUSH_[A-Z_]+$/.test(error.code || '') ? error.code : 'E_PUSH_SETUP_FAILED') + '\n'); process.exitCode = 1; }
})();
module.exports = { install, doctor };
