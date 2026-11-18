import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source = fs.readFileSync(new URL('../entry/src/main/ets/model/LibraryRefresh.ts', import.meta.url), 'utf8');
const { LibraryRefresh, retainUnknownInstallations } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'));

test('stages only enough pages to replace the previously visible list', () => {
  const refresh = new LibraryRefresh(); refresh.begin('catalog', 3);
  assert.deepEqual(refresh.accept('catalog', [{ id: 'a' }], '1', true), { items: [{ id: 'a' }], cursor: '1', ready: false });
  assert.equal(refresh.accept('wrong', [], '', true).error, 'E_REFRESH_SCOPE');
  assert.equal(refresh.isActive('catalog'), true);
  const done = refresh.accept('catalog', [{ id: 'b' }, { id: 'c' }], '3', false);
  assert.deepEqual(done.items.map(x => x.id), ['a', 'b', 'c']);
  assert.equal(done.cursor, '3'); assert.equal(done.ready, true); assert.equal(refresh.isActive('catalog'), false);
});
test('empty complete refresh replaces the old list and target is bounded', () => {
  const refresh = new LibraryRefresh(); refresh.begin('apps', 500);
  assert.equal(refresh.accept('apps', Array.from({ length: 120 }, (_, i) => ({ id: String(i) })), '120', true).ready, true);
  refresh.begin('apps', 10);
  assert.deepEqual(refresh.accept('apps', [], '', true), { items: [], cursor: '', ready: true });
});
test('repeated or backwards cursors terminate the stage', () => {
  const refresh = new LibraryRefresh(); refresh.begin('a', 10);
  refresh.accept('a', [{ id: 'a' }], '10', true);
  assert.equal(refresh.accept('a', [{ id: 'b' }], '9', false).error, 'E_REFRESH_CURSOR');
  assert.equal(refresh.isActive('a'), false);
});
test('unknown inventory retains only known installs and merges a matching fresh project', () => {
  const installed = { appId: 'app', projectId: 'project', name: 'Old', library: { appId: 'app', sourceProjectId: 'project', installation: { state: 'installed' }, canOpen: true, pending: false, updateAvailable: false } };
  const favorite = { id: 'removed', itemType: 'project', isCollected: true };
  const fresh = [{ id: 'project', projectId: 'project', itemType: 'project', name: 'Fresh', isCollected: true, library: { installation: { state: 'unknown' }, canOpen: false, pending: false, updateAvailable: false } }];
  const result = retainUnknownInstallations([installed, favorite], fresh);
  assert.equal(result.length, 1); assert.equal(result[0].name, 'Fresh'); assert.equal(result[0].appId, 'app');
  assert.equal(result[0].library.installation.state, 'unknown'); assert.equal(result[0].library.canOpen, false);
  assert.equal(result[0].lastKnownInstalled, true);
  const linkedApp = { ...installed, itemType: 'app', name: '专注小计时', iconDataUri: 'app-icon' };
  const linkedProject = { ...fresh[0], name: 'timer-repository', iconDataUri: 'repo-icon' };
  const [cachedApp] = retainUnknownInstallations([linkedApp], [linkedProject]);
  assert.equal(cachedApp.name, '专注小计时');
  assert.equal(cachedApp.iconDataUri, 'app-icon');
  assert.equal(cachedApp.library.canOpen, false);
  assert.equal(retainUnknownInstallations(result, []).length, 1);
  assert.equal(retainUnknownInstallations([installed], []).length, 1);
  const standalone = { ...installed, appId: 'standalone', projectId: undefined, library: { ...installed.library, appId: 'standalone', sourceProjectId: undefined } };
  const ordered = retainUnknownInstallations([standalone, installed], fresh);
  assert.deepEqual(ordered.map(item => item.appId), ['standalone', 'app']);
  assert.equal(ordered[1].itemType, 'app');
});
