'use strict';

const fs = require('node:fs/promises');
const constants = require('node:fs').constants;
const path = require('node:path');
const crypto = require('node:crypto');

function failure(code, committed = false) {
  return Object.assign(new Error(code), { code, committed });
}

function safeStat(stat, maxSize) {
  return stat.isFile() && stat.nlink === 1 && stat.size >= 0 && stat.size <= maxSize &&
    (process.platform === 'win32' || (stat.mode & 0o077) === 0);
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

async function syncDirectory(directory) {
  const file = await fs.open(directory, constants.O_RDONLY | constants.O_DIRECTORY |
    constants.O_NOFOLLOW);
  try { await file.sync(); }
  finally { await file.close(); }
}

async function readPrivateJson(filePath, maxSize, code) {
  let before;
  try { before = await fs.lstat(filePath); }
  catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw failure(code);
  }
  if (!safeStat(before, maxSize)) throw failure(code);
  let file;
  try {
    file = await fs.open(filePath, constants.O_RDONLY |
      (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW));
    const opened = await file.stat();
    if (!safeStat(opened, maxSize) || !sameFile(before, opened)) throw failure(code);
    const bytes = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await file.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) throw failure(code);
      offset += result.bytesRead;
    }
    if (!sameFile(opened, await file.stat())) throw failure(code);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { throw failure(code); }
  finally { await file?.close().catch(() => {}); }
}

async function writePrivateJson(filePath, data, maxSize, code) {
  const directory = path.dirname(filePath);
  const temp = filePath + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
  let file;
  let renamed = false;
  try {
    const bytes = Buffer.from(JSON.stringify(data), 'utf8');
    if (bytes.length > maxSize) throw failure(code);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') await syncDirectory(path.dirname(directory));
    file = await fs.open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY |
      (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW), 0o600);
    await file.writeFile(bytes);
    await file.sync();
    await file.close(); file = null;
    await fs.rename(temp, filePath);
    renamed = true;
    if (process.platform !== 'win32') await syncDirectory(directory);
  } catch {
    await file?.close().catch(() => {});
    if (!renamed) await fs.rm(temp, { force: true }).catch(() => {});
    throw failure(code, renamed);
  }
}

module.exports = { readPrivateJson, writePrivateJson };
