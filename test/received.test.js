// From a live chat on 27 Dec 2026: "i already got the order" was not understood.
import test from 'node:test';
import assert from 'node:assert/strict';
import { saysReceived } from '../src/nlu.js';
import { setup } from './helpers.js';

test('"already received" goes to the desk and changes nothing; "not received" does not', async () => {
  for (const t of ['never got the order', 'order nahi mil gaya', 'I have not received my order']) assert.ok(!saysReceived(t), t);
  const s = await setup();
  const { id } = await s.mk();
  await s.svc.onCustomerMessage(id, 'i already got the order');
  assert.equal(s.svc.convRow(id).state, 'handed_to_ops');
  assert.equal(s.mock.state.writes.length, 0);
  await s.close();
});
