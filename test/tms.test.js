import test from 'node:test';
import assert from 'node:assert/strict';
import { TmsClient, Limiter, idemKey, TmsError } from '../src/tms.js';
import { loadConfig } from '../src/config.js';

test('idempotency key is stable regardless of key order', () => {
  assert.equal(idemKey('A', 'reattempt', { date: 'd', slot: 's' }), idemKey('A', 'reattempt', { slot: 's', date: 'd' }));
  assert.notEqual(idemKey('A', 'reattempt', { date: 'd', slot: 's' }), idemKey('A', 'reattempt', { date: 'd', slot: 'x' }));
});
test('5xx is retried with the same Idempotency-Key, 4xx is not retried', async () => {
  const seen = [];
  let n = 0;
  const fakeFetch = async (url, o) => {
    seen.push(o.headers['Idempotency-Key']);
    n++;
    if (n < 3) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const c = new TmsClient(loadConfig({ tmsBase: 'http://x', tmsRate: 1e9 }), new Limiter(1e9), fakeFetch);
  const r = await c.write('rto', 'AWB1', { reason: 'x' }, 'KEY1');
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(seen, ['KEY1', 'KEY1', 'KEY1']);
  const f2 = async () => new Response(JSON.stringify({ error: { code: 'BAD_DATE', message: 'no' } }), { status: 422 });
  const c2 = new TmsClient(loadConfig({ tmsBase: 'http://x', tmsRate: 1e9 }), new Limiter(1e9), f2);
  await assert.rejects(() => c2.write('reattempt', 'A', {}, 'K'), (e) => e instanceof TmsError && e.code === 'BAD_DATE');
  assert.equal(c2.calls, 1);
});
test('429 pauses all calls for Retry-After', async () => {
  let n = 0; const times = [];
  const f = async () => { times.push(Date.now()); n++; return n === 1 ? new Response('{}', { status: 429, headers: { 'Retry-After': '1' } }) : new Response('{"ok":1}', { status: 200 }); };
  const c = new TmsClient(loadConfig({ tmsBase: 'http://x', tmsRate: 1e9 }), new Limiter(1e9), f);
  await c.shipment('A');
  assert.ok(times[1] - times[0] >= 900, `waited ${times[1] - times[0]}ms`);
});
test('limiter never allows more than the per-minute budget in a burst', async () => {
  let t = 0; const lim = new Limiter(30, () => t);
  let granted = 0;
  for (let i = 0; i < 30; i++) { await lim.take(); granted++; }
  assert.equal(granted, 30);
  assert.ok(lim.tokens < 1);
});
test('poller leaves tokens free for writes (reserve)', async () => {
  let t = 0; const lim = new Limiter(30, () => t);
  let polled = 0;
  // drain with reserve 10: only 20 tokens can go to the poller
  for (let i = 0; i < 20; i++) { await lim.take(10); polled++; }
  assert.ok(lim.tokens >= 10 - 1e-9, `tokens left ${lim.tokens}`);
  await lim.take(0); // a write still gets through immediately
  assert.equal(polled, 20);
});
