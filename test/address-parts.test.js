// From a live chat on 27 Dec 2026: an address without commas, then "A20" alone, were not understood.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

test('an address without commas is kept, and only the landmark is asked for', async () => {
  const s = await setup();
  const { id } = await s.mk('ADDRESS_ISSUE');
  const say = async (t) => { await s.svc.onCustomerMessage(id, t); return s.svc.convRow(id); };
  let c = await say('A20 Gali number 2 Baba mohanram colony Delhi 110048');
  assert.match(c.slots.address.line1, /A20/);
  c = await say('A20');
  assert.equal(c.state, 'collecting_address');
  assert.equal(c.miss_count, 0);
  c = await say('Shiv Mandir ke paas');
  assert.equal(c.state, 'awaiting_confirm');
  assert.equal(s.mock.state.writes.length, 0);
  await s.close();
});

test('house number sent after the rest of the address completes it', async () => {
  const s = await setup();
  const { id } = await s.mk('ADDRESS_ISSUE');
  for (const t of ['Baba mohanram colony Delhi 110048', 'A20', 'near Shiv Mandir']) await s.svc.onCustomerMessage(id, t);
  assert.equal(s.svc.convRow(id).state, 'awaiting_confirm');
  await s.close();
});
