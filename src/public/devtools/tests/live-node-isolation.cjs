#!/usr/bin/env node
'use strict';
// Opt-in live test: short-lived read grant and owner session are revoked on exit.
// Output contains only booleans and HTTP statuses; response bodies stay in memory.
const fs = require('node:fs');
const path = require('node:path');

const BASE = '/console/api/v1';
const root = path.resolve(__dirname, '../../../..');
const tokenFile = path.join(root, 'local/config/control-plane/owner-token.txt');

function origins(host) {
  if (typeof host !== 'string' || !/^(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])$/.test(host)) throw Error('invalid host');
  const mobile = new URL(`https://${host}`);
  const browser = new URL(`https://${host}:9443`);
  if (mobile.hostname !== browser.hostname || mobile.username || mobile.password) throw Error('invalid origin');
  return { mobile: mobile.origin, browser: browser.origin };
}

async function request(origin, route, {method='GET', headers={}, body}={}) {
  const res = await fetch(origin+route, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    redirect:'manual', signal:AbortSignal.timeout(60000)
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return {status:res.status, hasCookie:res.headers.has('set-cookie'), data};
}

async function check({mobile,browser}, token, centerToken, send=request) {
  const checks = {};
  let session, csrf, grant, issueAttempted = false, active = 'start';
  function record(name, result, expected) {
    checks[name] = {status:result.status, pass:expected(result)};
    return result;
  }
  const ok = status => r => r.status === status;
  const json = {'content-type':'application/json', origin:browser};
  try {
    active = 'centerTokenRejectedByPrivate';
    record(active,await send(browser,BASE+'/session',{
      method:'POST',headers:json,body:{token:centerToken}
    }),ok(401));
    active = 'ownerTokenRejectedByCenter';
    record(active,await send(mobile,'/admin/api/login',{
      method:'POST',headers:{'content-type':'application/json',origin:mobile},body:{token}
    }),ok(401));
    active = 'privateLogin';
    const login = record(active, await send(browser, BASE+'/session', {
      method:'POST',headers:json,body:{token}
    }), r => r.status === 200 && !r.hasCookie && /^[A-Za-z0-9_-]{43}$/.test(r.data?.sessionToken||'') && /^[A-Za-z0-9_-]{43}$/.test(r.data?.csrf||''));
    if (login.status === 200 && /^[A-Za-z0-9_-]{43}$/.test(login.data?.sessionToken||'') && /^[A-Za-z0-9_-]{43}$/.test(login.data?.csrf||'')) {
      ({sessionToken:session,csrf} = login.data);
    }
    if (!checks.privateLogin.pass) return {checks, incomplete:true};
    const owner = {'x-node-session':session,origin:browser};
    const ownerWrite = {...owner,'x-csrf-token':csrf,'content-type':'application/json'};
    for (const [name, route] of [['privateStatus','/status'],['privateTools','/tools'],['privateProfiles','/profiles']]) {
      active = name;
      record(name, await send(browser,BASE+route,{headers:owner}), ok(200));
    }
    active = 'privateCookieRejected';
    record('privateCookieRejected',await send(browser,BASE+'/status',{headers:{cookie:'node_session='+session}}),ok(401));
    active = 'mobileLoginRejected';
    record('mobileLoginRejected',await send(mobile,BASE+'/session',{method:'POST',headers:json,body:{token}}),ok(404));
    active = 'mobileOwnerBearerRejected';
    record('mobileOwnerBearerRejected',await send(mobile,BASE+'/status',{headers:{authorization:'Bearer '+token}}),ok(401));
    active = 'mobileSessionRejected';
    record('mobileSessionRejected',await send(mobile,BASE+'/status',{headers:{'x-node-session':session}}),ok(403));
    active = 'mobileCookieRejected';
    record('mobileCookieRejected',await send(mobile,BASE+'/status',{headers:{cookie:'node_session='+session}}),r=>[401,403,404].includes(r.status));
    issueAttempted = true;
    active = 'readGrantCreated';
    const created = record('readGrantCreated',await send(browser,BASE+'/grants',{
      method:'POST',headers:ownerWrite,body:{scopes:['read'],minutes:1}
    }),r=>r.status===201 && /^[0-9a-f-]{36}$/.test(r.data?.grant?.id||'') && /^[A-Za-z0-9_-]{43}$/.test(r.data?.grant?.token||''));
    if (created.status === 201 && /^[0-9a-f-]{36}$/.test(created.data?.grant?.id||'')) grant = created.data.grant;
    if (!checks.readGrantCreated.pass) return {checks, incomplete:true};
    const bearer = {authorization:'Bearer '+grant.token};
    for (const [name, route] of [['mobileStatus','/status'],['mobileTools','/tools'],['mobileSetup','/setup']]) {
      active = name;
      record(name,await send(mobile,BASE+route,{headers:bearer}),ok(200));
    }
    active = 'grantNotOwner';
    record('grantNotOwner',await send(browser,BASE+'/session',{headers:bearer}),ok(403));
  } catch {
    checks[active] = {status:0,pass:false};
  } finally {
    if (grant && session && csrf) {
      try {
        record('grantRevoked',await send(browser,BASE+'/grants/'+grant.id,{
          method:'DELETE',headers:{'x-node-session':session,'x-csrf-token':csrf,origin:browser}
        }),ok(200));
      } catch { checks.grantRevoked = {status:0,pass:false}; }
    } else if (issueAttempted) {
      // A lost creation response cannot be revoked without its ID; expiry is one minute.
      checks.grantRevocationKnown = {status:0,pass:false};
    }
    if (session && csrf) {
      try {
        record('sessionClosed',await send(browser,BASE+'/session',{
          method:'DELETE',headers:{'x-node-session':session,'x-csrf-token':csrf,origin:browser}
        }),ok(200));
      } catch { checks.sessionClosed = {status:0,pass:false}; }
    }
  }
  return {checks, incomplete:false};
}

async function main() {
  try {
    if (process.argv.length !== 4) throw Error('expected host and center token file');
    const hostOrigins = origins(process.argv[2]);
    function readToken(file) {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw Error('invalid input');
      const token = fs.readFileSync(file,'utf8').trim();
      if (!/^[A-Za-z0-9_-]{40,}$/.test(token)) throw Error('invalid input');
      return token;
    }
    const token = readToken(tokenFile), centerToken = readToken(process.argv[3]);
    if (token === centerToken) throw Error('invalid input');
    const result = await check(hostOrigins,token,centerToken);
    result.allPassed = !result.incomplete && Object.values(result.checks).every(item=>item.pass);
    console.log(JSON.stringify(result));
    if (!result.allPassed) process.exitCode = 1;
  } catch {
    console.log(JSON.stringify({allPassed:false,inputOrTransportError:true}));
    process.exitCode = 1;
  }
}

if (require.main === module) main();
module.exports = {check, origins};
