import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeIndexForRoute, routeForNativeTab, shouldOpenPrimaryTab } from
  '../entry/src/main/ets/model/TabNavigation.ts';

test('native tabs retain a stable route in both directions', () => {
  const routes = [2, 1, 0, 4];
  for (let index = 0; index < routes.length; index++) {
    assert.equal(routeForNativeTab(index), routes[index]);
    assert.equal(nativeIndexForRoute(routes[index], 2), index);
  }
  assert.equal(routeForNativeTab(-1), undefined);
  assert.equal(routeForNativeTab(4), undefined);
});

test('task center keeps its origin tab selected until a tab event returns home', () => {
  assert.equal(nativeIndexForRoute(3, 2), 0);
  assert.equal(nativeIndexForRoute(3, 1), 1);
  assert.equal(nativeIndexForRoute(3, 0), 2);
  assert.equal(shouldOpenPrimaryTab(3, routeForNativeTab(0), 0, false, false, ''), true);
});

test('reselect opens nested primary pages once, then stays there on repeat taps', () => {
  assert.equal(shouldOpenPrimaryTab(2, 2, 2, false, false, ''), true);
  assert.equal(shouldOpenPrimaryTab(2, 2, 0, false, false, ''), false);
  assert.equal(shouldOpenPrimaryTab(4, 4, 0, false, true, ''), true);
  assert.equal(shouldOpenPrimaryTab(4, 4, 0, false, false, 'appearance'), true);
  assert.equal(shouldOpenPrimaryTab(4, 4, 0, false, false, ''), false);
});
