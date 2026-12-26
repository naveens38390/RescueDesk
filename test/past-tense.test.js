import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/nlu.js';
import { setup } from './helpers.js';

test('a statement about the past gives no day and no slot', () => {
  for (const t of ['kal shaam ghar pe nahi tha', 'कल शाम मैं घर पर नहीं था', 'main kal ghar pe nahi thi', 'aaj subah main bahar tha', 'I was not home yesterday evening', "I wasn't at home today"]) {
    const p = parse(t);
    assert.equal(p.day, null, t); assert.equal(p.slot, null, t); assert.ok(p.pastOnly, t);
  }
});

test('the wanted day is still read when it comes with a past statement', () => {
  const cases = [['Main ghar pe nahi tha, kal shaam theek hai', 1, 'evening'], ['main ghar pe nahi tha kal shaam theek hai', 1, 'evening'],
    ['kal nahi tha lekin parso subah aana', 2, 'morning'], ['I was out yesterday, come tomorrow morning', 1, 'morning'],
    ['कल घर पर नहीं था, कल शाम ठीक है', 1, 'evening'], ['kal shaam', 1, 'evening'], ['deliver the parcel kal', 1, null]];
  for (const [t, day, slot] of cases) { const p = parse(t); assert.equal(p.day, day, t); assert.equal(p.slot, slot, t); }
});

test('the bot asks which day, books nothing and does not count it as not understood', async () => {
  const s = await setup();
  const { id, ev } = await s.mk();
  await s.svc.onCustomerMessage(id, 'kal shaam ghar pe nahi tha');
  await s.svc.onCustomerMessage(id, 'कल मैं घर पर नहीं था');
  const c = s.svc.convRow(id);
  assert.equal(c.state, 'collecting_slot'); assert.equal(c.miss_count, 0);
  await s.svc.onCustomerMessage(id, 'haan');
  assert.equal(s.writes(ev.awb).length, 0, 'a yes after this must not book anything');
  await s.close();
});
