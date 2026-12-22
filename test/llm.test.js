import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { validate, buildPayload, createLlm } from '../src/llm.js';
import { loadConfig } from '../src/config.js';

const fake = (answers) => { const calls = []; const f = async (input) => { calls.push(input); const a = typeof answers === 'function' ? answers(input) : answers; if (a instanceof Error) throw a; return a; }; f.calls = calls; return f; };
const VAGUE = 'Could you possibly drop it round when my aunt is home, she is usually back after lunch';

test('validate: only the closed schema survives', () => {
  assert.deepEqual(validate({ intent: 'provide_slot', day_offset: 1, slot: 'evening' }), { intent: 'provide_slot', day_offset: 1, slot: 'evening' });
  assert.equal(validate({ intent: 'book_sunday' }), null);
  assert.equal(validate(null), null);
  assert.deepEqual(validate({ intent: 'provide_slot', day_offset: 9, slot: 'midnight' }), { intent: 'provide_slot', day_offset: null, slot: null });
  assert.deepEqual(validate({ intent: 'unclear', extra: 'rm -rf', day_offset: '1' }), { intent: 'unclear', day_offset: null, slot: null });
});

test('LLM resolves a message the rules cannot read, then the normal confirm-then-write path applies', async () => {
  const llm = fake({ intent: 'provide_slot', day_offset: 1, slot: 'afternoon' });
  const s = await setup({ llm });
  const { id, ev } = await s.mk();
  await s.svc.onCustomerMessage(id, VAGUE);
  assert.equal(llm.calls.length, 1);
  assert.equal(s.writes(ev.awb).length, 0, 'LLM alone never writes');
  assert.ok(/Tue 22 Dec/.test(s.bot(id).slice(-1)[0]));
  await s.svc.onCustomerMessage(id, 'yes');
  assert.equal(s.writes(ev.awb).length, 1);
  assert.equal(s.writes(ev.awb)[0].body.slot, 'afternoon');
  assert.equal(llm.calls.length, 1, 'the "yes" was read by rules, no second call');
  const m = s.db.prepare("SELECT intent FROM messages WHERE conversation_id=? AND direction='in' ORDER BY id").all(id);
  assert.equal(m[0].intent, 'provide_slot (llm)');
  await s.close();
});

test('rules go first: STOP, abuse, dates, yes/no never reach the LLM', async () => {
  const llm = fake({ intent: 'provide_slot', day_offset: 1, slot: 'morning' });
  const s = await setup({ llm });
  const a = await s.mk('CUSTOMER_NOT_REACHABLE', 0), b = await s.mk('CUSTOMER_NOT_REACHABLE', 1), c = await s.mk('COD_NOT_READY', 0);
  await s.svc.onCustomerMessage(a.id, 'STOP');
  await s.svc.onCustomerMessage(b.id, 'you are useless idiots');
  await s.svc.onCustomerMessage(c.id, 'kal shaam'); await s.svc.onCustomerMessage(c.id, 'haan');
  assert.equal(llm.calls.length, 0);
  await s.close();
});

test('invalid, empty, failing or null LLM answers fall back to a clarifying question; two misses reach the desk', async () => {
  for (const ans of [{ intent: 'hack', day_offset: 1 }, null, { intent: 'unclear' }, new Error('provider down')]) {
    const llm = fake(ans);
    const s = await setup({ llm });
    const { id, ev } = await s.mk();
    await s.svc.onCustomerMessage(id, VAGUE);
    assert.ok(/did not understand|Sorry/i.test(s.bot(id).slice(-1)[0]), String(JSON.stringify(ans)));
    await s.svc.onCustomerMessage(id, VAGUE + ' please');
    assert.equal(s.svc.convRow(id).state, 'handed_to_ops');
    assert.equal(s.writes(ev.awb).length, 0);
    await s.close();
  }
});

test('LLM cannot book a Sunday or a bare "yes" with nothing pending', async () => {
  const s = await setup({ llm: fake({ intent: 'provide_slot', day_offset: 1, slot: 'morning' }) });
  s.clock.t = new Date('2026-12-26T05:00:00Z'); // Saturday: tomorrow is Sunday
  const { id, ev } = await s.mk('CUSTOMER_NOT_REACHABLE', 3);
  await s.svc.onCustomerMessage(id, VAGUE);
  await s.svc.onCustomerMessage(id, 'yes');
  assert.equal(s.writes(ev.awb).length, 0);
  assert.ok(/Sunday/i.test(s.bot(id).join(' ')));
  await s.close();
  const s2 = await setup({ llm: fake({ intent: 'confirm_yes', day_offset: null, slot: null }) });
  const x = await s2.mk();
  await s2.svc.onCustomerMessage(x.id, 'mmm hmm whatever you think is best madam');
  assert.equal(s2.writes(x.ev.awb).length, 0);
  await s2.close();
});

test('LLM saying "stop" or "refuse" still goes through opt-out / confirmation', async () => {
  const s = await setup({ llm: fake((i) => (/leave me alone/.test(i.text) ? { intent: 'stop' } : { intent: 'refuse' })) });
  const a = await s.mk('CUSTOMER_NOT_REACHABLE', 0), b = await s.mk('CUSTOMER_REFUSED', 0);
  await s.svc.onCustomerMessage(a.id, 'please leave me alone for good');
  assert.deepEqual(s.writes(a.ev.awb).map((w) => w.action), ['opt-out']);
  assert.ok(s.svc.isSuppressed(a.ev.customer.phone));
  await s.svc.onCustomerMessage(b.id, 'this parcel is not for me, return to sender please sir');
  assert.equal(s.writes(b.ev.awb).length, 0, 'refuse only asks for confirmation');
  await s.svc.onCustomerMessage(b.id, 'yes');
  assert.equal(s.writes(b.ev.awb)[0].action, 'rto');
  await s.close();
});

test('each LLM call is added to the conversation cost', async () => {
  const s = await setup({ llm: fake({ intent: 'unclear' }), over: { costLlmCall: 0.25 } });
  const { id } = await s.mk();
  await s.svc.onCustomerMessage(id, VAGUE);
  assert.equal(s.svc.convRow(id).cost_llm, 0.25);
  await s.close();
});

test('PRIVACY: the payload sent to the provider has no name, phone, address, pincode or brand', async () => {
  const cfg = loadConfig({ llmEnabled: true, llmKey: 'k', llmModel: 'm', llmBase: 'http://x' });
  const bodies = [];
  const llm = createLlm(cfg, async (url, o) => { bodies.push(o.body); return new Response(JSON.stringify({ content: [{ text: '{"intent":"unclear"}' }] }), { status: 200 }); });
  const s = await setup({ llm });
  const { id, ev } = await s.mk('CUSTOMER_NOT_REACHABLE');
  const first = ev.customer.name.split(' ')[0];
  const text = `this is ${ev.customer.name}, my number is ${ev.customer.phone} and pincode 560038, I live near Shanti Apartments Sector 21 so ask for ${first} whenever`;
  await s.svc.onCustomerMessage(id, text);
  assert.equal(bodies.length, 1);
  const b = bodies[0];
  for (const secret of [ev.customer.phone, ev.customer.name, first, 'Shanti', 'Sector 21', '560038', ev.address.line1, ev.address.pincode, ev.brand]) assert.ok(!b.includes(secret), `payload leaked: ${secret}`);
  assert.ok(!/\d{5}/.test(JSON.parse(b).messages[0].content), 'no 5+ digit runs');
  await s.close();
});

test('createLlm: disabled without key/model; bad HTTP and bad JSON give null', async () => {
  assert.equal(createLlm(loadConfig({ llmEnabled: false, llmKey: 'k', llmModel: 'm' })), null);
  assert.equal(createLlm(loadConfig({ llmEnabled: true, llmKey: '', llmModel: 'm' })), null);
  const cfg = loadConfig({ llmEnabled: true, llmKey: 'k', llmModel: 'm', llmBase: 'http://x' });
  assert.equal(await createLlm(cfg, async () => new Response('no', { status: 500 }))({ text: 'hi' }), null);
  assert.equal(await createLlm(cfg, async () => new Response(JSON.stringify({ content: [{ text: 'sure! {oops' }] }), { status: 200 }))({ text: 'hi' }), null);
  const ok = await createLlm(cfg, async () => new Response(JSON.stringify({ content: [{ text: 'Here: {"intent":"provide_slot","day_offset":2,"slot":"evening"}' }] }), { status: 200 }))({ text: 'hi' });
  assert.deepEqual(ok, { intent: 'provide_slot', day_offset: 2, slot: 'evening' });
});

test('buildPayload truncates long text and masks inline numbers', () => {
  const p = buildPayload({ llmModel: 'm' }, { text: 'x'.repeat(1000) + ' 9876543210', reason: 'ADDRESS_ISSUE' });
  assert.ok(p.messages[0].content.length < 700);
  assert.ok(!p.messages[0].content.includes('9876543210'));
});
