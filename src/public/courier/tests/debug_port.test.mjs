import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DEBUG_PORT, isHdcdRoute, parseDebugPort } from '../entry/src/main/ets/model/DebugPort.ts';

test('debug port defaults to the existing listener and accepts the allowed range', () => {
  assert.equal(DEFAULT_DEBUG_PORT, 50001);
  assert.equal(parseDebugPort('1024'), 1024);
  assert.equal(parseDebugPort('65535'), 65535);
  assert.equal(parseDebugPort(' 50001 '), 50001);
  assert.equal(parseDebugPort('01024'), 1024);
});

test('debug port rejects incomplete, non-decimal and out-of-range values', () => {
  for (const input of ['', ' ', '0', '1023', '65536', '123456', '-1', '+1024', '1.5', '1e4', '0x400', '１２３４', '127.0.0.1:50001']) {
    assert.throws(() => parseDebugPort(input), /E_DEBUG_PORT/, input);
  }
});

test('relay route is a fixed protocol label and cannot select a local target', () => {
  assert.equal(isHdcdRoute('127.0.0.1:50001'), true);
  for (const route of ['127.0.0.1:1024', '127.0.0.1:65535', 'localhost:50001', '192.0.2.1:50001', '127.0.0.1:50001/']) {
    assert.equal(isHdcdRoute(route), false);
  }
});
