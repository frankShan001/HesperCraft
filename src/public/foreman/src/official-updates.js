'use strict';

const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const git = promisify(execFile);
const repository = 'https://gitcode.com/shansjl/HesperCraft.git';

function compare(a, b) {
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function releases(output) {
  const tags = new Map();
  for (const line of output.split(/\r?\n/)) {
    const m = /^([a-f0-9]{40})\s+refs\/tags\/v((?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d?)\.(?:0|[1-9]\d?))(\^\{\})?$/.exec(line);
    if (m && (m[3] || !tags.has(m[2]))) tags.set(m[2], m[1]);
  }
  return [...tags].sort(([a],[b]) => compare(b,a));
}

function officialUpdates(read = async () => (await git('git', ['-c','credential.helper=','ls-remote','--tags',repository,'refs/tags/v*'], {
  timeout: 4500, maxBuffer: 1024*1024, windowsHide: true, env: {...process.env, GIT_TERMINAL_PROMPT:'0'}
})).stdout) {
  let cache, expires = 0, pending;
  async function load() {
    try {
      const tags = releases(await read());
      cache = {tags}; expires = Date.now() + 300000;
    } catch {
      cache = {unavailable:true}; expires = Date.now() + 30000;
    }
    return cache;
  }
  return async function check(installed, baseCommit) {
    if (!cache || Date.now() >= expires) {
      pending ||= load().finally(() => { pending = undefined; });
      await pending;
    }
    if (cache.unavailable) return {officialStatus:'unavailable'};
    if (!cache.tags.length) return {officialStatus:'unpublished'};
    const [version,commit] = cache.tags[0];
    const match = /^(\d{1,9}\.\d{1,2}\.\d{1,2})(?:\.[1-9]\d*)?$/.exec(installed);
    const pinned = match && cache.tags.find(([tag]) => tag === match[1]);
    const mismatch = installed.split('.').length === 4 && (!/^[a-f0-9]{40}$/.test(baseCommit || '') ||
      (pinned && pinned[1] !== baseCommit));
    const status = !match || mismatch ? 'unknown' : compare(version,match[1]) > 0 ? 'newer' :
      cache.tags.some(([tag]) => tag === match[1]) ? 'current' : 'unknown';
    return {officialStatus:status, officialVersion:version, officialCommit:commit};
  };
}
module.exports = {officialUpdates,releases};
