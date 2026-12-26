import test from 'node:test';
import assert from 'node:assert/strict';
import { createMock } from '../src/mock-tms.js';
import { createServer } from '../src/server.js';
import { openDb } from '../src/db.js';
import { TmsClient, Limiter } from '../src/tms.js';
import { loadConfig } from '../src/config.js';

async function boot() {
  const clock = { t: new Date('2026-12-21T05:00:00Z') };
  const mock = createMock({ port: 0, ratePerMin: 1e9, now: () => clock.t });
  const mp = await mock.start();
  const cfg = loadConfig({ tmsBase: `http://localhost:${mp}`, tmsKey: 'k', tmsRate: 1e9, salt: 't' });
  const app = createServer(cfg, { db: openDb(':memory:'), tms: new TmsClient(cfg, new Limiter(1e9)), now: () => clock.t });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  const J = (path, o = {}) => fetch(base + path, { headers: { 'Content-Type': 'application/json', ...(o.headers || {}) }, ...o });
  const lr = await J('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'agent@example.test', password: 'agent123' }) });
  const H = { Cookie: lr.headers.get('set-cookie').split(';')[0] };
  const get = async (p) => (await J(p, { headers: H })).json();
  return { clock, mock, app, get, close: async () => { app.stop(); await mock.stop(); } };
}
const minsAgo = (t, m) => new Date(t.getTime() - m * 60000).toISOString();

test('FR-39: metrics split by brand and language, and the splits add up to the totals', async () => {
  const t = await boot();
  const evs = t.mock.list.slice(0, 12);
  const ids = evs.map((e) => t.app.svc.ingest(e, 'test'));
  await t.app.svc.tick();
  await t.app.svc.onCustomerMessage(ids[0], 'kal shaam theek hai'); await t.app.svc.onCustomerMessage(ids[0], 'haan');
  const m = await t.get('/api/metrics');
  assert.equal(m.rescued, 1);
  for (const k of ['by_brand', 'by_language']) {
    assert.equal(m[k].reduce((a, r) => a + r.total, 0), m.total, k);
    assert.equal(m[k].reduce((a, r) => a + r.contacted, 0), m.contacted, k);
    assert.equal(m[k].reduce((a, r) => a + r.rescued, 0), 1, k);
  }
  const brand = evs[0].brand;
  assert.equal(m.by_brand.find((r) => r.key === brand).rescued, 1);
  assert.ok(m.by_brand.find((r) => r.key === brand).cost_per_rescue_inr > 0);
  await t.close();
});

test('FR-36: age filter splits conversations by time since the failed attempt', async () => {
  const t = await boot();
  const old = { ...t.mock.list[0], attempted_at: minsAgo(t.clock.t, 3000) }, fresh = { ...t.mock.list[1], ndr_id: 'FRESH1', attempted_at: minsAgo(t.clock.t, 20) }, mid = { ...t.mock.list[2], ndr_id: 'MID1', attempted_at: minsAgo(t.clock.t, 5 * 60) };
  [old, fresh, mid].forEach((e) => t.app.svc.ingest(e, 'test'));
  const ids = async (age) => (await t.get('/api/console/conversations?age=' + age)).map((r) => r.ndr_id ?? r.customer_name);
  assert.equal((await t.get('/api/console/conversations?age=lt1h')).length, 1);
  assert.equal((await t.get('/api/console/conversations?age=1h-24h')).length, 1);
  assert.equal((await t.get('/api/console/conversations?age=gt24h')).length, 1);
  assert.equal((await t.get('/api/console/conversations')).length, 3);
  await t.close();
});

test('FR-37: the conversation shows a first-contact SLA: running, met, breached', async () => {
  const t = await boot();
  const run = { ...t.mock.list[3], ndr_id: 'SLA-RUN', attempted_at: minsAgo(t.clock.t, 10) };
  const late = { ...t.mock.list[4], ndr_id: 'SLA-LATE', attempted_at: minsAgo(t.clock.t, 90) };
  const idRun = t.app.svc.ingest(run, 'test'), idLate = t.app.svc.ingest(late, 'test');
  let d = await t.get('/api/console/conversations/' + idRun);
  assert.equal(d.sla.status, 'running'); assert.equal(d.sla.minutes, 10);
  d = await t.get('/api/console/conversations/' + idLate);
  assert.equal(d.sla.status, 'breached');
  await t.app.svc.firstContact(idRun);
  d = await t.get('/api/console/conversations/' + idRun);
  assert.equal(d.sla.status, 'met');
  await t.app.svc.firstContact(idLate);
  d = await t.get('/api/console/conversations/' + idLate);
  assert.equal(d.sla.status, 'breached'); assert.equal(d.sla.minutes, 90);
  await t.close();
});

test('M4: the shipment timeline lists every event in order: failure, ingest, messages, TMS write, state changes, takeover', async () => {
  const t = await boot();
  const ev = { ...t.mock.list[5], ndr_id: 'TL1', attempted_at: minsAgo(t.clock.t, 10) };
  const id = t.app.svc.ingest(ev, 'webhook');
  await t.app.svc.firstContact(id);
  await t.app.svc.onCustomerMessage(id, 'kal shaam theek hai'); await t.app.svc.onCustomerMessage(id, 'haan');
  await t.app.svc.takeover(id, 'agent@example.test');
  const d = await t.get('/api/console/conversations/' + id);
  const titles = d.timeline.map((x) => x.title);
  const at = (re) => titles.findIndex((x) => re.test(x));
  for (const re of [/Delivery failed/, /NDR received/, /^Bot:/, /^Customer: kal shaam/, /TMS write queued: reattempt/, /TMS write succeeded: reattempt/, /State: .* to resolved_reattempt/, /takeover by agent@example.test/]) assert.ok(at(re) >= 0, 'missing ' + re);
  assert.ok(at(/Delivery failed/) < at(/NDR received/) && at(/TMS write queued/) < at(/TMS write succeeded/));
  assert.deepEqual(d.timeline.map((x) => x.at), [...d.timeline.map((x) => x.at)].sort(), 'chronological');
  assert.ok(d.timeline.find((x) => /NDR received/.test(x.title)).detail.includes('webhook'));
  await t.close();
});
