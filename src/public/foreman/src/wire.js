'use strict';
const MAX_WIRE_BYTES = 24576;
const MAX_LINE_BYTES = 65536;
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const attachment = value => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === 'bytes,id,mimeType,sha256' &&
  /^[a-f0-9]{32}$/.test(value.id || '') && ['image/png','image/jpeg','image/webp'].includes(value.mimeType) &&
  Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= 2097152 && /^[a-f0-9]{64}$/.test(value.sha256 || '');
function error(code) { const e = new Error(code); e.code = code; return e; }
function parseJson(payload) { try { const v = JSON.parse(payload); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; return v; } catch { throw error('E_REQUEST_FORMAT'); } }
function parseRequest(payload) {
  const v = parseJson(payload);
  if(v.clientDeviceId!==undefined&&!id(v.clientDeviceId))throw error('E_REQUEST_FORMAT');
  if (v.version !== 2 || !id(v.requestId) || !id(v.ownerId) || !id(v.deviceId) || v.kind !== 'chat' || typeof v.text !== 'string' || !v.text.trim() || v.text.length > 4000 || Buffer.byteLength(JSON.stringify(v.text)) > 21000 || Object.keys(v).some(k => !['version','requestId','text','kind','ownerId','deviceId','clientDeviceId','appId','sessionId','attachments'].includes(k)) ||
      (v.appId !== undefined && !id(v.appId)) || !id(v.sessionId) || (v.attachments !== undefined && (!Array.isArray(v.attachments) || v.attachments.length > 3 || !v.attachments.every(attachment) || new Set(v.attachments.map(x=>x.id)).size!==v.attachments.length))) throw error('E_REQUEST_FORMAT');
  return v;
}
function parseWorkspace(payload) {
  const v = parseJson(payload);
  if(v.clientDeviceId!==undefined&&!id(v.clientDeviceId))throw error('E_REQUEST_FORMAT');
  if (v.version !== 1 || !id(v.requestId) || !id(v.ownerId) || !id(v.deviceId) ||
      typeof v.op !== 'string' || !/^[a-z]+\.[A-Za-z]+$/.test(v.op) ||
      !v.args || typeof v.args !== 'object' || Array.isArray(v.args) ||
      Object.keys(v).some(k => !['version','requestId','op','args','ownerId','deviceId','clientDeviceId'].includes(k)) ||
      Buffer.byteLength(JSON.stringify(v.args)) > (['apps.develop','conversation.send','repositories.communityPreview'].includes(v.op) ? 21000 : v.op === 'attachments.put' ? 12000 : 4096)) throw error('E_REQUEST_FORMAT');
  return v;
}
function encode(type, value) {
  const line = type + ' ' + JSON.stringify(value);
  if (Buffer.byteLength(line + '\n') > MAX_WIRE_BYTES) throw error('E_WIRE_LIMIT');
  return line;
}
module.exports = { parseRequest, parseWorkspace, parseJson, encode, id, MAX_WIRE_BYTES, MAX_LINE_BYTES };


