import test from 'node:test';
import assert from 'node:assert/strict';
import { PendingByteBudget } from '../entry/src/main/ets/model/PendingByteBudget.ts';

test('pending bytes include in-flight sends until completion', () => {
  const budget = new PendingByteBudget(256 * 1024, 1024 * 1024);
  for (let i = 0; i < 10; i++) assert.equal(budget.reserve('s1', 24576), true);
  assert.equal(budget.streamBytes('s1'), 245760);
  assert.equal(budget.reserve('s1', 24576), false);
  budget.release('s1', 24576);
  assert.equal(budget.reserve('s1', 24576), true);
  budget.clearStream('s1');
  assert.equal(budget.total(), 0);
});

test('global budget blocks one more stream even when its own allowance remains', () => {
  const budget = new PendingByteBudget(256 * 1024, 1024 * 1024);
  for (let i = 1; i <= 4; i++) assert.equal(budget.reserve('s' + i, 256 * 1024), true);
  assert.equal(budget.reserve('s5', 1), false);
  budget.clearStream('s2');
  assert.equal(budget.reserve('s5', 24576), true);
  budget.reset();
  assert.equal(budget.total(), 0);
});

test('invalid amounts cannot mutate accounting', () => {
  const budget = new PendingByteBudget(256, 512);
  assert.equal(budget.reserve('s', -1), false);
  assert.equal(budget.reserve('s', Number.NaN), false);
  assert.equal(budget.reserve('', 1), false);
  assert.equal(budget.reserve('s', 100), true);
  budget.release('s', 200);
  assert.equal(budget.total(), 100);
  budget.release('s', 100);
  assert.equal(budget.total(), 0);
});
