// Calendar dates, "weekend" and "as soon as possible" (27 Dec 2026). The test clock is Monday 21 Dec, 10:30 IST.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDate, wantsSoonest } from '../src/nlu.js';
import { setup } from './helpers.js';

test('dates are read in several shapes, house numbers are not', () => {
  for (const t of ['23 December', '23rd dec', 'December 23', '23/12', '23 दिसंबर', 'டிசம்பர் 23']) assert.deepEqual(parseDate(t), { d: 23, m: 12 }, t);
  assert.deepEqual(parseDate('23 tarikh'), { d: 23, m: null });
  assert.equal(parseDate('Flat 12/3, MG Road'), null);
  assert.ok(wantsSoonest('as soon as possible') && !wantsSoonest('jaldi nahi hai'));
});

test('each one leads to the right day, always waiting for a yes', async () => {
  const s = await setup();
  let n = 0;
  const say = async (...turns) => { const { id } = await s.mk('CUSTOMER_NOT_REACHABLE', n++); for (const t of turns) await s.svc.onCustomerMessage(id, t); return s.svc.convRow(id); };
  assert.equal((await say('23 December evening')).slots.date, '2026-12-23');
  const soon = await say('as soon as possible');
  assert.equal(soon.state, 'awaiting_confirm');
  assert.equal(soon.slots.date, '2026-12-21');
  assert.equal(soon.slots.slot, 'afternoon'); // the morning slot has passed
  assert.equal((await say('weekend')).state, 'collecting_slot'); // Saturday is 5 days away: not bookable yet
  assert.equal((await say('28 December')).state, 'collecting_slot');
  assert.equal(s.mock.state.writes.length, 0);
  await s.close();
});
