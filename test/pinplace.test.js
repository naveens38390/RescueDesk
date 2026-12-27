// From a live chat on 27 Dec 2026: a Greater Noida address was accepted with a Delhi pincode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { placeMismatch } from '../src/pinplace.js';
import { setup } from './helpers.js';

test('a pincode from another region is noticed; matching and unclear addresses pass', () => {
  assert.ok(placeMismatch('Gaur Chowk, Greater Noida, Uttar Pradesh', '110048'));
  assert.equal(placeMismatch('Gaur Chowk, Greater Noida, Uttar Pradesh', '201009'), null);
  assert.equal(placeMismatch('12 Delhi Road, Meerut', '250002'), null);
  assert.equal(placeMismatch('Flat 9, Nehru Colony', '411021'), null);
});

test('the customer is asked once, and the same pincode sent again is accepted', async () => {
  const s = await setup();
  const { id } = await s.mk('ADDRESS_ISSUE');
  await s.svc.onCustomerMessage(id, 'Flat 9, Nehru Colony, near Post Office, Greater Noida 110048');
  assert.equal(s.svc.convRow(id).state, 'collecting_address');
  assert.match(s.bot(id).at(-1), /110048/);
  await s.svc.onCustomerMessage(id, '110048');
  assert.equal(s.svc.convRow(id).state, 'awaiting_confirm');
  assert.equal(s.mock.state.writes.length, 0);
  await s.close();
});
