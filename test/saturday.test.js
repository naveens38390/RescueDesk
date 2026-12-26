// On a Saturday "tomorrow" is a Sunday, so no message or quick reply may suggest it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { render, LANGS } from '../src/compose.js';
import { parse } from '../src/nlu.js';
import { setup } from './helpers.js';

const BAD = /"(tomorrow evening|kal shaam|कल शाम|நாளை மாலை)"/;

test('Saturday examples and quick replies name a day that can be booked, in every language', () => {
  for (const lang of LANGS) {
    for (const key of ['first_not_reachable', 'clarify', 'ask_day']) {
      const r = render(key, lang, { name: 'A', brand: 'B', item: 'C', slot: 'x', ops: 'o', tomorrowIsSunday: true });
      assert.doesNotMatch(r.text, BAD, `${lang} ${key}`);
      for (const chip of r.chips || []) assert.equal(parse(chip).day, 2, `${lang} ${key}: ${chip}`);
    }
  }
});

test('the opening message changes on Saturday only, and its example is accepted', async () => {
  const monday = await setup();
  assert.match(monday.bot((await monday.mk()).id)[0], /kal shaam|tomorrow evening|कल शाम|நாளை மாலை/);
  await monday.close();

  const s = await setup();
  s.clock.t = new Date('2026-12-26T05:00:00Z'); // Saturday 10:30 IST
  const { id } = await s.mk();
  assert.doesNotMatch(s.bot(id)[0], BAD);
  await s.svc.onCustomerMessage(id, s.bot(id)[0].match(/"([^"]+)"/)[1]);
  assert.equal(s.svc.convRow(id).state, 'awaiting_confirm');
  await s.close();
});
