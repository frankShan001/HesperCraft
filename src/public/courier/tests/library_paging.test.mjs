import test from 'node:test';
import assert from 'node:assert/strict';
import { LibraryPaging } from '../entry/src/main/ets/model/LibraryPaging.ts';

test('claims a cursor once and allows the next cursor', () => {
  const paging = new LibraryPaging();
  assert.equal(paging.claim('discover', 'page-2', false, true, false), true);
  assert.equal(paging.claim('discover', 'page-2', false, true, false), false);
  assert.equal(paging.claim('discover', 'page-3', false, true, false), true);
});

test('loading, offline, errors and empty cursors cannot start a request', () => {
  const paging = new LibraryPaging();
  assert.equal(paging.claim('discover', 'page-2', true, true, false), false);
  assert.equal(paging.claim('discover', 'page-2', false, false, false), false);
  assert.equal(paging.claim('discover', 'page-2', false, true, true), false);
  assert.equal(paging.claim('discover', '', false, true, false), false);
  assert.equal(paging.claim('discover', 'page-2', false, true, false), true);
});

test('scopes do not block each other and refresh permits the same cursor', () => {
  const paging = new LibraryPaging();
  assert.equal(paging.claim('discover:all', 'page-2', false, true, false), true);
  assert.equal(paging.claim('discover:games', 'page-2', false, true, false), true);
  assert.equal(paging.claim('discover:all', 'page-2', false, true, false), false);
  paging.reset();
  assert.equal(paging.claim('discover:all', 'page-2', false, true, false), true);
});
