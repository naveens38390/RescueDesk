import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup } from './helpers.js';
import { loadBrands } from '../src/brands.js';

const tmpConfig = (obj) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'brands-')), 'b.json'); fs.writeFileSync(f, JSON.stringify(obj)); return f; };
const forBrand = (s, brand) => s.mock.list.filter((e) => e.brand === brand && e.reason_code === 'CUSTOMER_NOT_REACHABLE')[0];

test('config validation: bad values and a missing opt_out are rejected at load', () => {
  assert.throws(() => loadBrands(tmpConfig({ brands: { X: { tone: 'rude' } } })), /tone/);
  assert.throws(() => loadBrands(tmpConfig({ brands: { X: { allowedActions: ['reattempt'] } } })), /opt_out/);
  assert.throws(() => loadBrands(tmpConfig({ brands: { X: { allowedActions: ['refund', 'opt_out'] } } })), /unknown/);
  assert.throws(() => loadBrands(tmpConfig({ brands: { X: { languages: ['fr'] } } })), /unknown/);
  assert.equal(loadBrands('/no/such/file.json').forBrand('Any').tone, 'friendly');
  assert.equal(loadBrands('config/brands.json').forBrand('Snitch').tone, 'formal');
});

test('formal tone: the opener addresses the customer as Sir/Madam instead of by first name', async () => {
  const s = await setup({ brands: loadBrands(tmpConfig({ brands: { Wakefit: { tone: 'formal' } } })) });
  const e = forBrand(s, 'Wakefit'); const id = s.svc.ingest({ ...e, ndr_id: 'F1', customer: { ...e.customer, preferred_language: 'en' } }, 't'); await s.svc.firstContact(id);
  const t = s.bot(id)[0]; assert.ok(t.includes('Sir/Madam') && !t.includes(e.customer.name.split(' ')[0]), t);
  await s.close();
});

test('a brand that disallows an action never offers it: prepaid and RTO go to the desk with no write', async () => {
  const s = await setup({ brands: loadBrands(tmpConfig({ brands: { Wakefit: { allowedActions: ['reattempt', 'opt_out'] } } })) });
  const e1 = s.mock.list.filter((e) => e.brand === 'Wakefit')[0], e2 = s.mock.list.filter((e) => e.brand === 'Wakefit')[1];
  const a = s.svc.ingest({ ...e1, ndr_id: 'A1' }, 't'), b = s.svc.ingest({ ...e2, ndr_id: 'A2' }, 't');
  await s.svc.firstContact(a); await s.svc.firstContact(b);
  await s.svc.onCustomerMessage(a, 'Send me a UPI link, I will pay now');
  await s.svc.onCustomerMessage(b, 'I never ordered this, return it');
  for (const [id, ev] of [[a, e1], [b, e2]]) {
    assert.equal(s.writes(ev.awb).length, 0);
    assert.equal(s.svc.convRow(id).state, 'handed_to_ops');
    assert.equal(s.svc.convRow(id).outcome, 'not_offered_for_brand');
    assert.equal(s.svc.convRow(id).needs_attention, 1);
  }
  await s.close();
});

test('an allowed action still works for the same brand, and STOP always works', async () => {
  const s = await setup({ brands: loadBrands(tmpConfig({ brands: { Wakefit: { allowedActions: ['reattempt', 'opt_out'] } } })) });
  const e = s.mock.list.filter((x) => x.brand === 'Wakefit' && x.reason_code === 'CUSTOMER_NOT_REACHABLE');
  const a = s.svc.ingest({ ...e[0], ndr_id: 'B1' }, 't'), b = s.svc.ingest({ ...e[1], ndr_id: 'B2' }, 't');
  await s.svc.firstContact(a); await s.svc.firstContact(b);
  await s.svc.onCustomerMessage(a, 'kal shaam theek hai'); await s.svc.onCustomerMessage(a, 'haan');
  assert.equal(s.writes(e[0].awb)[0].action, 'reattempt');
  await s.svc.onCustomerMessage(b, 'STOP');
  assert.equal(s.writes(e[1].awb)[0].action, 'opt-out');
  await s.close();
});

test('a brand limited to English and Hinglish never replies in Hindi script or Tamil', async () => {
  const s = await setup({ brands: loadBrands(tmpConfig({ brands: { Wakefit: { languages: ['en', 'hinglish'] } } })) });
  const e = s.mock.list.filter((x) => x.brand === 'Wakefit' && x.reason_code === 'CUSTOMER_NOT_REACHABLE');
  const a = s.svc.ingest({ ...e[0], ndr_id: 'L1', customer: { ...e[0].customer, preferred_language: 'ta' } }, 't');
  await s.svc.firstContact(a);
  assert.ok(!/[\u0B80-\u0BFF\u0900-\u097F]/.test(s.bot(a)[0]), 'opener has no Tamil or Devanagari');
  await s.svc.onCustomerMessage(a, 'நாளை மாலை சரி');
  assert.ok(!/[\u0B80-\u0BFF\u0900-\u097F]/.test(s.bot(a).slice(-1)[0]), s.bot(a).slice(-1)[0]);
  await s.close();
});
