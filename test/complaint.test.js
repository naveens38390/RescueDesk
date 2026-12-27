// From a live chat on 27 Dec 2026: one "stupid" closed the chat for good.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

test('a first "stupid" gets an apology and the chat goes on; a second one closes it', async () => {
  const s = await setup();
  const { id } = await s.mk();
  await s.svc.onCustomerMessage(id, 'You are Quite Stupid huh?');
  assert.notEqual(s.svc.convRow(id).state, 'closed_abusive');
  await s.svc.onCustomerMessage(id, 'kal subah');
  assert.equal(s.svc.convRow(id).state, 'awaiting_confirm');
  await s.svc.onCustomerMessage(id, 'stupid bot');
  assert.equal(s.svc.convRow(id).state, 'closed_abusive');
  assert.equal(s.mock.state.writes.length, 0);
  await s.close();
});
