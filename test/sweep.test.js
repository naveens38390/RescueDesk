// From a sweep of many phrasings on 27 Dec 2026: none of these may book or cancel the wrong thing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/nlu.js';
import { setup } from './helpers.js';

test('refusing to confirm or to cancel is read correctly', () => {
  assert.ok(!parse('confirm mat karo').yes);
  for (const t of ['dont cancel my order', 'cancel mat karo', 'रद्द मत करो', 'ரத்து செய்ய வேண்டாம்']) assert.ok(!parse(t).refusal && !parse(t).yes, t);
  assert.ok(!parse('online nahi karna').prepaid);
  assert.equal(parse('not tomorrow').day, null);
});

test('"ok cancel it" never books, and a new day cancels a waiting cancellation', async () => {
  const s = await setup();
  const a = await s.mk();
  await s.svc.onCustomerMessage(a.id, 'kal subah');
  await s.svc.onCustomerMessage(a.id, 'ok cancel it');
  assert.equal(s.svc.convRow(a.id).slots.pending, 'rto');
  await s.svc.onCustomerMessage(a.id, 'deliver it tomorrow');
  await s.svc.onCustomerMessage(a.id, 'ok');
  assert.ok(!s.mock.state.writes.some((w) => w.action === 'rto'), 'nothing was cancelled');
  await s.close();
});
