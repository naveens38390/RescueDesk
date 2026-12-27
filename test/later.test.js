// From a live chat on 27 Dec 2026: "not available right now" was read as "yes", and "another date?" was not understood.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isYes, wantsLater } from '../src/nlu.js';
import { setup } from './helpers.js';

test('"right now" and "not ..." are never a yes; plain yes still is', () => {
  for (const t of ['not right now', 'I am not available right now', 'I am not sure that is right']) assert.ok(!isYes(t), t);
  for (const t of ['yes', 'that is right', 'haan sahi hai', 'ok', 'சரி']) assert.ok(isYes(t), t);
});

test('asking for another date is recognised', () => {
  for (const t of ['can i get this order on another date?', 'I am not available right now', 'baad mein bhejo', 'किसी और दिन', 'வேறு நாள்'])
    assert.ok(wantsLater(t), t);
});

test('"not right now" while a booking waits for yes or no books nothing and asks when', async () => {
  const s = await setup();
  const { id } = await s.mk();
  await s.svc.onCustomerMessage(id, 'kal subah');
  await s.svc.onCustomerMessage(id, 'not right now');
  assert.equal(s.svc.convRow(id).state, 'collecting_slot');
  assert.equal(s.mock.state.writes.length, 0);
  await s.close();
});
