import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

// The local database can be wiped (free hosting restarts it). The TMS is the memory that survives,
// so a first message is only sent after asking it about the shipment.

test('customer already opted out in the TMS is never messaged, and is added to the local suppression list', async () => {
  const s = await setup();
  const ev = s.mock.list.filter((e) => e.reason_code === 'CUSTOMER_NOT_REACHABLE')[0];
  s.mock.ships.get(ev.awb).opted_out = true;
  const id = s.svc.ingest(ev, 'test'); await s.svc.firstContact(id);
  assert.equal(s.bot(id).length, 0);
  assert.equal(s.svc.convRow(id).state, 'opted_out');
  assert.ok(s.svc.isSuppressed(ev.customer.phone));
  await s.close();
});

test('an NDR already rescued in the TMS (re-attempt scheduled) is not contacted again after a reset', async () => {
  const s = await setup();
  const ev = s.mock.list[3];
  s.mock.ships.get(ev.awb).status = 'REATTEMPT_SCHEDULED';
  const id = s.svc.ingest(ev, 'test'); await s.svc.firstContact(id);
  assert.equal(s.bot(id).length, 0);
  assert.equal(s.svc.convRow(id).state, 'stale_closed');
  assert.equal(s.svc.convRow(id).outcome, 'already_resolved');
  await s.close();
});

test('if the TMS cannot be asked, nobody is contacted blind; the next tick contacts them', async () => {
  const s = await setup();
  const ev = s.mock.list[4];
  const real = s.tms.shipment.bind(s.tms);
  let down = true;
  s.tms.shipment = async (...a) => { if (down) throw Object.assign(new Error('boom'), { status: 503 }); return real(...a); };
  const id = s.svc.ingest(ev, 'test');
  await s.svc.tick();
  assert.equal(s.bot(id).length, 0);
  assert.equal(s.svc.convRow(id).state, 'new');
  down = false;
  await s.svc.tick();
  assert.equal(s.bot(id).length, 1);
  assert.equal(s.svc.convRow(id).state, 'contacted');
  await s.close();
});

test('with no spare TMS tokens first contact waits instead of spending the write reserve', async () => {
  const s = await setup();
  const ev = s.mock.list[6];
  const id = s.svc.ingest(ev, 'test');
  s.tms.limiter.pausedUntil = Date.now() + 60000; // no spare tokens right now
  await s.svc.firstContact(id);
  assert.equal(s.svc.convRow(id).state, 'new');
  s.tms.limiter.pausedUntil = 0;
  await s.svc.firstContact(id);
  assert.equal(s.svc.convRow(id).state, 'contacted');
  await s.close();
});

test('an AWB the TMS does not know (404, e.g. a demo chat) is still contacted', async () => {
  const s = await setup();
  const ev = { ...s.mock.list[7], ndr_id: 'DEMO-1', awb: 'NOPE-AWB-1' };
  const id = s.svc.ingest(ev, 'test'); await s.svc.firstContact(id);
  assert.equal(s.svc.convRow(id).state, 'contacted');
  await s.close();
});
