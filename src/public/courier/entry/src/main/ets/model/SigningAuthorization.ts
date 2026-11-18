export interface SigningAuthorization {
  id: string;
  state: string;
  authorizationUrl?: string;
  port?: number;
  expiresAt: string;
}
export interface SigningCallback { code: string; tempToken: string; siteId: string; quit?: string; }
export interface SigningTarget { port: number; code: string; }

function params(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!value || value.length > 8192) throw new Error('E_SIGNING_CALLBACK');
  for (const pair of value.split('&')) {
    const at = pair.indexOf('=');
    if (at < 1) throw new Error('E_SIGNING_CALLBACK');
    let key: string; let val: string;
    try { key = decodeURIComponent(pair.slice(0, at).replace(/\+/g, ' ')); val = decodeURIComponent(pair.slice(at + 1).replace(/\+/g, ' ')); }
    catch { throw new Error('E_SIGNING_CALLBACK'); }
    if (result[key] !== undefined || !/^[A-Za-z][A-Za-z0-9]*$/.test(key)) throw new Error('E_SIGNING_CALLBACK');
    result[key] = val;
  }
  return result;
}
export function signingTarget(value: SigningAuthorization, now: number = Date.now()): SigningTarget {
  if (!value || !/^[0-9a-f-]{36}$/i.test(value.id) || value.state !== 'waiting' ||
      !Number.isInteger(value.port) || (value.port || 0) < 1024 || (value.port || 0) > 65535 ||
      !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= now ||
      Date.parse(value.expiresAt) > now + 600000 || !value.authorizationUrl || value.authorizationUrl.length > 2048) throw new Error('E_SIGNING_AUTH_RESPONSE');
  const prefix = 'https://cn.devecostudio.huawei.com/console/DevEcoIDE/apply?';
  if (!value.authorizationUrl.startsWith(prefix)) throw new Error('E_SIGNING_AUTH_RESPONSE');
  const query = params(value.authorizationUrl.slice(prefix.length));
  if (Object.keys(query).sort().join(',') !== 'appid,code,port' || query.appid !== '1009' ||
      query.port !== String(value.port) || !/^[a-fA-F0-9]{32}$/.test(query.code || '')) throw new Error('E_SIGNING_AUTH_RESPONSE');
  return { port: value.port as number, code: query.code };
}

// A request is complete only after the exact Content-Length has arrived; no chunking or pipelining.
export function parseSigningRequest(raw: string, port: number, expectedCode: string): SigningCallback | undefined {
  if (raw.length > 12288 || /[^\x09\x0a\x0d\x20-\x7e]/.test(raw)) throw new Error('E_SIGNING_CALLBACK');
  const end = raw.indexOf('\r\n\r\n');
  if (end < 0) { if (raw.length > 4096) throw new Error('E_SIGNING_CALLBACK'); return undefined; }
  if (end > 4096) throw new Error('E_SIGNING_CALLBACK');
  const lines = raw.slice(0, end).split('\r\n');
  const request = /^(GET|POST) (\/callback(?:\?[^ ]*)?) HTTP\/1\.[01]$/.exec(lines.shift() || '');
  if (!request) throw new Error('E_SIGNING_CALLBACK');
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const at = line.indexOf(':'); if (at < 1) throw new Error('E_SIGNING_CALLBACK');
    const key = line.slice(0, at).toLowerCase();
    if (headers[key] !== undefined) throw new Error('E_SIGNING_CALLBACK');
    headers[key] = line.slice(at + 1).trim();
  }
  if (!['127.0.0.1:' + port, 'localhost:' + port].includes((headers.host || '').toLowerCase()) || headers['transfer-encoding'] ||
      (headers.origin !== undefined && headers.origin !== 'https://cn.devecostudio.huawei.com')) throw new Error('E_SIGNING_CALLBACK');
  const body = raw.slice(end + 4);
  const length = headers['content-length'] || '0';
  if (!/^(0|[1-9][0-9]{0,4})$/.test(length) || Number(length) > 8192 || (request[1] === 'GET' && Number(length) !== 0)) throw new Error('E_SIGNING_CALLBACK');
  if (body.length < Number(length)) return undefined;
  if (body.length !== Number(length)) throw new Error('E_SIGNING_CALLBACK');
  if (request[1] === 'POST' && Number(length) > 0 && !/^application\/x-www-form-urlencoded(?:\s*;.*)?$/i.test(headers['content-type'] || '')) throw new Error('E_SIGNING_CALLBACK');
  const query = body ? body : (request[2].split('?')[1] || '');
  const data = params(query);
  if (Object.keys(data).some((key: string) => !['code', 'tempToken', 'siteId', 'quit'].includes(key)) || data.code !== expectedCode) throw new Error('E_SIGNING_CALLBACK');
  const quit = data.quit && ['true', 'access_denied', 'quit'].includes(data.quit);
  if (data.quit && !quit) throw new Error('E_SIGNING_CALLBACK');
  if (!quit && (!data.tempToken || data.tempToken.length > 4096 || /[\x00-\x20\x7f]/.test(data.tempToken) || data.siteId !== '1')) throw new Error('E_SIGNING_CALLBACK');
  return { code: data.code, tempToken: data.tempToken || '', siteId: data.siteId || '1', ...(quit ? { quit: data.quit } : {}) };
}
export class SigningLifetime {
  private generation: number = 0;
  private deadline: number = 0;
  open(expiresAt: number): number { this.generation++; this.deadline = expiresAt; return this.generation; }
  close(): void { this.generation++; this.deadline = 0; }
  valid(generation: number, now: number = Date.now()): boolean {
    return generation === this.generation && this.deadline > 0 && now < this.deadline;
  }
}
