'use strict';

function inspectPosix(stat, uid, kind) {
  if (!stat || typeof stat.mode !== 'number') return { status: 'unknown' };
  if (!['file', 'directory'].includes(kind)) return { status: 'unknown' };
  const mode = stat.mode & 0o777;
  return {
    status: 'checked',
    owned: typeof uid === 'number' && stat.uid === uid,
    broadRead: (mode & 0o044) !== 0,
    broadWrite: (mode & 0o022) !== 0,
    hardLinked: kind === 'file' && Number(stat.nlink) > 1,
  };
}

function parseWindowsAcl(text) {
  try {
    const value = JSON.parse(text);
    if (!value || value.available !== true || typeof value.broadRead !== 'boolean' ||
        typeof value.broadWrite !== 'boolean' || typeof value.reparse !== 'boolean') {
      const reason = ['module', 'target', 'path', 'acl', 'rules', 'rights'].includes(value?.stage) ? value.stage : 'unavailable';
      return { status: 'unknown', reason };
    }
    return { status: 'checked', broadRead: value.broadRead, broadWrite: value.broadWrite, reparse: value.reparse };
  } catch {
    return { status: 'unknown' };
  }
}

module.exports = { inspectPosix, parseWindowsAcl };
