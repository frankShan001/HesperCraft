import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSessions, sessionGroup, sessionMatches } from '../entry/src/main/ets/model/ChatPresentation.ts';

test('groups sessions by local calendar boundaries and handles unknown dates', () => {
  const now = new Date(2026, 10, 4, 10).getTime();
  assert.equal(sessionGroup({ updatedAt: new Date(2026, 10, 4, 0).toISOString() }, now), '今天');
  assert.equal(sessionGroup({ updatedAt: new Date(2026, 10, 3, 23).toISOString() }, now), '昨天');
  assert.equal(sessionGroup({ createdAt: new Date(2026, 9, 29, 12).toISOString() }, now), '最近 7 天');
  assert.equal(sessionGroup({ at: 'invalid' }, now), '更早或时间未知');
});

test('search matches loaded titles and names without changing the query semantics', () => {
  assert.equal(sessionMatches({ title: '计时器 Timer' }, ' timer '), true);
  assert.equal(sessionMatches({ name: '购物清单' }, '计时器'), false);
  assert.equal(sessionMatches({}, '新对话'), true);
  assert.equal(sessionMatches({}, '  '), true);
});

test('pinned sessions use their own group even with an old timestamp', () => {
  assert.equal(sessionGroup({ pinned:true, updatedAt:'2026-10-01T00:00:00Z' }), '置顶');
});

test('recent sessions sort by update time before sequence, after pinned sessions', () => {
  const items = [
    { title: '旧会话回填标题', updatedAt: '2026-10-01T00:00:00Z', seq: 100 },
    { title: '最近对话', updatedAt: '2026-11-01T00:00:00Z', seq: 10 },
    { title: '同刻较新', updatedAt: '2026-11-01T00:00:00Z', seq: 11 },
    { title: '置顶', updatedAt: '2026-09-01T00:00:00Z', seq: 1, pinned: true }
  ];
  assert.deepEqual(items.sort(compareSessions).map(item => item.title), ['置顶', '同刻较新', '最近对话', '旧会话回填标题']);
});
