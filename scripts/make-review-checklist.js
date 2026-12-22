// Generates LANGUAGE-REVIEW.md from the live templates, so the reviewer sees exactly what customers see.
import fs from 'node:fs';
import { _templates, render } from '../src/compose.js';

const WHEN = {
  first_not_reachable: 'First message: courier could not reach the customer',
  first_future: 'First message: customer asked for later delivery',
  first_address: 'First message: address problem',
  first_cod: 'First message: customer had no cash',
  first_refused: 'First message: delivery refused at door',
  reminder: 'The one reminder if the customer is silent',
  ask_slot: 'Ask for day and time', ask_day: 'Time known, ask the day', ask_slot_for_day: 'Day known, ask the time',
  confirm_slot: 'Ask the customer to confirm the new slot', bad_date: 'Requested day is not possible (Sunday / too far / passed)',
  ask_address: 'Ask for house number, landmark, pincode', ask_house: 'House number missing', ask_landmark: 'Landmark missing',
  ask_pincode: 'Pincode missing', bad_pincode: 'Pincode is not 6 digits', pin_unserviceable: 'We do not deliver to this pincode',
  confirm_address: 'Read the address back for confirmation', address_done: 'Address saved; now ask for a slot',
  reattempt_done: 'New delivery attempt is booked', confirm_prepaid: 'Offer to switch to online payment (no discount)',
  prepaid_done: 'Switched to online payment', confirm_rto: 'Ask to confirm cancelling the delivery', rto_done: 'Delivery cancelled',
  declined: 'Customer said No to a confirmation', optout_ok: 'STOP received: the last message we ever send',
  abuse_close: 'Customer is abusive: polite close, ops contact', no_promise: 'Customer asked for discount/refund: we cannot promise',
  redirect: 'Off-topic message, steer back', clarify: 'We did not understand', handoff: 'Handing over to the human team',
  too_late: 'Shipment already returned/delivered', queued: 'Write is queued, will confirm soon', write_failed: 'Could not complete, team will follow up',
};
const V = { name: 'Priya', brand: 'Wakefit', item: 'Pillow', day: 'Wed 23 Dec', slot: null, options: 'Tue 22 Dec, Wed 23 Dec', why: 'sunday', line1: 'Flat 302, Shanti Apartments', landmark: 'SBI ATM', pin: '560038', ops: '<ops contact>' };
const langs = process.argv.slice(2).length ? process.argv.slice(2) : ['hi', 'ta'];
const NAME = { hi: 'Hindi (Devanagari)', ta: 'Tamil', hinglish: 'Hinglish (Roman Hindi)', en: 'English' };
const SLOTS = { hi: 'शाम', ta: 'மாலை', hinglish: 'shaam', en: 'evening' };
const keys = Object.keys(_templates).filter((k) => !k.startsWith('why_'));

let md = `# Language review checklist (generated)

Generated from \`src/compose.js\` by \`node scripts/make-review-checklist.js\`. Re-run it after any wording change.
Sample values are filled in (name Priya, brand Wakefit, item Pillow, slot "evening", pincode 560038). In real messages these change.

## How to review (for the native speaker)
Reviewer: ____________  Language: ____________  Date: ________

Mark each message OK or write a better wording. Judge it as a **customer on a phone** would read it, not as a grammar exercise.

| # | Check | Pass |
|---|---|---|
| 1 | Natural and polite (right level of respect, e.g. आप / நீங்கள்), not like machine translation | |
| 2 | Understandable to an older person with little formal schooling; no difficult or bookish words | |
| 3 | Short enough to read at a glance; one question per message | |
| 4 | Words customers really use for: delivery, courier, address, pincode, landmark, online payment, cancel. Prefer the everyday word, even if it is English (e.g. "pincode", "UPI") | |
| 5 | Dates and slots read naturally (e.g. "Wed 23 Dec, மாலை"). Say if you want weekday names translated | |
| 6 | **No promise of refund, discount, cashback, free delivery, or compensation** in any message, including by accident ("don't worry, we'll make it up") | |
| 7 | Messages 'optout_ok', 'abuse_close', 'no_promise' are calm, never defensive or sarcastic | |
| 8 | Gender: the bot speaks about itself neutrally or consistently (the Hindi messages use the masculine "सकता हूँ" in the no_promise message and "दूँ" in two confirmations; confirm or change) | |
| 9 | Script/spelling: no mixed script mistakes, numbers and brand names look right | |
| 10 | Tone is right for an angry customer in 'abuse_close' and 'handoff' | |

`;

for (const lang of langs) {
  md += `\n## ${NAME[lang]}\n\n| Key | When it is sent | Message as customers see it | OK? | Better wording |\n|---|---|---|---|---|\n`;
  for (const k of keys) {
    const v = { ...V, slot: SLOTS[lang] };
    const text = render(k, lang, v).text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const chips = _templates[k].chips?.[lang];
    md += `| \`${k}\` | ${WHEN[k] || ''} | ${text}${chips ? `<br>Buttons: ${chips.join(' / ')}` : ''} | | |\n`;
  }
}

md += `
## Part 2: does the bot understand how people write? (${langs.map((l) => NAME[l]).join(' and ')})
The bot reads customers with word lists, so a missing common word is a missed customer. For each row, write the words/phrases people in your region really use that are **missing**. Words already recognised are in the list.

| Meaning | Already recognised (examples) | Missing words / spellings people use |
|---|---|---|
| Yes | हाँ, हां, सही, ठीक, जी / ஆம், சரி, ஆமாம் | |
| No | नहीं, गलत / இல்லை, தவறு | |
| Today / tomorrow / day after tomorrow | आज, कल, परसों / இன்று, நாளை, நாளை மறுநாள் | |
| Morning / afternoon / evening | सुबह, दोपहर, शाम / காலை, மதியம், மாலை | |
| Weekday names | सोमवार ... रविवार / திங்கள் ... ஞாயிறு | |
| "Stop sending messages" | मत भेजो, मैसेज बंद, संदेश बंद / நிறுத்து | |
| "I did not order this" / "I don't want it" / "cancel" | ऑर्डर नहीं किया, नहीं चाहिए, रद्द / ஆர்டர் செய்யவில்லை, வேண்டாம், ரத்து | |
| Pay online / UPI / link | ऑनलाइन, भुगतान, यूपीआई / ஆன்லைன், செலுத்த | |
| Discount / refund / free delivery asks | छूट, रिफंड, डिस्काउंट / தள்ளுபடி, இலவச | |
| Rude words (bot should close politely) | बेकार, बकवास, पागल / பயனற்ற, தொல்லை, முட்டாள் | |
| Address words ("near", "landmark") | के पास, के सामने / அருகில் | |

**Roman-script spellings matter too.** In Hinglish people write "haan/han/haa", "nahi/nahin/nai", "kal/kl", "shaam/sham". List any common variants you see.

## Sign-off
Reviewer approves wording for use with real customers: Yes / Yes with the changes above / No

Name: ____________  Signature: ____________  Date: ________
`;
fs.writeFileSync('LANGUAGE-REVIEW.md', md);
console.log('wrote LANGUAGE-REVIEW.md', md.length, 'chars,', keys.length, 'messages per language');
