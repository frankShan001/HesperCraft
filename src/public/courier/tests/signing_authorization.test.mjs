import test from 'node:test';
import assert from 'node:assert/strict';
import { signingTarget, parseSigningRequest, SigningLifetime } from '../entry/src/main/ets/model/SigningAuthorization.ts';
const code='a'.repeat(32), port=43210, now=Date.parse('2026-11-04T00:00:00Z');
const auth={id:'12345678-1234-1234-1234-123456789abc',state:'waiting',port,expiresAt:new Date(now+600000).toISOString(),authorizationUrl:`https://cn.devecostudio.huawei.com/console/DevEcoIDE/apply?port=${port}&appid=1009&code=${code}`};
const get=(query,host=`127.0.0.1:${port}`)=>`GET /callback?${query} HTTP/1.1\r\nHost: ${host}\r\n\r\n`;
test('accepts only matching official authorization identity, port, nonce and lifetime',()=>{
  assert.deepEqual(signingTarget(auth,now),{port,code});
  for (const patch of [{port:port+1},{id:'bad'},{expiresAt:new Date(now+600001).toISOString()},
    {authorizationUrl:auth.authorizationUrl.replace('cn.devecostudio.huawei.com','cn.devecostudio.huawei.com.evil')},
    {authorizationUrl:auth.authorizationUrl+'&code='+code}]) assert.throws(()=>signingTarget({...auth,...patch},now));
});
test('parses exact local callback and bounded fragmented form requests',()=>{
  const query=`code=${code}&tempToken=abc%2Bdef&siteId=1`;
  assert.deepEqual(parseSigningRequest(get(query),port,code),{code,tempToken:'abc+def',siteId:'1'});
  const head=`POST /callback HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${query.length}\r\n\r\n`;
  assert.equal(parseSigningRequest(head+query.slice(0,5),port,code),undefined);
  assert.equal(parseSigningRequest(head+query,port,code).tempToken,'abc+def');
  assert.equal(parseSigningRequest(get(`code=${code}&quit=true`),port,code).quit,'true');
  for(const raw of [get(query,'evil.test'),get(query.replace(code,'b'.repeat(32))),get(query.replace('siteId=1','siteId=2')),
    get(query+'&code='+code),get(query).replace('/callback','/other'),head+query+'x',get(query).replace('\r\n\r\n','\r\nTransfer-Encoding: chunked\r\n\r\n')]) {
    assert.throws(()=>parseSigningRequest(raw,port,code));
  }
});

test('rejects untrusted origin, redirects, malformed headers and overlong bodies',()=>{
  const query=`code=${code}&tempToken=x&siteId=1`;
  const official=get(query).replace('\r\n\r\n','\r\nOrigin: https://cn.devecostudio.huawei.com\r\n\r\n');
  assert.equal(parseSigningRequest(official,port,code).siteId,'1');
  for(const raw of [official.replace('https://cn.devecostudio.huawei.com','https://evil.example'),
    get(query+'&returnURL=https%3A%2F%2Fevil.example'),get(query).replace('\r\n\r\n',`\r\nHost: localhost:${port}\r\n\r\n`),
    `POST /callback HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 8193\r\n\r\n`,
    get(query)+'GET / HTTP/1.1\r\n\r\n',get(query.replace('siteId=1','siteId=%ZZ'))]) {
    assert.throws(()=>parseSigningRequest(raw,port,code));
  }
});


test('closed, expired and replaced lifetimes reject stale listener callbacks',()=>{
  const lifetime=new SigningLifetime(); const first=lifetime.open(200);
  assert.equal(lifetime.valid(first,199),true); assert.equal(lifetime.valid(first,200),false);
  const second=lifetime.open(300); assert.equal(lifetime.valid(first,201),false);
  assert.equal(lifetime.valid(second,201),true); lifetime.close();
  assert.equal(lifetime.valid(second,202),false);
});
