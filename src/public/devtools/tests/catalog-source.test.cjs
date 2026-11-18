'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { parseEnv } = require('node:util');
const { CatalogService } = require('../../catalog/src');
const { createWorkspaceApi } = require('../../foreman/src/workspace-api');
const { profileFiles } = require('../scripts/onboarding/doctor.cjs');

const catalogUrl = 'https://api.gitcode.com/api/v5/repos/shansjl/HesperCraft/raw/apps/catalog.json';
const example = path.resolve(__dirname, '../../foreman/config/foreman-runtime.example.env');

test('new node discovery uses the public catalog and stays on that source when offline', async t => {
  assert.equal(parseEnv(fs.readFileSync(example, 'utf8')).FACTORY_CATALOG_URL, catalogUrl);
  const env = parseEnv(profileFiles('own-node').files['foreman-runtime.env']);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-source-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const requests = [];
  let online = true;
  const fetch = async url => {
    requests.push(url);
    if (!online) throw Error('offline');
    return { status: 200, body: { version: 1, entries: [] } };
  };
  const profile = { ownerId: 'owner', deviceId: 'device' };
  const api = createWorkspaceApi({
    profile, env, store: { directory, list: () => [] },
    catalogFactory: options => new CatalogService({ ...options, fetch }),
  });
  const refresh = () => api.handle({ ...profile, requestId: 'refresh', op: 'catalog.list', args: { force: true } });
  assert.equal((await refresh()).stale, false);
  assert.deepEqual(requests.splice(0), [catalogUrl]);
  online = false;
  assert.equal((await refresh()).stale, true);
  assert.ok(requests.length > 0);
  assert.deepEqual([...new Set(requests)], [catalogUrl]);
});
