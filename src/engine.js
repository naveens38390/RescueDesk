// Conversation engine. step() decides what to say and which (single) action to queue.
// It never touches the network or DB: the pincode check is injected via ctx.checkPincode.
import { parse, addressPart } from './nlu.js';
import { validate } from './llm.js';
import { placeMismatch } from './pinplace.js';
import { allowedDates, checkSlot, istWeekday, istDateStr } from './ist.js';
import { dayLabel, optionsText, slotName } from './compose.js';

const R = (key, vars = {}) => ({ key, vars });

/**
 * conv: {state, language, lang_locked, slots, miss_count, reason_code, city}
 * ctx:  {now: Date, maxMisses, checkPincode(pin) -> {ok, reason}}
 * returns {language, lockLang, state, slots, replies[], action, intent, missDelta, outcome, attention}
 */
export async function step(conv, text, ctx) {
  const p = parse(text);
  if (p.day === null && p.weekday !== null) p.day = (p.weekday - istWeekday(ctx.now) + 7) % 7; // "Thursday" -> offset from today
  if (p.day === null && p.date && !p.address && !p.pin) p.day = daysUntil(p.date, ctx.now);
  if (p.day === null && p.soonest && !p.refusal && !p.address) Object.assign(p, soonest(ctx.now, p.slot)); // still needs a yes
  const rawLang = conv.lang_locked ? conv.language : p.lang || conv.language || 'en';
  const lang = ctx.clampLang ? ctx.clampLang(rawLang) : rawLang; // brand may restrict languages (G2)
  const slots = structuredClone(conv.slots || {});
  const out = {
    language: lang, lockLang: !conv.lang_locked && !!p.lang, state: conv.state, slots,
    replies: [], action: null, intent: 'unclear', missDelta: 0, outcome: null, attention: false,
  };
  const say = (key, vars) => out.replies.push(R(key, vars));
  // G2: actions this brand does not allow are never offered; the case goes to the desk instead.
  const blocked = (type) => !!ctx.allowed && !ctx.allowed.includes(type);
  const notOffered = () => { out.intent = 'not_offered'; out.state = 'handed_to_ops'; out.outcome = 'not_offered_for_brand'; out.attention = true; say('not_offered'); return out; };
  const view = (day, slot) => ({ day, slot: slotName(lang, slot) });

  // 1. Safety first: abuse, then STOP, then promises.
  if (p.abuse || (p.grumble && slots.grumbled)) {
    out.intent = 'abuse'; out.state = 'closed_abusive'; out.outcome = 'closed_abusive'; out.attention = true;
    say('abuse_close'); return out;
  }
  if (p.stop) {
    out.intent = 'stop'; out.state = 'opted_out'; out.outcome = 'opt_out';
    out.action = { type: 'opt_out', params: {}, success: [], nextState: 'opted_out' };
    say('optout_ok'); return out;
  }
  // A first mild complaint with nothing else in it: apologise and carry on.
  if (p.grumble) {
    slots.grumbled = true;
    if (p.day === null && !p.slot && !p.refusal && !p.addressChange && !p.later && !p.address) {
      out.intent = 'complaint'; out.attention = true; say('sorry_continue'); return out;
    }
  }
  if (p.discount && !p.prepaid) {
    out.intent = 'ask_discount'; say('no_promise'); return out;
  }

  if (p.human && p.day === null && !p.slot) {
    out.intent = 'ask_human'; delete slots.pending; out.state = 'handed_to_ops'; out.outcome = 'handed_to_ops'; out.attention = true;
    say('handoff'); return out;
  }

  if (p.received) {
    out.intent = 'already_received'; delete slots.pending; out.state = 'handed_to_ops'; out.outcome = 'handed_to_ops'; out.attention = true;
    say('check_received'); return out;
  }

  // While an address is being collected, accept it in pieces and without commas.
  const collecting = conv.state === 'collecting_address';
  const other = p.refusal || p.later || p.human || p.received || p.addressChange || p.asking || p.offTopic || p.day !== null || p.slot || p.yes || p.no;
  if (!p.address && !other && !slots.pending && (collecting || (conv.reason_code === 'ADDRESS_ISSUE' && p.pin))) {
    const part = addressPart(text), have = slots.address || {};
    const houseFirst = part.line1 && /\d/.test(part.line1) && part.looksLikeOne;
    if (houseFirst && !/\d/.test(have.line1 || '')) p.address = { line1: have.line1 ? `${part.line1}, ${have.line1}` : part.line1, landmark: part.landmark };
    else if (collecting && /\d/.test(have.line1 || '') && !have.landmark && !part.houseOnly && (part.landmark || (part.line1 || '').length >= 4)) p.address = { landmark: part.landmark || part.line1 };
    else if (collecting && part.looksLikeOne) p.address = {};
    if (p.address) return handleAddress(p, out, slots, conv, ctx, lang, say);
  }

  // A request to change the address, with no address in it yet. It replaces anything waiting for a yes or no.
  if (p.addressChange && !p.address && !p.pin && p.day === null && !p.slot) {
    if (blocked('address')) return notOffered();
    out.intent = 'change_address'; delete slots.pending; slots.address = {}; out.state = 'collecting_address';
    say('ask_address'); return out;
  }

  // "Another date?" or "not available right now": ask when, and drop anything waiting for a yes or no.
  if (p.later && p.day === null && !p.slot && !p.address && !p.pin && !p.refusal && !p.prepaid && !p.offTopic) {
    if (blocked('reattempt')) return notOffered();
    out.intent = 'ask_later'; delete slots.pending; out.state = 'collecting_slot';
    say('ask_slot'); return out;
  }

  // 2. A pending confirmation: new details beat yes/no, then yes/no.
  const pending = slots.pending;
  if (pending) {
    if (pending === 'reattempt' && (p.day !== null || p.slot)) return handleSlot(p, out, slots, ctx, lang, say, view);
    if (pending === 'address' && (p.pin || p.address)) return handleAddress(p, out, slots, conv, ctx, lang, say);
    if (p.yes && !p.no && !(p.refusal && pending !== 'rto')) return confirm(out, slots, conv, ctx, lang, say, view);
    if (p.no && !(p.refusal && pending !== 'rto')) {
      out.intent = 'deny'; delete slots.pending; out.state = 'collecting';
      if (pending === 'address') { slots.address = {}; say('ask_address'); } else say('declined');
      return out;
    }
  }

  // 3. Content intents
  if (p.refusal && !p.offTopic) {
    if (blocked('rto')) return notOffered();
    out.intent = 'refuse'; slots.pending = 'rto'; slots.rtoReason = /order/i.test(text) || /ऑर्डर|ஆர்டர்/.test(text) ? 'not_ordered' : 'customer_refused';
    out.state = 'awaiting_confirm'; say('confirm_rto'); return out;
  }
  if (p.prepaid && (conv.reason_code === 'COD_NOT_READY' || !p.offTopic) && p.day === null && !p.slot) {
    if (blocked('payment_mode')) return notOffered();
    out.intent = 'prepaid'; slots.pending = 'prepaid'; out.state = 'awaiting_confirm'; say('confirm_prepaid'); return out;
  }
  const addrState = slots.address || conv.reason_code === 'ADDRESS_ISSUE' || conv.state === 'collecting_address';
  if ((p.address || (p.pin && addrState && p.day === null && !p.slot)) && blocked('address')) return notOffered();
  if (!p.offTopic && (p.day !== null || p.slot) && blocked('reattempt')) return notOffered();
  if (p.address || (p.pin && addrState && p.day === null && !p.slot)) return handleAddress(p, out, slots, conv, ctx, lang, say);
  if (!p.offTopic && (p.day !== null || p.slot)) return handleSlot(p, out, slots, ctx, lang, say, view);

  // The customer only told us what happened ("I was not home yesterday"): ask which day they want.
  if (p.pastOnly && !p.offTopic && !p.yes) {
    out.intent = 'past_statement'; out.state = 'collecting_slot'; say('ask_slot'); return out;
  }

  // Explain once without counting it against the customer; asking again falls through to the usual handling.
  if (p.asking && !p.offTopic && !slots.explained) {
    slots.explained = true; out.intent = 'ask_about';
    say('explain', { brand: conv.brand, item: conv.item }); return out;
  }

  // 4. Bare yes with nothing pending: move the flow forward by reason.
  if (p.yes && !p.offTopic) {
    out.intent = 'yes';
    if (conv.reason_code === 'ADDRESS_ISSUE') { out.state = 'collecting_address'; say('ask_address'); }
    else if (conv.reason_code === 'COD_NOT_READY') { slots.pending = 'prepaid'; out.state = 'awaiting_confirm'; say('confirm_prepaid'); }
    else { out.state = 'collecting_slot'; say('ask_slot'); }
    return out;
  }

  // 4b. Optional LLM routing for text the rules could not read. It only picks an intent; everything it
  //     triggers goes through the same validated handlers as a rule-matched message.
  if (ctx.llm && !p.offTopic && /\p{L}/u.test(text)) {
    const redact = String(conv.customer_name || '').split(/\s+/);
    let r = null;
    out.llmCalls = 1;
    try { r = validate(await ctx.llm({ text, reason: conv.reason_code, awaiting: slots.pending || null, redact })); } catch { r = null; } // never trust, never crash
    if (r && r.intent !== 'unclear') {
      const handled = await applyLlm(r, { p, out, slots, conv, ctx, lang, say, view });
      if (handled) { handled.via = 'llm'; return handled; }
    }
  }

  // 5. Off-topic or not understood: steer back, hand over after repeated misses.
  out.intent = p.offTopic ? 'off_topic' : 'unclear';
  out.missDelta = 1;
  if ((conv.miss_count || 0) + 1 >= ctx.maxMisses) {
    out.state = 'handed_to_ops'; out.outcome = 'handed_to_ops'; out.attention = true; say('handoff');
  } else say(p.offTopic ? 'redirect' : 'clarify');
  return out;
}

/** Days from today (IST) to the next such date. A far-off result is refused by the booking window. */
function daysUntil({ d, m }, now) {
  const [y, month, day] = istDateStr(now).split('-').map(Number);
  const today = Date.UTC(y, month - 1, day);
  let target = m === null ? Date.UTC(y, month - 1, d) : Date.UTC(y, m - 1, d);
  if (target < today) target = m === null ? Date.UTC(y, month, d) : Date.UTC(y + 1, m - 1, d);
  return Math.round((target - today) / 86400000);
}
/** The first day and time that can still be booked. */
function soonest(now, wanted) {
  for (let day = 0; day <= 3; day++) for (const slot of wanted ? [wanted] : ['morning', 'afternoon', 'evening']) if (checkSlot(now, day, slot).ok) return { day, slot };
  return {};
}

function handleSlot(p, out, slots, ctx, lang, say, view) {
  out.intent = 'provide_slot';
  delete slots.pending; // a new day or time replaces whatever was waiting, above all a cancel
  const day = p.day !== null ? p.day : slots.day;
  const slot = p.slot || slots.slot;
  if (day === null || day === undefined) { slots.slot = slot; out.state = 'collecting_slot'; say('ask_day', { slot: slotName(lang, slot) }); return out; }
  const early = slot ? null : checkSlot(ctx.now, day, 'evening');
  if (early && !early.ok && early.reason !== 'slot_passed') {
    delete slots.day; delete slots.slot; out.state = 'collecting_slot';
    say('bad_date', { why: early.reason === 'sunday' ? 'sunday' : 'window', options: optionsText(allowed(ctx.now)) }); return out;
  }
  if (!slot) { slots.day = day; out.state = 'collecting_slot'; const d = checkSlot(ctx.now, day, 'evening'); say('ask_slot_for_day', { day: d.date ? dayLabel(d.date, d.weekday) : String(day) }); return out; }
  const chk = checkSlot(ctx.now, day, slot);
  if (!chk.ok) {
    delete slots.pending; delete slots.day; delete slots.slot;
    out.state = 'collecting_slot';
    const why = chk.reason === 'sunday' ? 'sunday' : chk.reason === 'slot_passed' ? 'passed' : 'window';
    say('bad_date', { why, options: optionsText(allowed(ctx.now)) }); return out;
  }
  slots.day = day; slots.slot = slot; slots.date = chk.date; slots.dayText = dayLabel(chk.date, chk.weekday); slots.pending = 'reattempt';
  out.state = 'awaiting_confirm';
  say('confirm_slot', { day: slots.dayText, slot: slotName(lang, slot) });
  return out;
}
const allowed = (now) => allowedDates(now).filter((a) => a.offset >= 0);

async function handleAddress(p, out, slots, conv, ctx, lang, say) {
  out.intent = 'provide_address';
  const a = { ...(slots.address || {}) };
  if (p.address?.line1) a.line1 = p.address.line1;
  if (p.address?.landmark) a.landmark = p.address.landmark;
  if (p.pin) { a.pincode = p.pin.pin; a.pinValid = p.pin.valid; }
  slots.address = a; out.state = 'collecting_address';
  delete slots.pending;
  if (!a.line1 || !/\d/.test(a.line1)) { say('ask_house'); return out; }
  if (!a.landmark) { say('ask_landmark'); return out; }
  if (!a.pincode) { say('ask_pincode'); return out; }
  if (!a.pinValid) { const bad = a.pincode; delete a.pincode; delete a.pinValid; say('bad_pincode', { pin: bad }); return out; }
  // Ask once when the pincode belongs to another region. Sending the same pincode again keeps it.
  const place = placeMismatch(`${a.line1}, ${a.landmark}`, a.pincode);
  if (place && slots.pinAsked !== a.pincode) {
    slots.pinAsked = a.pincode; const bad = a.pincode; delete a.pincode; delete a.pinValid;
    say('pin_mismatch', { pin: bad, place }); return out;
  }
  const chk = await ctx.checkPincode(a.pincode);
  if (!chk.ok) { const bad = a.pincode; delete a.pincode; delete a.pinValid; say(chk.reason === 'invalid' ? 'bad_pincode' : 'pin_unserviceable', { pin: bad }); return out; }
  slots.pending = 'address'; out.state = 'awaiting_confirm';
  say('confirm_address', { line1: a.line1, landmark: a.landmark, pin: a.pincode });
  return out;
}

function confirm(out, slots, conv, ctx, lang, say, view) {
  const pending = slots.pending; delete slots.pending;
  const need = { reattempt: 'reattempt', address: 'address', prepaid: 'payment_mode', rto: 'rto' }[pending]; // backstop: never emit a blocked action
  if (need && ctx.allowed && !ctx.allowed.includes(need)) { out.intent = 'not_offered'; out.state = 'handed_to_ops'; out.outcome = 'not_offered_for_brand'; out.attention = true; say('not_offered'); return out; }
  out.intent = 'confirm_yes';
  if (pending === 'reattempt') {
    out.action = { type: 'reattempt', params: { date: slots.date, slot: slots.slot, note: 'Customer confirmed via RescueDesk chat' },
      success: [R('reattempt_done', { day: slots.dayText, slot: slotName(lang, slots.slot) })], nextState: 'resolved_reattempt' };
    out.outcome = 'reattempt';
  } else if (pending === 'address') {
    const a = slots.address;
    out.action = { type: 'address', params: { line1: a.line1, landmark: a.landmark, city: conv.city || '', pincode: a.pincode },
      success: [R('address_done')], nextState: 'collecting_slot' };
    out.outcome = 'address';
  } else if (pending === 'prepaid') {
    out.action = { type: 'payment_mode', params: { mode: 'prepaid' }, success: [R('prepaid_done')], nextState: 'collecting_slot' };
    out.outcome = 'prepaid';
  } else if (pending === 'rto') {
    out.action = { type: 'rto', params: { reason: slots.rtoReason || 'customer_refused' }, success: [R('rto_done')], nextState: 'resolved_rto' };
    out.outcome = 'rto';
  }
  out.state = 'executing';
  return out;
}

/** Maps a validated LLM intent onto the same handlers the rules use. Returns null to fall through to "unclear". */
async function applyLlm(r, { p, out, slots, conv, ctx, lang, say, view }) {
  switch (r.intent) {
    case 'stop':
      out.intent = 'stop'; out.state = 'opted_out'; out.outcome = 'opt_out';
      out.action = { type: 'opt_out', params: {}, success: [], nextState: 'opted_out' }; say('optout_ok'); return out;
    case 'abuse':
      out.intent = 'abuse'; out.state = 'closed_abusive'; out.outcome = 'closed_abusive'; out.attention = true; say('abuse_close'); return out;
    case 'ask_discount': out.intent = 'ask_discount'; say('no_promise'); return out;
    case 'provide_slot':
      if (r.day_offset === null && !r.slot && (slots.day === undefined || slots.day === null) && !slots.slot) return null;
      p.day = r.day_offset; p.slot = r.slot; return handleSlot(p, out, slots, ctx, lang, say, view);
    case 'request_prepaid': out.intent = 'prepaid'; slots.pending = 'prepaid'; out.state = 'awaiting_confirm'; say('confirm_prepaid'); return out;
    case 'refuse': out.intent = 'refuse'; slots.pending = 'rto'; slots.rtoReason = 'customer_refused'; out.state = 'awaiting_confirm'; say('confirm_rto'); return out;
    case 'confirm_yes':
      if (slots.pending) return confirm(out, slots, conv, ctx, lang, say, view);
      return null; // a bare "yes" with nothing pending is handled by rules; do not invent context
    case 'deny_no':
      if (!slots.pending) return null;
      out.intent = 'deny'; delete slots.pending; out.state = 'collecting'; say('declined'); return out;
    case 'provide_address': out.intent = 'provide_address'; out.state = 'collecting_address'; say('ask_address'); return out;
    case 'off_topic': out.intent = 'off_topic'; out.missDelta = 1; say('redirect'); return out;
    default: return null;
  }
}
