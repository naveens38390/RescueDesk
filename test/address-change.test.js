// From a live chat on 27 Dec 2026: "doosra address" was not understood, then the bot went silent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wantsAddressChange } from '../src/nlu.js';
import { setup } from './helpers.js';

test('asking to change the address is recognised in all four languages', () => {
  for (const t of ['doosra address', 'mujhe Address change karna hai', 'I want to change my address', 'address galat hai',
    'पता बदलना है', 'दूसरा पता', 'முகவரி மாற்ற வேண்டும்', 'naya pata dena hai']) assert.ok(wantsAddressChange(t), t);
  for (const t of ['address change nahi karna', 'same address, kal shaam', "don't change the address", 'pata nahi', 'my address is correct'])
    assert.ok(!wantsAddressChange(t), t);
});

test('the live chat: no, then "doosra address", starts the address change', async () => {
  const s = await setup();
  const { id } = await s.mk();
  await s.svc.onCustomerMessage(id, 'kal subah');
  await s.svc.onCustomerMessage(id, 'Nahi');
  await s.svc.onCustomerMessage(id, 'doosra address');
  assert.equal(s.svc.convRow(id).state, 'collecting_address');
  await s.close();
});

test('after a handover the customer is told once that the team has the message', async () => {
  const s = await setup();
  const { id } = await s.mk();
  await s.svc.onCustomerMessage(id, 'qwerty');
  await s.svc.onCustomerMessage(id, 'zxcvb');
  assert.equal(s.svc.convRow(id).state, 'handed_to_ops');
  const before = s.bot(id).length;
  await s.svc.onCustomerMessage(id, 'Mujhe call nahi aaya');
  await s.svc.onCustomerMessage(id, 'Hello?');
  assert.equal(s.bot(id).length, before + 1);
  await s.close();
});
