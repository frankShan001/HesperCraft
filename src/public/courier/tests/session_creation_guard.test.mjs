import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionCreationGuard } from '../entry/src/main/ets/model/SessionCreationGuard.ts';
import { SessionDrafts } from '../entry/src/main/ets/model/SessionDrafts.ts';

test('late new-session response cannot take over another selection, even after returning', () => {
  const guard = new SessionCreationGuard();
  guard.begin('create-1', 'a');
  guard.selectionChanged(); // A -> B
  guard.selectionChanged(); // B -> A before the response
  assert.equal(guard.finish('create-1', 'a'), false);
  guard.begin('create-2', 'a');
  assert.equal(guard.finish('create-2', 'a'), true);
});

test('only the matching creation response can consume a pending intent', () => {
  const guard = new SessionCreationGuard();
  guard.begin('old', 'a');
  guard.begin('latest', 'a');
  assert.equal(guard.finish('old', 'a'), false);
  assert.equal(guard.finish('latest', 'a'), true);
  guard.begin('failed', 'a');
  guard.cancel('failed');
  assert.equal(guard.finish('failed', 'a'), false);
});

test('a completed send clears only its original unchanged session draft', () => {
  const drafts = new SessionDrafts();
  drafts.set('a', '原文'); drafts.set('b', '另一会话');
  const submitted = drafts.get('a');
  drafts.set('a', '发送期间的新输入');
  assert.equal(drafts.clearIfUnchanged('a', submitted), false);
  assert.equal(drafts.get('a'), '发送期间的新输入');
  assert.equal(drafts.get('b'), '另一会话');
  assert.equal(drafts.clearIfUnchanged('a', '发送期间的新输入'), true);
  assert.equal(drafts.get('a'), '');
  assert.equal(drafts.get('b'), '另一会话');
});
