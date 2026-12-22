import test from 'node:test';
import assert from 'node:assert/strict';
import { createMock } from '../src/mock-tms.js';
import { createServer } from '../src/server.js';
import { openDb } from '../src/db.js';
import { TmsClient, Limiter } from '../src/tms.js';
import { loadConfig } from '../src/config.js';

async function boot(clock) {
  const mock = createMock({ port: 0, ratePerMin: 1e9 });
  const mp = await mock.start();
  const cfg = loadConfig({ tmsBase: `http://localhost:${mp}`, tmsKey: 'k', tmsRate: 1e9, webhookSecret: 'sek', salt: 't' });
  let pincodeCalls = 0;
  const tms = new TmsClient(cfg, new Limiter(1e9));
  const orig = tms.pincode.bind(tms); tms.pincode = (...a) => { pincodeCalls++; return orig(...a); };
  const app = createServer(cfg, { db: openDb(':memory:'), tms, now: clock });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  const J = (path, o = {}) => fetch(base + path, { headers: { 'Content-Type': 'application/json', ...(o.headers || {}) }, ...o });
  const login = (pw, headers) => J('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ email: 'agent@example.test', password: pw }) });
  return { J, login, calls: () => pincodeCalls, close: async () => { app.stop(); await mock.stop(); } };
}

test('security headers are on every response, including static pages and errors', async () => {
  const t = await boot();
  for (const p of ['/console.html', '/api/health', '/nope', '/api/console/conversations']) {
    const r = await t.J(p);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', p);
    assert.equal(r.headers.get('x-frame-options'), 'DENY', p);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/, p);
  }
  await t.close();
});

test('login: 8 failures lock that client out, a different client is unaffected, success clears the count', async () => {
  const t = await boot();
  const a = { 'x-forwarded-for': '1.1.1.1' }, b = { 'x-forwarded-for': '2.2.2.2' };
  for (let i = 0; i < 8; i++) assert.equal((await t.login('bad', a)).status, 401);
  assert.equal((await t.login('agent123', a)).status, 429, 'even the right password is refused while locked');
  assert.equal((await t.login('agent123', b)).status, 200);
  for (let i = 0; i < 5; i++) await t.login('bad', b);
  assert.equal((await t.login('agent123', b)).status, 200);
  for (let i = 0; i < 7; i++) assert.equal((await t.login('bad', b)).status, 401, 'count restarted after the good login');
  await t.close();
});

test('session cookie: Secure behind https, absent on plain http', async () => {
  const t = await boot();
  assert.ok(!/Secure/.test((await t.login('agent123')).headers.get('set-cookie')));
  assert.match((await t.login('agent123', { 'x-forwarded-proto': 'https' })).headers.get('set-cookie'), /; Secure/);
  await t.close();
});

test('sessions expire after 24 hours', async () => {
  const clock = { t: new Date() };
  const t = await boot(() => clock.t);
  const cookie = (await t.login('agent123')).headers.get('set-cookie').split(';')[0];
  assert.equal((await t.J('/api/console/conversations', { headers: { Cookie: cookie } })).status, 200);
  clock.t = new Date(clock.t.getTime() + 25 * 3600 * 1000);
  assert.equal((await t.J('/api/console/conversations', { headers: { Cookie: cookie } })).status, 401);
  await t.close();
});

test('health checks are cached so an uptime monitor does not use TMS rate-limit tokens', async () => {
  const t = await boot();
  for (let i = 0; i < 5; i++) assert.equal((await (await t.J('/api/health')).json()).tms, 'reachable');
  assert.equal(t.calls(), 1);
  await t.close();
});
