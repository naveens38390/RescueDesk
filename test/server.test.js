import test from 'node:test';
import assert from 'node:assert/strict';
import { createMock } from '../src/mock-tms.js';
import { createServer } from '../src/server.js';
import { openDb } from '../src/db.js';
import { TmsClient, Limiter } from '../src/tms.js';
import { loadConfig } from '../src/config.js';

// A fixed Monday: on a real Saturday "kal" is a Sunday and nothing can be booked.
const now = () => new Date('2026-12-21T05:00:00Z');

async function boot() {
  const mock = createMock({ port: 0, ratePerMin: 1e9, now });
  const mp = await mock.start();
  const cfg = loadConfig({ tmsBase: `http://localhost:${mp}`, tmsKey: 'k', tmsRate: 1e9, webhookSecret: 'sek', salt: 't' });
  const app = createServer(cfg, { db: openDb(':memory:'), tms: new TmsClient(cfg, new Limiter(1e9)), now });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  const J = (path, o = {}) => fetch(base + path, { headers: { 'Content-Type': 'application/json', ...(o.headers || {}) }, ...o });
  return { mock, app, base, J, close: async () => { app.stop(); await mock.stop(); } };
}
const login = async (J) => { const r = await J('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'agent@example.test', password: 'agent123' }) }); return { Cookie: r.headers.get('set-cookie').split(';')[0] }; };

test('console routes need a login; wrong password is refused', async () => {
  const t = await boot();
  assert.equal((await t.J('/api/console/conversations')).status, 401);
  assert.equal((await t.J('/api/metrics')).status, 401);
  assert.equal((await t.J('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: 'agent@example.test', password: 'nope' }) })).status, 401);
  await t.close();
});
test('webhook: secret required, duplicate ignored, bad body rejected', async () => {
  const t = await boot();
  const ev = t.mock.list[0];
  assert.equal((await t.J('/api/webhooks/ndr', { method: 'POST', body: JSON.stringify(ev) })).status, 401);
  const h = { 'x-webhook-secret': 'sek' };
  const a = await (await t.J('/api/webhooks/ndr', { method: 'POST', headers: h, body: JSON.stringify({ event: 'ndr.created', data: ev }) })).json();
  const b = await (await t.J('/api/webhooks/ndr', { method: 'POST', headers: h, body: JSON.stringify(ev) })).json();
  assert.equal(a.duplicate, false); assert.equal(b.duplicate, true);
  assert.equal((await t.J('/api/webhooks/ndr', { method: 'POST', headers: h, body: '{}' })).status, 400);
  await t.close();
});
test('chat over HTTP: customer message, console view, takeover, agent reply, metrics', async () => {
  const t = await boot();
  t.app.svc.ingest(t.mock.list[0], 'poll');
  const { id } = await (await t.J('/api/demo/new', { method: 'POST', body: '{}' })).json();
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal((await t.J(`/api/chat/${id}/messages`, { method: 'POST', body: JSON.stringify({ text: '  ' }) })).status, 400);
  await t.J(`/api/chat/${id}/messages`, { method: 'POST', body: JSON.stringify({ text: 'kal shaam' }) });
  const chat = await (await t.J(`/api/chat/${id}`)).json();
  assert.ok(chat.messages.some((m) => /sahi|correct|सही/i.test(m.text)));
  const c = await login(t.J);
  const list = await (await t.J('/api/console/conversations?active=1', { headers: c })).json();
  assert.ok(list.length === 1 && /^\*{6}\d{4}$/.test(list[0].customer_phone), 'phone is masked');
  const detail = await (await t.J(`/api/console/conversations/${id}`, { headers: c })).json();
  assert.ok(!('items' in detail) && !JSON.stringify(detail).match(/\b\d{10}\b/), 'no raw phone in console detail');
  assert.equal((await t.J(`/api/console/conversations/${id}/messages`, { method: 'POST', headers: c, body: JSON.stringify({ text: 'hi' }) })).status, 409); // must take over first
  assert.equal((await t.J(`/api/console/conversations/${id}/takeover`, { method: 'POST', headers: c })).status, 200);
  assert.equal((await t.J(`/api/console/conversations/${id}/messages`, { method: 'POST', headers: c, body: JSON.stringify({ text: 'Hello from the desk' }) })).status, 200);
  const m = await (await t.J('/api/metrics', { headers: c })).json();
  assert.equal(m.contacted, 1);
  await t.close();
});
test('static files are served from web/ only (no path traversal)', async () => {
  const t = await boot();
  assert.equal((await fetch(t.base + '/chat.html')).status, 200);
  assert.equal((await fetch(t.base + '/console.html')).status, 200);
  assert.equal((await fetch(t.base + '/..%2f..%2fpackage.json')).status, 404);
  assert.equal((await fetch(t.base + '/%2e%2e/package.json')).status, 404);
  await t.close();
});
test('the page that shows customer text builds DOM with textContent, not innerHTML', async () => {
  const fs = await import('node:fs');
  for (const f of ['web/chat.html', 'web/console.html']) {
    const src = fs.readFileSync(f, 'utf8');
    const bad = src.split('\n').filter((l) => /\.innerHTML\s*=\s*[^'"\s]/.test(l) && !/innerHTML\s*=\s*''/.test(l));
    assert.deepEqual(bad.filter((l) => /m\.text|\.text|last_text/.test(l)), [], f);
  }
});
