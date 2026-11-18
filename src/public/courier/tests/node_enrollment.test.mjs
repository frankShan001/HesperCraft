import test from 'node:test';
import assert from 'node:assert/strict';
import {validRelayClaim} from '../entry/src/main/ets/model/NodeEnrollment.ts';
import {validNodeGrant, NODE_API_BASE} from '../entry/src/main/ets/model/NodeManagement.ts';
const credential={version:2,credentialId:'cred',token:'a'.repeat(43),ownerId:'owner',deviceId:'device',role:'courier'};
const value={version:1,nodeId:'node',requestId:'request',fingerprint:'SHA256:fingerprint',credential};
test('decrypted relay credential is bound to the confirmed node and approved request',()=>{
  assert.equal(validRelayClaim(value,'node','request','SHA256:fingerprint'),true);
  for(const changed of [{nodeId:'other'},{requestId:'other'},{fingerprint:'other'},
    {credential:{...credential,role:'foreman'}},{credential:{...credential,token:'short'}}])
    assert.equal(validRelayClaim({...value,...changed},'node','request','SHA256:fingerprint'),false);
});
test('management authorization is bound to its confirmed origin and node',()=>{
  const now=Date.now();const grant={version:1,nodeId:'node',apiBase:'https://other.example/console/api/v1',
    token:'a'.repeat(43),expiresAt:new Date(now+60000).toISOString()};
  assert.equal(validNodeGrant(grant,'node',now,grant.apiBase),true);
  assert.equal(validNodeGrant(grant,'node',now,NODE_API_BASE),false);
  assert.equal(validNodeGrant(grant,'other',now,grant.apiBase),false);
});
