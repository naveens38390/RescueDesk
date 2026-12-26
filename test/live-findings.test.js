// Problems seen on the live site on 26 Dec 2026, when the TMS call budget was used up by background work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TmsClient, Limiter, TmsError } from '../src/tms.js';
import { loadConfig } from '../src/config.js';
import { setup } from './helpers.js';

test('never more than the limit in any 60 seconds, even just after a quiet period', async () => {
  let t = 0; const lim = new Limiter(30, () => t);
  const sent = [];
  for (; t < 300000; t += 500) while (lim.canTake()) { await lim.take(); sent.push(t); }
  for (const s of sent) assert.ok(sent.filter((x) => x >= s && x < s + 60000).length <= 30);
  assert.ok(sent.length >= 120, 'the budget is still used');
});

test('background work leaves the reserve; a customer call goes straight through', async () => {
  let t = 0; const lim = new Limiter(30, () => t);
  while (lim.canTake(10)) await lim.take(10);
  assert.equal(lim.tokens, 10);
  assert.ok(lim.waitFor(10) > 0);
  assert.equal(lim.waitFor(0), 0);
});

test('a call made while a customer waits gives up on time instead of blocking the chat', async () => {
  const lim = new Limiter(1);
  const c = new TmsClient(loadConfig({ tmsBase: 'http://x' }), lim, async () => new Response('{}', { status: 200 }));
  await c.pincode('560038');
  const t = Date.now();
  await assert.rejects(() => c.pincode('560038', { budgetMs: 300 }), (e) => e instanceof TmsError && e.code === 'NO_BUDGET');
  assert.ok(Date.now() - t < 1000);
});

test('opening a demo chat sends the first message before the chat is shown', async () => {
  const s = await setup();
  await s.svc.pollOnce();
  const id = await s.svc.startDemo();
  assert.equal(s.svc.convRow(id).state, 'contacted');
  assert.equal(s.bot(id).length, 1);
  await s.close();
});

test('with no TMS budget the demo says busy instead of opening an empty chat', async () => {
  const s = await setup();
  await s.svc.pollOnce();
  s.tms.shipment = async () => { throw new TmsError(429, 'NO_BUDGET', 'x'); };
  await assert.rejects(() => s.svc.startDemo(), /BUSY/);
  await s.close();
});

test('the one-minute check finds a new NDR in a couple of calls, not a walk of the whole feed', async () => {
  const s = await setup();
  await s.svc.pollOnce();
  const before = s.tms.calls;
  s.mock.list.push({ ...s.mock.list[0], ndr_id: 'NEW-1', awb: s.mock.list[0].awb });
  const r = await s.svc.pollLatest();
  assert.equal(r.added, 1);
  assert.ok(s.tms.calls - before <= 2, `${s.tms.calls - before} calls`);
  await s.close();
});
