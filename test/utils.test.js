import assert from 'node:assert/strict';
import test from 'node:test';
import { localTimestamp, utcTimestampCentiseconds } from '../src/core/MideaUtils.ts';
import { defaultsDeep } from '../src/platformUtils.ts';

test('localTimestamp formats local time as yyyyMMddHHmmss', () => {
  assert.equal(localTimestamp(new Date(2026, 0, 2, 3, 4, 5)), '20260102030405');
  assert.equal(localTimestamp(new Date(2026, 11, 31, 0, 0, 0)), '20261231000000');
});

test('utcTimestampCentiseconds formats UTC time with two fractional digits', () => {
  assert.equal(utcTimestampCentiseconds(new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 987))), '2026010203040598');
  assert.equal(utcTimestampCentiseconds(new Date(Date.UTC(2026, 11, 31, 23, 59, 59, 5))), '2026123123595900');
});

test('defaultsDeep fills only undefined values, recursively', () => {
  const target = { a: 1, nested: { b: null }, list: [9] };
  const result = defaultsDeep(target, { a: 2, c: 3, nested: { b: 4, d: 5 }, list: [1, 2] });
  assert.equal(result, target);
  assert.deepEqual(result, { a: 1, c: 3, nested: { b: null, d: 5 }, list: [9] });
});

test('defaultsDeep clones default objects so targets never share them', () => {
  const defaults = { nested: { value: 1 } };
  const first = defaultsDeep({}, defaults);
  first.nested.value = 2;
  assert.equal(defaultsDeep({}, defaults).nested.value, 1);
  assert.equal(defaults.nested.value, 1);
});
