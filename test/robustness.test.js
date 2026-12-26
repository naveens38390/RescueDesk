// Regression and hardening tests: opt-out in every state, crash recovery, roles, input limits, privacy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup } from './helpers.js';
import { createMock } from '../src/mock-tms.js';
import { createServer } from '../src/server.js';
import { createService } from '../src/service.js';
import { openDb } from '../src/db.js';
import { TmsClient, Limiter, TmsError } from '../src/tms.js';
import { loadConfig } from '../src/config.js';
import { purgeOld, backup, toCsv } from '../src/ops.js';
import { scrub } from '../src/log.js';
import { maskForLlm } from '../src/nlu.js';

const later = (s, sec) => { s.clock.t = new Date(s.clock.t.getTime() + sec * 1000); };
const say = async (s, id, ...turns) => { for (const t of turns) await s.svc.onCustomerMessage(id, t); };
const optOuts = (s, awb) => s.writes(awb).filter((w) => w.action === 'opt-out');

test('STOP after a resolution still opts the customer out, once', async () => {
  const s = await setup();
  const { id, ev } = await s.mk();
  await say(s, id, 'kal shaam', 'haan');
  assert.equal(s.svc.convRow(id).state, 'resolved_reattempt');
  await say(s, id, 'STOP', 'STOP');
  assert.equal(s.svc.convRow(id).state, 'opted_out');
  assert.equal(optOuts(s, ev.awb).length, 1);
  assert.ok(s.svc.isSuppressed(ev.customer.phone));
  const n = s.bot(id).length;
  await say(s, id, 'parso subah');
  assert.equal(s.bot(id).length, n, 'silent afterwards');
  await s.close();
});

test('STOP is honoured while a desk agent owns the chat, and after handoff', async () => {
  const s = await setup();
  const a = await s.mk('CUSTOMER_NOT_REACHABLE', 0), b = await s.mk('CUSTOMER_NOT_REACHABLE', 1);
  await s.svc.takeover(a.id, 'agent@example.test');
  await say(s, a.id, 'stop');
  assert.equal(optOuts(s, a.ev.awb).length, 1);
  await assert.rejects(s.svc.agentReply(a.id, 'agent@example.test', 'hello'), /OPTED_OUT/);
  later(s, 61 * 60); await s.svc.tick(); later(s, 121 * 60); await s.svc.tick();
  assert.equal(s.svc.convRow(b.id).state, 'handed_to_ops');
  await say(s, b.id, 'band karo');
  assert.equal(s.svc.convRow(b.id).state, 'opted_out');
  await s.close();
});

test('a write left in "sending" by a crash is resent with the same key after restart', async () => {
  const s = await setup();
  const { id, ev } = await s.mk();
  const real = s.tms.write.bind(s.tms);
  s.tms.write = async () => { throw new TmsError(503, 'DOWN', 'down'); };
  await say(s, id, 'kal shaam', 'haan');
  s.db.prepare("UPDATE tms_actions SET status='sending'").run();
  s.tms.write = real;
  const svc2 = createService({ cfg: s.cfg, db: s.db, tms: s.tms, now: () => s.clock.t });
  await svc2.tick();
  assert.equal(s.writes(ev.awb).length, 1);
  assert.equal(s.db.prepare('SELECT status FROM tms_actions').get().status, 'done');
  await s.close();
});

test('overlapping ticks send a queued write once and confirm once', async () => {
  const s = await setup();
  const { id, ev } = await s.mk();
  const real = s.tms.write.bind(s.tms);
  s.tms.write = async () => { throw new TmsError(503, 'DOWN', 'down'); };
  await say(s, id, 'kal shaam', 'haan');
  const before = s.bot(id).length;
  s.tms.write = real; later(s, 61);
  await Promise.all([s.svc.tick(), s.svc.tick(), s.svc.tick()]);
  assert.equal(s.writes(ev.awb).length, 1);
  assert.equal(s.bot(id).length, before + 1);
  await s.close();
});

test('with writes switched off the customer is told once, not on every tick', async () => {
  const s = await setup({ over: { writesEnabled: false } });
  const { id, ev } = await s.mk();
  await say(s, id, 'kal shaam', 'haan');
  const n = s.bot(id).length;
  for (let i = 0; i < 4; i++) { later(s, 61); await s.svc.tick(); }
  assert.equal(s.bot(id).length, n);
  assert.equal(s.writes(ev.awb).length, 0);
  s.svc.updateSettings('admin', { writes_enabled: true });
  later(s, 61); await s.svc.tick();
  assert.equal(s.writes(ev.awb).length, 1);
  await s.close();
});

test('a write that keeps failing stops retrying, goes to the desk, and can be retried by hand', async () => {
  const s = await setup({ over: { maxWriteAttempts: 3 } });
  const { id, ev } = await s.mk();
  const real = s.tms.write.bind(s.tms);
  s.tms.write = async () => { throw new TmsError(503, 'DOWN', 'down'); };
  await say(s, id, 'kal shaam', 'haan');
  for (let i = 0; i < 4; i++) { later(s, 3600); await s.svc.tick(); }
  const row = s.db.prepare('SELECT * FROM tms_actions').get();
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 3);
  assert.equal(s.svc.convRow(id).state, 'handed_to_ops');
  assert.ok(s.svc.status().alerts.some((a) => a.code === 'failed_writes'));
  s.tms.write = real;
  assert.equal((await s.svc.retryAction(row.id, 'agent@example.test')).status, 'done');
  assert.equal(s.writes(ev.awb).length, 1);
  await assert.rejects(s.svc.retryAction(row.id, 'agent@example.test'), /NOT_RETRYABLE/);
  await s.close();
});

test('malformed events are skipped or coerced, never crash the feed', async () => {
  const s = await setup();
  for (const bad of [null, {}, { ndr_id: 5, awb: 'x' }, { ndr_id: 'a' }]) assert.equal(s.svc.ingest(bad, 'poll'), null);
  const id = s.svc.ingest({ ndr_id: 'N1', awb: 'A1', customer: { name: { x: 1 } }, items: 'no', cod_amount: 'abc', attempted_at: 'junk' }, 'webhook');
  assert.ok(id);
  assert.ok(Date.parse(s.svc.convRow(id).attempted_at));
  await s.close();
});

test('settings are validated and survive a restart', async () => {
  const s = await setup();
  assert.throws(() => s.svc.updateSettings('admin', { reminder_delay_min: 0 }), /INVALID_SETTING/);
  assert.throws(() => s.svc.updateSettings('admin', { ops_contact: 'see http://evil.example' }), /INVALID_SETTING/);
  assert.throws(() => s.svc.updateSettings('admin', { __proto__x: 1 }), /INVALID_SETTING/);
  s.svc.updateSettings('admin', { reminder_delay_min: 15 });
  const cfg = { ...s.cfg, reminderMin: 60 };
  createService({ cfg, db: s.db, tms: s.tms });
  assert.equal(cfg.reminderMin, 15);
  await s.close();
});

test('retention removes personal data but keeps the opt-out', async () => {
  const s = await setup();
  const { id, ev } = await s.mk();
  await say(s, id, 'stop');
  s.db.prepare('UPDATE conversations SET resolved_at=? WHERE id=?').run('2026-01-01T00:00:00.000Z', id);
  assert.equal(purgeOld(s.db, 90, s.clock.t).anonymised, 1);
  const dump = JSON.stringify([s.db.prepare('SELECT * FROM ndr_events').all(), s.db.prepare('SELECT * FROM messages').all()]);
  assert.ok(!dump.includes(ev.customer.phone) && !dump.includes(ev.address.line1));
  assert.ok(s.svc.isSuppressed(ev.customer.phone));
  assert.equal(purgeOld(s.db, 90, s.clock.t).anonymised, 0);
  await s.close();
});

test('backup writes one readable copy a day and keeps only the newest', async () => {
  const s = await setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-'));
  for (let d = 1; d <= 4; d++) backup(s.db, dir, new Date(`2026-12-0${d}T00:00:00Z`), 2);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['rescuedesk-2026-12-03.db', 'rescuedesk-2026-12-04.db']);
  fs.rmSync(dir, { recursive: true, force: true });
  await s.close();
});

test('logs and LLM text carry no phone, email or pincode; CSV cannot run formulas', () => {
  const out = scrub('call +91 98765 43210 or a.b@x.com pin 560038 Bearer abc.def');
  assert.ok(!/98765|a\.b@x|560038|abc\.def/.test(out), out);
  assert.ok(!/43210|a@b\.com/.test(maskForLlm('mera number 98765 43210, mail a@b.com')));
  assert.match(toCsv([{ a: '=HYPERLINK("x")' }], ['a']), /"'=HYPERLINK\(""x""\)"/);
});

// ---------- over HTTP ----------
async function boot(over = {}) {
  const mock = createMock({ port: 0, ratePerMin: 1e9 });
  const mp = await mock.start();
  const cfg = loadConfig({ tmsBase: `http://localhost:${mp}`, tmsKey: 'k', tmsRate: 1e9, webhookSecret: 'sek', salt: 't', adminPassword: '', ...over });
  const app = createServer(cfg, { db: openDb(':memory:'), tms: new TmsClient(cfg, new Limiter(1e9)) });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  const J = (p, o = {}) => fetch(base + p, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers || {}) } });
  const login = async (who, pw) => { const r = await J('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: who + '@example.test', password: pw }) }); return { status: r.status, h: { Cookie: (r.headers.get('set-cookie') || '').split(';')[0] } }; };
  return { app, base, J, login, mock, close: async () => { app.stop(); await mock.stop(); } };
}

test('bad bodies are refused: too large, not JSON, not an object', async () => {
  const t = await boot();
  const post = (body) => t.J('/api/auth/login', { method: 'POST', body });
  assert.equal((await post(JSON.stringify({ email: 'x'.repeat(70000) }))).status, 413);
  assert.equal((await post('{oops')).status, 400);
  assert.equal((await post('null')).status, 400);
  assert.equal((await t.J('/', { method: 'DELETE' })).status, 405);
  await t.close();
});

test('cross-site requests are refused and logout ends the session', async () => {
  const t = await boot();
  const a = await t.login('agent', 'agent123');
  assert.equal((await t.J('/api/admin/poll', { method: 'POST', headers: { ...a.h, Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await t.J('/api/auth/me', { headers: a.h })).status, 200);
  await t.J('/api/auth/logout', { method: 'POST', headers: a.h });
  assert.equal((await t.J('/api/auth/me', { headers: a.h })).status, 401);
  await t.close();
});

test('roles: export needs a lead, settings need an admin that exists only with ADMIN_PASSWORD', async () => {
  const t = await boot();
  const agent = await t.login('agent', 'agent123'), lead = await t.login('lead', 'lead123');
  assert.equal((await t.J('/api/console/export.csv', { headers: agent.h })).status, 403);
  const csv = await t.J('/api/console/export.csv', { headers: lead.h });
  assert.equal(csv.status, 200);
  assert.match(await csv.text(), /^awb,brand/);
  assert.equal((await t.J('/api/admin/settings', { headers: lead.h })).status, 403);
  assert.equal((await t.login('admin', 'admin12345!')).status, 401);
  await t.close();

  const u = await boot({ adminPassword: 'a-long-admin-pass' });
  const admin = await u.login('admin', 'a-long-admin-pass');
  const r = await u.J('/api/admin/settings', { method: 'POST', headers: admin.h, body: JSON.stringify({ handoff_delay_min: 30 }) });
  assert.equal((await r.json()).handoff_delay_min, 30);
  assert.equal((await u.J('/api/admin/settings', { method: 'POST', headers: admin.h, body: '{"handoff_delay_min":"x"}' })).status, 400);
  await u.close();
});

test('console extras: status, brand filter, SLA flag, promise-blocked desk reply, message rate limit', async () => {
  const t = await boot();
  t.app.svc.ingest(t.mock.list[0], 'poll');
  const { id } = await (await t.J('/api/demo/new', { method: 'POST', body: '{}' })).json();
  const a = await t.login('agent', 'agent123');
  const get = async (p) => (await t.J(p, { headers: a.h })).json();
  const st = await get('/api/console/status');
  assert.ok(Array.isArray(st.alerts) && st.queued === 0);
  const brand = t.mock.list[0].brand;
  assert.equal((await get('/api/metrics?brand=' + encodeURIComponent(brand))).total, 1);
  assert.equal((await get('/api/metrics?brand=nope')).total, 0);
  const [row] = await get('/api/console/conversations');
  assert.equal(typeof row.sla_breached, 'boolean');
  await t.J(`/api/console/conversations/${id}/takeover`, { method: 'POST', headers: a.h });
  const r = await t.J(`/api/console/conversations/${id}/messages`, { method: 'POST', headers: a.h, body: JSON.stringify({ text: 'We will give you a refund' }) });
  assert.equal(r.status, 422);
  const chat = await (await t.J('/api/chat/' + id)).json();
  assert.ok(chat.messages.every((m) => !('intent' in m)));
  let last;
  for (let i = 0; i < 31; i++) last = await t.J(`/api/chat/${id}/messages`, { method: 'POST', body: JSON.stringify({ text: 'hi ' + i }) });
  assert.equal(last.status, 429);
  await t.close();
});

test('a customer with two parcels: STOP on one silences both, with no repeated blocked sends', async () => {
  const s = await setup();
  const a = await s.mk('CUSTOMER_NOT_REACHABLE', 0), b = await s.mk('CUSTOMER_NOT_REACHABLE', 1);
  s.db.prepare('UPDATE ndr_events SET customer_phone=? WHERE ndr_id=?').run(a.ev.customer.phone, b.ev.ndr_id);
  await say(s, a.id, 'stop');
  later(s, 61 * 60);
  for (let i = 0; i < 3; i++) await s.svc.tick();
  assert.equal(s.svc.convRow(b.id).state, 'opted_out');
  assert.equal(s.bot(b.id).length, 1);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='blocked_send'").get().n, 0);
  await s.close();
});
