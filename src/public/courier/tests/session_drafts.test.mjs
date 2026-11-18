import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionDrafts } from '../entry/src/main/ets/model/SessionDrafts.ts';

test('drafts follow sessions and new sessions start empty', () => {
  const drafts = new SessionDrafts();
  assert.equal(drafts.get('session-a'), '');
  assert.equal(drafts.set('session-a', '草稿 A'), true);
  assert.equal(drafts.set('session-b', '草稿 B'), true);
  assert.equal(drafts.get('session-a'), '草稿 A');
  assert.equal(drafts.get('session-b'), '草稿 B');
  assert.equal(drafts.get('new-session'), '');
  assert.equal(drafts.set('session-b', ''), true);
  assert.equal(drafts.get('session-b'), '');
  assert.equal(drafts.get('session-a'), '草稿 A');
  assert.equal(drafts.set('session-a', ''), true);
  assert.deepEqual(JSON.parse(drafts.serialize()), { version: 1, entries: [] });
});

test('serialize and restore preserve distinct exact text after restart', () => {
  const previous = new SessionDrafts();
  previous.set('default', '  保留空格\n和换行  ');
  previous.set('session:two', '第二份 🙂');
  const reopened = new SessionDrafts();
  assert.equal(reopened.restore(previous.serialize()), true);
  assert.equal(reopened.get('default'), '  保留空格\n和换行  ');
  assert.equal(reopened.get('session:two'), '第二份 🙂');
  assert.equal(reopened.get('session-three'), '');
});

test('rejects invalid IDs and oversized drafts without changing saved data', () => {
  const drafts = new SessionDrafts();
  drafts.set('session-a', '原草稿');
  assert.equal(drafts.set('../invalid', 'other'), false);
  assert.equal(drafts.set('session-a', 'x'.repeat(4001)), false);
  assert.equal(drafts.set('x'.repeat(129), 'other'), false);
  assert.throws(() => drafts.get('../invalid'), /E_SESSION_DRAFT_ID/);
  assert.equal(drafts.get('session-a'), '原草稿');
  assert.equal(drafts.set('session-a', 'x'.repeat(4000)), true);
  assert.equal(drafts.get('session-a').length, 4000);
});

test('64 nonempty drafts at maximum total are retained when further input is rejected', () => {
  const drafts = new SessionDrafts();
  for (let n = 0; n < 64; n++) assert.equal(drafts.set('s' + n, String(n % 10).repeat(4000)), true);
  const saved = drafts.serialize();
  assert.equal(drafts.set('extra', '不应覆盖'), false);
  assert.equal(drafts.serialize(), saved);
  assert.equal(drafts.set('s0', ''), true);
  assert.equal(drafts.set('extra', '可保存'), true);
  assert.equal(drafts.get('s1'), '1'.repeat(4000));
});

test('invalid snapshots are rejected atomically, including duplicates and bounds', () => {
  const drafts = new SessionDrafts(); drafts.set('safe', '原文');
  const entry = { sessionId: 's', text: 'value' };
  const invalid = [
    '{', 'null', '[]', JSON.stringify({ version: 2, entries: [] }),
    JSON.stringify({ version: 1, entries: [], extra: true }),
    JSON.stringify({ version: 1, entries: [entry, entry] }),
    JSON.stringify({ version: 1, entries: [{ sessionId: '../bad', text: 'x' }] }),
    JSON.stringify({ version: 1, entries: [{ sessionId: 's', text: '' }] }),
    JSON.stringify({ version: 1, entries: [{ sessionId: 's', text: 'x'.repeat(4001) }] }),
    JSON.stringify({ version: 1, entries: [{ ...entry, other: 1 }] }),
    JSON.stringify({ version: 1, entries: Array.from({ length: 65 }, (_, i) => ({ sessionId: 's' + i, text: 'x' })) }),
    'x'.repeat(1600001),
  ];
  for (const value of invalid) {
    assert.equal(drafts.restore(value), false);
    assert.equal(drafts.get('safe'), '原文');
  }
});
