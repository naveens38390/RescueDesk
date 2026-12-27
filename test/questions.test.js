// From a live chat on 27 Dec 2026: "what do you mean by Bewakoof order?" led straight to the desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

test('questions about the order are answered and the customer can still book', async () => {
  const s = await setup();
  const { id } = await s.mk();
  await s.svc.onCustomerMessage(id, 'What do you mean by Bewakoof order?');
  assert.match(s.bot(id).at(-1), /Dellivery/);
  await s.svc.onCustomerMessage(id, 'What do you understand?');
  assert.notEqual(s.svc.convRow(id).state, 'handed_to_ops');
  await s.svc.onCustomerMessage(id, 'kal subah');
  assert.equal(s.svc.convRow(id).state, 'awaiting_confirm');
  await s.close();
});
