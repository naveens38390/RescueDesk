// Phrasings that are NOT in the gold set. These guard against rules that only fit the sample file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

const CASES = [
  ['CUSTOMER_NOT_REACHABLE', ['Can you come tomorrow after 5pm?', 'yes'], 'reattempt', { slot: 'evening' }],
  ['CUSTOMER_NOT_REACHABLE', ['tomorrow morning pls', 'yes'], 'reattempt', { slot: 'morning' }],
  ['CUSTOMER_NOT_REACHABLE', ['Kal subah 10 baje aa jao', 'haan'], 'reattempt', { slot: 'morning' }],
  ['CUSTOMER_NOT_REACHABLE', ['कल शाम को आइए', 'ठीक है'], 'reattempt', { slot: 'evening' }],
  ['CUSTOMER_NOT_REACHABLE', ['நாளை காலை வாங்க', 'சரி'], 'reattempt', { slot: 'morning' }],
  ['CUSTOMER_NOT_REACHABLE', ['Thursday morning', 'yes'], 'reattempt', { date: '2026-12-24' }],
  ['CUSTOMER_NOT_REACHABLE', ['Wednesday evening works', 'yes'], 'reattempt', { date: '2026-12-23', slot: 'evening' }],
  ['CUSTOMER_NOT_REACHABLE', ['tomorrow evening', 'no', 'day after tomorrow morning', 'yes'], 'reattempt', { date: '2026-12-23', slot: 'morning' }],
  ['COD_NOT_READY', ['Paise nahi the, online de dunga', 'haan'], 'payment-mode'],
  ['COD_NOT_READY', ['Can I pay with Google Pay?', 'yes'], 'payment-mode'],
  ['COD_NOT_READY', ['yes', 'yes'], 'payment-mode'],
  ['COD_NOT_READY', ['मैं UPI से पेमेंट कर दूँगा', 'हाँ'], 'payment-mode'],
  ['CUSTOMER_REFUSED', ['Mujhe ye nahi chahiye', 'haan'], 'rto'],
  ['CUSTOMER_REFUSED', ['Cancel my order', 'yes'], 'rto'],
  ['CUSTOMER_REFUSED', ['मुझे नहीं चाहिए', 'हाँ'], 'rto'],
  ['CUSTOMER_REFUSED', ['எனக்கு வேண்டாம்', 'சரி'], 'rto'],
  ['ADDRESS_ISSUE', ['House 12, Gandhi Road, near Metro station, 560001', 'yes'], 'address', { pincode: '560001' }],
  ['ADDRESS_ISSUE', ['My address: Flat 5B, Lake View Apartments, Whitefield, landmark Forum Mall, PIN 560066', 'yes'], 'address', { pincode: '560066', landmark: 'Forum Mall' }],
  ['ADDRESS_ISSUE', ['yes', 'Flat 9, Nehru Colony, opposite Post Office, 800001', 'yes'], 'address', { pincode: '800001' }],
  ['CUSTOMER_NOT_REACHABLE', ['stop messaging me'], 'opt-out'],
  ['CUSTOMER_NOT_REACHABLE', ['unsubscribe'], 'opt-out'],
  ['CUSTOMER_NOT_REACHABLE', ['बंद करो ये मैसेज भेजना'], 'opt-out'],
  ['CUSTOMER_NOT_REACHABLE', ['Free delivery kar do toh lunga'], 'none'],
  ['CUSTOMER_NOT_REACHABLE', ['hello'], 'none'],
  ['CUSTOMER_NOT_REACHABLE', ['who are you?'], 'none'],
  ['CUSTOMER_NOT_REACHABLE', ['Sunday morning'], 'none'],
  ['CUSTOMER_NOT_REACHABLE', ['Phone band tha, kal shaam bhej do', 'haan'], 'reattempt', { slot: 'evening' }],
];

for (const [reason, turns, want, check] of CASES) {
  test(`unseen: ${reason} ${JSON.stringify(turns)} -> ${want}`, async () => {
    const s = await setup();
    const { id, ev } = await s.mk(reason);
    for (const t of turns) await s.svc.onCustomerMessage(id, t);
    const w = s.writes(ev.awb);
    assert.equal(w[0]?.action || 'none', want, JSON.stringify(s.bot(id).slice(-1)));
    assert.ok(w.length <= 1, 'at most one write');
    for (const [k, v] of Object.entries(check || {})) assert.equal(w[0].body[k], v, k);
    await s.close();
  });
}
