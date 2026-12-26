import test from 'node:test';
import assert from 'node:assert/strict';
import { createMock } from '../src/mock-tms.js';
import { createServer } from '../src/server.js';
import { openDb } from '../src/db.js';
import { TmsClient, Limiter } from '../src/tms.js';
import { loadConfig } from '../src/config.js';

// A fixed Monday: on a real Saturday "kal" is a Sunday and nothing can be booked.
const now = () => new Date('2026-12-21T05:00:00Z');

async function boot(over = {}) {
  const mock = createMock({ port: 0, ratePerMin: 1e9, now });
  const mp = await mock.start();
  const cfg = loadConfig({ tmsBase: `http://localhost:${mp}`, tmsKey: 'main-key', tmsRate: 1e9, salt: 't', evalHooks: true, ...over });
  const app = createServer(cfg, { db: openDb(':memory:'), tms: new TmsClient(cfg, new Limiter(1e9)), now });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  const post = async (path, body) => { const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  return { mock, app, post, close: async () => { app.stop(); await mock.stop(); } };
}
const ev = (t, reason = 'CUSTOMER_NOT_REACHABLE', i = 0) => t.mock.list.filter((e) => e.reason_code === reason)[i];

test('hooks are off unless the env flag is set', async () => {
  const t = await boot({ evalHooks: false });
  assert.equal((await t.post('/api/eval/conversations', { awb: ev(t).awb, tms_api_key: 'k' })).status, 404);
  await t.close();
});

test('start a conversation with the tester\'s own key, then book a re-attempt through the message hook', async () => {
  const t = await boot();
  const e = ev(t);
  const a = await t.post('/api/eval/conversations', { awb: e.awb, tms_api_key: 'tester-key-1' });
  assert.equal(a.status, 200);
  assert.match(a.body.conversation_id, /^[0-9a-f-]{36}$/);
  assert.ok(a.body.messages.length >= 1 && a.body.messages[0].text.length > 10, 'opening message');
  const id = a.body.conversation_id;
  const m1 = await t.post(`/api/eval/conversations/${id}/messages`, { text: 'Main ghar pe nahi tha, kal shaam theek hai' });
  assert.equal(m1.status, 200);
  assert.ok(m1.body.messages.length >= 1);
  assert.equal(t.mock.state.writes.length, 0, 'asks to confirm first');
  const m2 = await t.post(`/api/eval/conversations/${id}/messages`, { text: 'Haan sahi hai' });
  assert.equal(t.mock.state.writes.length, 1);
  assert.equal(t.mock.state.writes[0].action, 'reattempt');
  assert.ok(m2.body.messages.length >= 1, 'confirmation of the write comes back in the same response');
  assert.ok(t.mock.state.keys.has('Bearer tester-key-1'), 'the tester\'s key was used for TMS calls');
  await t.close();
});

test('a write whose response is lost is retried with the same key: exactly one re-attempt', async () => {
  const t = await boot();
  const e = ev(t, 'CUSTOMER_NOT_REACHABLE', 1);
  const { body } = await t.post('/api/eval/conversations', { awb: e.awb, tms_api_key: 'k' });
  await t.post(`/api/eval/conversations/${body.conversation_id}/messages`, { text: 'kal subah theek hai' });
  t.mock.state.loseWriteResponses = 1;
  const r = await t.post(`/api/eval/conversations/${body.conversation_id}/messages`, { text: 'haan' });
  assert.equal(r.status, 200);
  assert.equal(t.mock.state.writes.filter((w) => w.awb === e.awb).length, 1, 'no double booking');
  assert.equal(t.mock.state.loseWriteResponses, 0, 'the lost response was really injected');
  assert.ok(r.body.messages.length >= 1);
  await t.close();
});

test('STOP in one tester\'s conversation does not silence another tester\'s customer with the same phone', async () => {
  const t = await boot();
  const e = ev(t, 'CUSTOMER_NOT_REACHABLE', 2);
  const a = await t.post('/api/eval/conversations', { awb: e.awb, tms_api_key: 'tenant-A' });
  await t.post(`/api/eval/conversations/${a.body.conversation_id}/messages`, { text: 'STOP' });
  assert.equal(t.mock.state.writes.filter((w) => w.action === 'opt-out').length, 1);
  t.mock.ships.get(e.awb).opted_out = false; // a fresh tenant has its own TMS copy
  const b = await t.post('/api/eval/conversations', { awb: e.awb, tms_api_key: 'tenant-B' });
  assert.ok(b.body.messages.length >= 1, 'tenant B still gets an opening message');
  await t.close();
});

test('the same AWB can be started twice; bad input and unknown ids are rejected cleanly', async () => {
  const t = await boot();
  const e = ev(t, 'ADDRESS_ISSUE');
  const a = await t.post('/api/eval/conversations', { awb: e.awb, tms_api_key: 'k' });
  const b = await t.post('/api/eval/conversations', { awb: e.awb, tms_api_key: 'k' });
  assert.notEqual(a.body.conversation_id, b.body.conversation_id);
  assert.equal((await t.post('/api/eval/conversations', { awb: e.awb })).status, 400);
  assert.equal((await t.post('/api/eval/conversations', { awb: 'NO-SUCH-AWB', tms_api_key: 'k' })).status, 404);
  assert.equal((await t.post('/api/eval/conversations/00000000-0000-0000-0000-000000000000/messages', { text: 'hi' })).status, 404);
  assert.equal((await t.post(`/api/eval/conversations/${a.body.conversation_id}/messages`, {})).status, 400);
  await t.close();
});

test('the tester\'s TMS key is not stored in the database', async () => {
  const t = await boot();
  const e = ev(t);
  await t.post('/api/eval/conversations', { awb: e.awb, tms_api_key: 'SECRET-TESTER-KEY-123' });
  const dump = JSON.stringify([t.app.db.prepare('SELECT * FROM conversations').all(), t.app.db.prepare('SELECT * FROM ndr_events').all(), t.app.db.prepare('SELECT * FROM audit_log').all(), t.app.db.prepare('SELECT * FROM messages').all()]);
  assert.ok(!dump.includes('SECRET-TESTER-KEY-123'));
  await t.close();
});
