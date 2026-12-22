import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { TmsError } from '../src/tms.js';
import { render, firstKey } from '../src/compose.js';

const say = async (s, id, ...texts) => { for (const t of texts) await s.svc.onCustomerMessage(id, t); };

test('FR-09: a language guessed from the city gets a bilingual opener; a stated preference does not', async () => {
  const s = await setup();
  const base = s.mock.list.filter((e) => e.reason_code === 'CUSTOMER_NOT_REACHABLE');
  const mk = async (i, city, pref) => {
    const e = base[i]; const ev = { ...e, ndr_id: 'BL' + i, address: { ...e.address, city }, customer: { ...e.customer, preferred_language: pref } };
    const id = s.svc.ingest(ev, 'test'); await s.svc.firstContact(id); return { id, ev };
  };
  const ta = await mk(0, 'Coimbatore', null), taPref = await mk(1, 'Coimbatore', 'ta'), north = await mk(2, 'Jaipur', null), blr = await mk(3, 'Bengaluru', null);
  const first = (x) => s.bot(x.id)[0];
  const vars = (x) => ({ name: x.ev.customer.name.split(' ')[0], brand: x.ev.brand, item: x.ev.items[0].name, ops: s.cfg.opsContact });
  const key = firstKey('CUSTOMER_NOT_REACHABLE');
  assert.ok(/[\u0B80-\u0BFF]/.test(first(ta)) && first(ta).includes(render(key, 'en', vars(ta)).text), 'Tamil guess also gets English');
  assert.ok(/[\u0B80-\u0BFF]/.test(first(taPref)) && !first(taPref).includes(render(key, 'en', vars(taPref)).text), 'stated Tamil preference: Tamil only');
  assert.equal(first(north), render(key, 'hinglish', vars(north)).text, 'Hinglish guess is already mixed: unchanged');
  assert.ok(first(blr).includes(render(key, 'en', vars(blr)).text) && first(blr).includes(render(key, 'hinglish', vars(blr)).text), 'English guess also gets Hinglish');
  await say(s, ta.id, 'ஆமாம் நாளை மாலை சரி'); // customer answers in Tamil: language locks to Tamil
  assert.equal(s.svc.convRow(ta.id).language, 'ta');
  await s.close();
});

test('FR-34: after N failed tries the desk is alerted (needs attention), and the alert clears on success', async () => {
  const s = await setup();
  const { id, ev } = await s.mk();
  const real = s.tms.write.bind(s.tms);
  s.tms.write = async () => { throw new TmsError(503, 'DOWN', 'tms down'); };
  await say(s, id, 'kal shaam theek hai', 'haan');
  assert.equal(s.svc.convRow(id).needs_attention, 0, 'one failure is not an alert');
  for (let i = 0; i < 3; i++) { s.clock.t = new Date(s.clock.t.getTime() + 61000); await s.svc.tick(); }
  assert.equal(s.svc.convRow(id).needs_attention, 1);
  assert.ok(s.db.prepare("SELECT 1 FROM audit_log WHERE action='write_stuck'").get());
  assert.equal(s.writes(ev.awb).length, 0);
  s.tms.write = real;
  s.clock.t = new Date(s.clock.t.getTime() + 61000); await s.svc.tick();
  assert.equal(s.writes(ev.awb).length, 1);
  assert.equal(s.svc.convRow(id).needs_attention, 0);
  await s.close();
});

test('FR-33: a different re-attempt already held by the TMS is not overwritten; the same one goes through', async () => {
  const s = await setup();
  const a = await s.mk('CUSTOMER_NOT_REACHABLE', 0), b = await s.mk('CUSTOMER_NOT_REACHABLE', 1);
  Object.assign(s.mock.ships.get(a.ev.awb), { status: 'REATTEMPT_SCHEDULED', next_attempt: { date: '2026-12-23', slot: 'morning' } });
  Object.assign(s.mock.ships.get(b.ev.awb), { status: 'REATTEMPT_SCHEDULED', next_attempt: { date: '2026-12-22', slot: 'evening' } });
  await say(s, a.id, 'kal shaam theek hai', 'haan');
  assert.equal(s.writes(a.ev.awb).length, 0);
  assert.equal(s.svc.convRow(a.id).state, 'handed_to_ops');
  assert.equal(s.svc.convRow(a.id).outcome, 'conflicting_reattempt');
  assert.equal(s.svc.convRow(a.id).needs_attention, 1);
  await say(s, b.id, 'kal shaam theek hai', 'haan');
  assert.equal(s.writes(b.ev.awb).length, 1);
  await s.close();
});
