// From a live chat on 27 Dec 2026: "2:00 p.m." was not read as a time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSlot } from '../src/nlu.js';

test('times written with dots are read', () => {
  assert.equal(parseSlot('tomorrow at 2:00 p.m.'), 'afternoon');
  assert.equal(parseSlot('10 a.m.'), 'morning');
  assert.equal(parseSlot('6 p. m.'), 'evening');
});
