// The orchestrator: ingest, outreach, conversation turns, outbox, timers, takeover, metrics.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { nowIso, audit, phoneHash } from './db.js';
import { TmsError, TmsClient, Limiter, idemKey } from './tms.js';
import { istWeekday } from './ist.js';
import { step } from './engine.js';
import { parse } from './nlu.js';
import { log } from './log.js';
import { render, firstKey, slotName, isForbidden } from './compose.js';
import { createLlm } from './llm.js';
import { loadBrands, HONORIFIC } from './brands.js';

const TERMINAL = new Set(['opted_out', 'closed_abusive', 'handed_to_ops', 'stale_closed', 'closed_by_agent']);
const RESCUE = new Set(['reattempt', 'address', 'payment_mode']);
const TN_CITIES = new Set(['Chennai', 'Coimbatore']);
const EN_CITIES = new Set(['Bengaluru', 'Hyderabad']);
const DEFAULT_NEXT = { reattempt: 'resolved_reattempt', rto: 'resolved_rto', address: 'collecting_slot', payment_mode: 'collecting_slot' };
const OPEN_STATES = ['new', 'contacted', 'collecting', 'collecting_slot', 'collecting_address', 'awaiting_confirm'];
const DEAD_SHIPMENT = /^(RTO|DELIVERED|CANCELLED)/;

export function createService({ cfg, db, tms, now = () => new Date(), llm = createLlm(cfg), brands = loadBrands(cfg.brandsFile) }) {
  const bus = new EventEmitter();
  const locks = new Map();
  const iso = () => now().toISOString();
  const withLock = (id, fn) => {
    const prev = locks.get(id) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    locks.set(id, tail);
    tail.then(() => { if (locks.get(id) === tail) locks.delete(id); }); // do not keep one entry per chat forever
    return next;
  };

  // ---------- operator settings (saved, so they survive a restart) ----------
  const SETTINGS = {
    reminder_delay_min: ['reminderMin', (v) => Number.isInteger(v) && v >= 1 && v <= 1440],
    handoff_delay_min: ['handoffMin', (v) => Number.isInteger(v) && v >= 1 && v <= 2880],
    ops_contact: ['opsContact', (v) => typeof v === 'string' && v.trim().length >= 3 && v.length <= 120 && !/https?:|www\./i.test(v)],
    writes_enabled: ['writesEnabled', (v) => typeof v === 'boolean'],
    outbound_enabled: ['outboundEnabled', (v) => typeof v === 'boolean'],
  };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    const s = SETTINGS[row.key];
    try { const v = JSON.parse(row.value); if (s && s[1](v)) cfg[s[0]] = v; } catch { log('warn', 'bad_setting', { key: row.key }); }
  }
  const getSettings = () => Object.fromEntries(Object.entries(SETTINGS).map(([k, [c]]) => [k, cfg[c]]));
  function updateSettings(user, changes) {
    const entries = Object.entries(changes || {});
    for (const [k, v] of entries) if (!Object.hasOwn(SETTINGS, k) || !SETTINGS[k][1](v)) { const e = new Error('INVALID_SETTING'); e.key = k; throw e; }
    for (const [k, v] of entries) {
      cfg[SETTINGS[k][0]] = v;
      db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)').run(k, JSON.stringify(v));
      audit(db, user, 'setting_changed', 'setting', k, { value: k === 'ops_contact' ? '(changed)' : v });
    }
    return getSettings();
  }

  // A crash between "sending" and the TMS response leaves the row in 'sending'. Resend it with the same
  // idempotency key, so it happens exactly once.
  db.prepare("UPDATE tms_actions SET status='retry', next_at=? WHERE status='sending'").run(now().toISOString());

  // ---------- reads ----------
  const convRow = (id) => {
    const c = db.prepare(`SELECT c.*, n.awb, n.brand, n.reason_code, n.customer_name, n.customer_phone, n.address_city AS city,
      n.items, n.attempted_at, n.preferred_language, n.cod_amount, n.address_pincode FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE c.id=?`).get(id);
    if (!c) return null;
    return { ...c, slots: JSON.parse(c.slots || '{}'), item: (JSON.parse(c.items || '[]')[0] || {}).name || 'order' };
  };
  const isSuppressed = (phone) => !!db.prepare('SELECT 1 FROM suppression WHERE phone_hash=?').get(phoneHash(phone, cfg.salt));
  const suppress = (phone, reason) =>
    db.prepare('INSERT OR IGNORE INTO suppression(phone_hash,reason,created_at) VALUES (?,?,?)').run(phoneHash(phone, cfg.salt), reason, iso());

  const patch = (id, fields) => {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    if (fields.state !== undefined) { // every state change goes on the shipment timeline
      const old = db.prepare('SELECT state FROM conversations WHERE id=?').get(id)?.state;
      if (old !== fields.state) audit(db, 'system', 'state_change', 'conversation', id, { from: old, to: fields.state, ...(fields.outcome ? { outcome: fields.outcome } : {}) });
    }
    db.prepare(`UPDATE conversations SET ${keys.map((k) => k + '=?').join(',')} WHERE id=?`)
      .run(...keys.map((k) => (k === 'slots' ? JSON.stringify(fields[k]) : fields[k])), id);
    bus.emit('conv', { id });
  };
  const addMsg = (id, direction, sender, text, extra = {}) => {
    const row = db.prepare('INSERT INTO messages(conversation_id,direction,sender,text,intent,lang,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, direction, sender, text, extra.intent || null, extra.lang || null, iso());
    bus.emit('msg', { id, mid: Number(row.lastInsertRowid), direction, sender, text, chips: extra.chips || null, lang: extra.lang || null });
  };

  /** The single outbound path. Refuses opted-out numbers (unless the one STOP confirmation). */
  function send(conv, r, sender = 'bot', { force = false } = {}) {
    if (!cfg.outboundEnabled) { audit(db, 'system', 'blocked_send', 'conversation', conv.id, { why: 'outbound_disabled' }); return false; }
    if (!force && isSuppressed(conv.customer_phone)) {
      audit(db, 'system', 'blocked_send', 'conversation', conv.id, { why: 'suppressed' });
      return false;
    }
    addMsg(conv.id, 'out', sender, r.text, { chips: r.chips, lang: conv.language });
    patch(conv.id, { last_bot_at: iso() });
    return true;
  }
  const say = (conv, key, vars = {}, lang = conv.language, sender = 'bot', opts) => {
    const r = render(key, lang, { ops: cfg.opsContact, tomorrowIsSunday: istWeekday(now()) === 6, ...vars });
    return send(conv, r, sender, opts);
  };

  // Conversations started through the test hooks use the tester's own TMS key. Keys live only in memory.
  const clients = new Map();
  const T = (conv) => clients.get(conv.id) || tms;
  // How long a TMS call may take while a customer waits. Test hooks get longer: their caller reads the TMS right after.
  const within = (conv, ms) => ({ budgetMs: clients.has(conv.id) ? 25000 : ms });
  const limiters = new Map(); // one call budget per tester key, shared by all their conversations

  // ---------- ingest ----------
  const isStr = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const str = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : null);
  const validEvent = (ev) => !!ev && typeof ev === 'object' && isStr(ev.ndr_id, 80) && isStr(ev.awb, 80);

  /** One malformed event must never stop the feed, so bad fields are coerced and hopeless events skipped. */
  function ingest(ev, source) {
    if (!validEvent(ev)) { log('warn', 'bad_event', { source }); return null; }
    const exists = db.prepare('SELECT 1 FROM ndr_events WHERE ndr_id=?').get(ev.ndr_id);
    if (exists) return null;
    db.prepare(`INSERT INTO ndr_events(ndr_id,awb,brand,reason_code,courier_remark,attempt_no,attempted_at,payment_mode,cod_amount,
      customer_name,customer_phone,preferred_language,address_line1,address_city,address_pincode,items,source,received_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      ev.ndr_id, ev.awb, str(ev.brand, 80), str(ev.reason_code, 60), str(ev.courier_remark, 300), Number(ev.attempt_no) || 1,
      Number.isFinite(Date.parse(ev.attempted_at)) ? new Date(ev.attempted_at).toISOString() : iso(), str(ev.payment_mode, 20), Number(ev.cod_amount) || 0,
      str(ev.customer?.name, 100), str(ev.customer?.phone, 40), str(ev.customer?.preferred_language, 10),
      str(ev.address?.line1, 300), str(ev.address?.city, 80), str(ev.address?.pincode, 12), JSON.stringify(Array.isArray(ev.items) ? ev.items.slice(0, 20) : []), source, iso());
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO conversations(id,ndr_id,state,created_at,slots) VALUES (?,?,?,?,?)').run(id, ev.ndr_id, 'new', iso(), '{}');
    bus.emit('conv', { id });
    return id;
  }

  /** Walks every page of the open feed. The poller is the source of truth; webhooks are only a hint. */
  let polling = null, lastPollOk = null, feedTotal = 0;
  const PER_PAGE = 50;
  /** Never two polls at once: a full walk of a large feed can outlast the poll interval. */
  const runPoll = (fn) => {
    polling ||= fn().then((r) => { lastPollOk = now().getTime(); return r; }).finally(() => { polling = null; });
    return polling;
  };
  const pollOnce = () => runPoll(walkFeed);
  /** Cheap check for new NDRs: the feed is in id order, so new ones are on the last page (1 or 2 calls, not 40). */
  const pollLatest = () => runPoll(async () => {
    let page = Math.max(1, Math.ceil(feedTotal / PER_PAGE)), added = 0;
    for (let calls = 0; page && calls < 5; calls++) {
      const res = await tms.listNdrPage(page, PER_PAGE, 'open');
      if (Number.isFinite(res.total)) feedTotal = res.total;
      for (const ev of res.data || []) if (tryIngest(ev)) added++;
      const last = Math.max(1, Math.ceil(feedTotal / PER_PAGE));
      page = calls === 0 && last !== page ? last : res.next_page > page ? res.next_page : null;
    }
    return { added, total: feedTotal };
  });
  const tryIngest = (ev) => {
    try { return !!ingest(ev, 'poll'); } catch (e) { log('warn', 'ingest_failed', { ndr_id: str(ev?.ndr_id, 80), error: e.message }); return false; }
  };
  async function walkFeed() {
    let page = 1, added = 0, seen = new Set(), complete = false;
    for (;;) {
      const res = await tms.listNdrPage(page, PER_PAGE, 'open');
      if (Number.isFinite(res.total)) feedTotal = res.total;
      for (const ev of res.data || []) { seen.add(ev?.ndr_id); if (tryIngest(ev)) added++; }
      if (!res.next_page) { complete = true; break; }
      if (!(res.next_page > page)) break; // a page number that does not advance would loop forever
      page = res.next_page;
    }
    // NDRs that left the open feed (resolved elsewhere) are closed silently, only after a full walk.
    if (complete) {
      const open = db.prepare(`SELECT c.id, c.ndr_id FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE n.source != 'eval' AND c.state IN ('${OPEN_STATES.join("','")}')`).all();
      // Pages shift when NDRs leave the feed during the walk, so "not seen" is only a hint: ask the TMS before closing.
      for (const o of open.filter((x) => !seen.has(x.ndr_id)).slice(0, 50)) {
        let s;
        try { s = await tms.shipment(convRow(o.id).awb, { reserve: cfg.tmsWriteReserve ?? 10 }); } catch (e) { if (e.status !== 404) continue; s = { status: 'CANCELLED' }; }
        if (!s.opted_out && !DEAD_SHIPMENT.test(String(s.status || '')) && !/^REATTEMPT_SCHEDULED/.test(String(s.status || ''))) continue;
        await withLock(o.id, async () => {
          if (OPEN_STATES.includes(convRow(o.id).state)) patch(o.id, { state: 'stale_closed', outcome: 'closed_in_tms', resolved_at: iso() });
        });
      }
    }
    return { added, total: seen.size };
  }

  // ---------- outreach ----------
  function openingLanguage(conv) {
    return brands.clampLang(conv.brand, guessLanguage(conv));
  }
  function guessLanguage(conv) {
    if (['en', 'hi', 'ta'].includes(conv.preferred_language)) return conv.preferred_language;
    if (TN_CITIES.has(conv.city)) return 'ta';
    if (EN_CITIES.has(conv.city)) return 'en';
    return 'hinglish';
  }
  /**
   * First message. Before contacting anyone we ask the TMS for the shipment, because it is the record that
   * survives a restart of this app: if the customer already opted out, or the NDR was already resolved or the
   * parcel is dead, we must not message them. If the TMS cannot be asked right now we wait (never contact "blind").
   * A 404 means the TMS does not know the AWB (e.g. demo chats), so we carry on.
   * urgent: a person has the chat open, so use the customer part of the TMS budget. paid: a slot is already taken.
   */
  async function firstContact(id, { eval: isEval = false, urgent = false, paid = false } = {}) {
    const conv = convRow(id);
    if (!conv || conv.state !== 'new') return;
    if (!cfg.outboundEnabled) return; // stays 'new' and is contacted when sending is switched back on
    if (isSuppressed(conv.customer_phone)) { patch(id, { state: 'opted_out', outcome: 'opt_out' }); return; }
    const reserve = cfg.tmsWriteReserve ?? 10;
    if (!isEval && !urgent && !paid && !tms.canCheckShipment(reserve)) return; // no spare TMS budget; try again later
    try {
      const s = await T(conv).shipment(conv.awb, isEval || urgent ? within(conv, 4000) : { reserve, paid });
      if (s.opted_out) { suppress(conv.customer_phone, 'tms_opted_out'); patch(id, { state: 'opted_out', outcome: 'opt_out' }); audit(db, 'system', 'tms_opted_out', 'conversation', id, {}); return; }
      const st = String(s.status || '');
      if (!isEval && (DEAD_SHIPMENT.test(st) || /^REATTEMPT_SCHEDULED/.test(st))) { patch(id, { state: 'stale_closed', outcome: 'already_resolved', resolved_at: iso() }); return; }
    } catch (e) {
      // TMS down or limited: wait, do not contact blind (test hooks fail open). Back off this one so it cannot block the queue.
      if (!isEval && e.status !== 404) {
        const n = (failedChecks.get(id) || 0) + 1;
        failedChecks.set(id, n);
        if (n >= 2) deferred.set(id, now().getTime() + Math.min(30000 * n, 10 * 60000));
        return;
      }
    }
    failedChecks.delete(id);
    const lang = openingLanguage(conv);
    patch(id, { language: lang });
    conv.language = lang;
    const formal = brands.forBrand(conv.brand).tone === 'formal'; // G2: formal brands address the customer as Sir/Madam
    const vars = { name: formal ? HONORIFIC[lang] : (conv.customer_name || '').split(' ')[0] || '', brand: conv.brand, item: conv.item };
    // FR-09: when the language is only a guess from the city (no stated preference), add the same message in a
    // second language so the customer can answer in whichever they prefer; the language locks on their first reply.
    const guessed = !['en', 'hi', 'ta'].includes(conv.preferred_language);
    const altRaw = !guessed ? null : lang === 'ta' ? 'en' : lang === 'en' ? 'hinglish' : null;
    const alt = altRaw && brands.forBrand(conv.brand).languages.includes(altRaw) ? altRaw : null;
    const V = { ops: cfg.opsContact, tomorrowIsSunday: istWeekday(now()) === 6, ...vars };
    const main = render(firstKey(conv.reason_code), lang, V);
    const opener = alt ? { ...main, text: main.text + '\n\n' + render(firstKey(conv.reason_code), alt, V).text } : main;
    if (send(conv, opener, 'bot')) {
      patch(id, { state: 'contacted', first_contact_at: iso(), cost_channel: cfg.costChannel });
    }
  }

  // ---------- opt-out ----------
  /** STOP works in every state: after a resolution, after handoff, even while a human owns the chat. */
  async function optOut(conv, p) {
    const lang = brands.clampLang(conv.brand, conv.lang_locked ? conv.language : p.lang || conv.language || openingLanguage(conv));
    suppress(conv.customer_phone, 'customer_stop');
    patch(conv.id, { language: lang, state: 'opted_out', outcome: 'opt_out', needs_attention: 0, ...(p.lang ? { lang_locked: 1 } : {}) });
    db.prepare('UPDATE messages SET intent=?, lang=? WHERE id=(SELECT MAX(id) FROM messages WHERE conversation_id=? AND direction=?)').run('stop', lang, conv.id, 'in');
    const c2 = { ...conv, language: lang };
    say(c2, 'optout_ok', {}, lang, 'bot', { force: true });
    await runNewAction(c2, { type: 'opt_out', params: {}, success: [], nextState: 'opted_out' }, { language: lang });
  }

  // ---------- turns ----------
  const latencies = []; // reply time per customer message, ms (NFR-02)
  const pincodeFor = (conv) => async (pin) => {
    try {
      const r = await T(conv).pincode(pin, within(conv, 3000));
      if (!r.valid) return { ok: false, reason: 'invalid' };
      return r.serviceable ? { ok: true } : { ok: false, reason: 'unserviceable' };
    } catch { return { ok: true, unchecked: true }; } // TMS rejects at write time anyway; do not block the chat
  };

  function onCustomerMessage(id, text) {
    const started = Date.now();
    return withLock(id, async () => {
      let conv = convRow(id);
      if (!conv) throw new Error('NOT_FOUND');
      addMsg(id, 'in', 'customer', text);
      patch(id, { last_customer_at: iso() });
      const p = parse(text);
      if (p.stop) { if (conv.state !== 'opted_out') await optOut(conv, p); return; }
      if (conv.owner === 'human') { patch(id, { needs_attention: 1 }); return; }
      if (TERMINAL.has(conv.state) && conv.state !== 'handed_to_ops') return; // never message again
      if (conv.state === 'handed_to_ops') {
        // Say once that a person has it, so the customer is not left talking to silence.
        const slots = conv.slots || {};
        patch(id, { needs_attention: 1, slots: { ...slots, told_with_team: true } });
        if (!slots.told_with_team) say(conv, 'with_team', {}, p.lang || conv.language);
        return;
      }
      if (conv.state === 'new') {
        await firstContact(id, { urgent: true });
        conv = convRow(id);
        if (TERMINAL.has(conv.state)) return;
        // The customer wrote first and the opener could not go out: answer them, and never send the opener afterwards.
        if (conv.state === 'new') { patch(id, { state: 'contacted', first_contact_at: iso(), cost_channel: cfg.costChannel, language: p.lang || openingLanguage(conv) }); conv = convRow(id); }
      }
      if (isSuppressed(conv.customer_phone)) return;
      // "Yes, yes" while a confirmed change is still on its way to the TMS
      if (conv.state === 'executing' && p.yes && !p.no && p.day === null && !p.slot) { say(conv, 'queued'); return; }
      if (/^resolved_/.test(conv.state)) { patch(id, { needs_attention: 1 }); return; }

      const r = await step(conv, text, { now: now(), maxMisses: cfg.maxMisses, checkPincode: pincodeFor(conv), llm, allowed: brands.forBrand(conv.brand).allowedActions, clampLang: (l) => brands.clampLang(conv.brand, l) });
      const lang = brands.clampLang(conv.brand, r.language);
      const upd = { language: lang, state: r.state, slots: r.slots, miss_count: (conv.miss_count || 0) + r.missDelta };
      if (r.lockLang) upd.lang_locked = 1;
      if (r.llmCalls) upd.cost_llm = (conv.cost_llm || 0) + r.llmCalls * cfg.costLlmCall;
      if (r.attention) upd.needs_attention = 1;
      if (r.outcome && !r.action) { upd.outcome = r.outcome; if (['closed_abusive', 'handed_to_ops'].includes(r.outcome)) upd.resolved_at = iso(); }
      patch(id, upd);
      db.prepare('UPDATE messages SET intent=?, lang=? WHERE id=(SELECT MAX(id) FROM messages WHERE conversation_id=? AND direction=?)').run(r.via === 'llm' ? r.intent + ' (llm)' : r.intent, lang, id, 'in');
      const c2 = { ...conv, language: lang };
      if (r.action?.type === 'opt_out') suppress(conv.customer_phone, 'customer_stop');
      for (const rep of r.replies) say(c2, rep.key, rep.vars, lang, 'bot', { force: r.action?.type === 'opt_out' });
      if (r.action) await runNewAction(c2, r.action, r);
    }).finally(() => { latencies.push(Date.now() - started); if (latencies.length > 1000) latencies.shift(); });
  }

  // ---------- TMS write-back (outbox) ----------
  async function runNewAction(conv, action, r) {
    if (action.type !== 'opt_out') {
      try {
        const s = await T(conv).shipment(conv.awb, within(conv, 3000));
        const nx = s.next_attempt;
        if (action.type === 'reattempt' && /^REATTEMPT_SCHEDULED/.test(String(s.status || '')) && nx && (nx.date !== action.params.date || nx.slot !== action.params.slot)) {
          // FR-33: the TMS already holds a different re-attempt for this parcel; do not overwrite it blindly
          patch(conv.id, { state: 'handed_to_ops', outcome: 'conflicting_reattempt', needs_attention: 1, resolved_at: iso() });
          audit(db, 'system', 'conflicting_reattempt', 'conversation', conv.id, { existing: nx, requested: action.params });
          say(conv, 'too_late', {}, r.language); return;
        }
        if (DEAD_SHIPMENT.test(String(s.status || ''))) {
          patch(conv.id, { state: 'handed_to_ops', outcome: 'too_late', needs_attention: 1, resolved_at: iso() });
          say(conv, 'too_late', {}, r.language); return;
        }
      } catch { /* TMS down: queue the action anyway; the TMS re-validates on write */ }
    }
    const key = idemKey(conv.awb, action.type, action.params);
    let row = db.prepare('SELECT * FROM tms_actions WHERE idempotency_key=?').get(key);
    if (!row) {
      try {
        db.prepare(`INSERT INTO tms_actions(conversation_id,awb,action,params,idempotency_key,status,next_at,created_at)
          VALUES (?,?,?,?,?,?,?,?)`).run(conv.id, conv.awb, action.type, JSON.stringify(action.params), key, 'pending', iso(), iso());
      } catch (e) {
        // partial unique index: another re-attempt for this AWB is still in flight
        say(conv, 'queued', {}, r.language); return;
      }
      row = db.prepare('SELECT * FROM tms_actions WHERE idempotency_key=?').get(key);
    } else if (row.status === 'done') { // already written: just confirm again
      patch(conv.id, { state: action.nextState || conv.state });
      for (const rep of action.success || []) say(conv, rep.key, rep.vars, r.language);
      return;
    } else if (row.status === 'failed') { // the customer asked again: one more try with the same key
      db.prepare("UPDATE tms_actions SET status='pending', attempts=0 WHERE id=?").run(row.id);
      row = { ...row, status: 'pending' };
    }
    row.__success = action.success; row.__next = action.nextState; row.__lang = r.language;
    pending.set(row.id, { success: action.success, nextState: action.nextState });
    await executeRow(row, conv);
  }
  const pending = new Map(); // in-memory success replies; rebuilt from state after a restart (see tick)

  async function executeRow(row, convIn) {
    const conv = convIn || convRow(row.conversation_id);
    if (row.status === 'done') return true;
    if (!cfg.writesEnabled) { if (!row.__queuedMsg) say(conv, 'queued'); return false; }
    // claim the row, so two callers can never send it (and message the customer) twice
    const claim = db.prepare("UPDATE tms_actions SET status='sending', attempts=attempts+1 WHERE id=? AND status IN ('pending','retry')").run(row.id);
    if (!claim.changes) return false;
    try {
      const res = await T(conv).write(row.action, row.awb, JSON.parse(row.params), row.idempotency_key, within(conv, row.__queuedMsg ? 20000 : 4000));
      db.prepare("UPDATE tms_actions SET status='done', response=?, done_at=?, error=NULL WHERE id=?").run(JSON.stringify(res), iso(), row.id);
      const meta = pending.get(row.id); pending.delete(row.id);
      const upd = { needs_attention: 0 };
      const nextState = meta?.nextState || DEFAULT_NEXT[row.action];
      if (nextState) upd.state = nextState;
      if (row.action !== 'opt_out') upd.outcome = row.action === 'payment_mode' ? 'prepaid' : row.action;
      if (['reattempt', 'rto'].includes(row.action)) upd.resolved_at = iso();
      if (RESCUE.has(row.action) && !conv.resolved_at) upd.resolved_at = iso();
      patch(conv.id, upd);
      const c = convRow(conv.id);
      if (row.action !== 'opt_out') for (const rep of meta?.success || defaultSuccess(row, c)) say(c, rep.key, rep.vars, c.language);
      return true;
    } catch (e) {
      const transient = !(e instanceof TmsError) || e.status === 0 || e.status === 429 || e.status >= 500;
      const done = db.prepare('SELECT attempts FROM tms_actions WHERE id=?').get(row.id).attempts;
      if (transient && done < cfg.maxWriteAttempts) {
        // after 10 seconds, then every minute until the desk is alerted, then 2, 4, 8 minutes and every 15
        const wait = done === 1 ? 10000 : Math.min(60000 * 2 ** Math.max(0, done - cfg.alertAfterFailures - 1), 15 * 60000);
        db.prepare("UPDATE tms_actions SET status='retry', error=?, next_at=? WHERE id=?")
          .run(String(e.message), new Date(now().getTime() + wait).toISOString(), row.id);
        if (!row.__queuedMsg && row.action !== 'opt_out') say(conv, 'queued');
        // FR-34: after N failed tries, tell the desk (it shows under "needs attention"; cleared on success)
        const tries = done;
        if (tries >= cfg.alertAfterFailures && !convRow(conv.id).needs_attention) {
          patch(conv.id, { needs_attention: 1 });
          audit(db, 'system', 'write_stuck', 'conversation', conv.id, { action: row.action, tries, error: String(e.message).slice(0, 120) });
        }
        return false;
      }
      db.prepare("UPDATE tms_actions SET status='failed', error=?, done_at=? WHERE id=?").run(`${e.code}: ${e.message}`, iso(), row.id);
      log('error', 'tms_write_failed', { action: row.action, awb: row.awb, code: e.code, tries: done });
      // a failed opt-out keeps the customer opted out here; the desk must record it in the TMS
      if (row.action === 'opt_out') { patch(conv.id, { needs_attention: 1 }); return false; }
      if (row.action === 'address' && /PINCODE|NOT_SERVED/.test(e.code)) {
        const s = JSON.parse(db.prepare('SELECT slots FROM conversations WHERE id=?').get(conv.id).slots); delete s.address;
        patch(conv.id, { state: 'collecting_address', slots: s });
        say(conv, 'pin_unserviceable', { pin: JSON.parse(row.params).pincode }); return false;
      }
      patch(conv.id, { state: 'handed_to_ops', needs_attention: 1 });
      say(conv, 'write_failed'); return false;
    }
  }
  const defaultSuccess = (row, c) => {
    const s = c.slots || {};
    return { reattempt: [{ key: 'reattempt_done', vars: { day: s.dayText, slot: slotName(c.language, s.slot) } }], address: [{ key: 'address_done' }],
      payment_mode: [{ key: 'prepaid_done' }], rto: [{ key: 'rto_done' }] }[row.action] || [];
  };

  // ---------- timers ----------
  const deferred = new Map(); // conversation id -> time before which first contact is not retried
  const failedChecks = new Map(); // conversation id -> consecutive failed pre-contact checks
  let ticking = null, contacting = null;
  /** First messages wait for the TMS budget, so they run beside the timers and retries instead of holding them up. */
  function tick() {
    contacting ||= runContacts().finally(() => { contacting = null; });
    ticking ||= runTick().finally(() => { ticking = null; });
    return Promise.all([contacting, ticking]);
  }
  /** Oldest NDR first. Takes a TMS slot, then picks who gets it, so nobody's chat is locked while waiting. */
  async function runContacts() {
    if (!cfg.outboundEnabled) return;
    const t = now().getTime();
    for (const [id, until] of deferred) if (until <= t) deferred.delete(id);
    const queue = db.prepare(`SELECT c.id FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE c.state='new' AND n.source != 'eval' ORDER BY n.attempted_at ASC LIMIT ?`)
      .all(25 + deferred.size).map((r) => r.id).filter((id) => !deferred.has(id)).slice(0, 25);
    // a customer may write first, or open the chat, while we wait for a slot
    const next = () => { while (queue.length && convRow(queue[0])?.state !== 'new') queue.shift(); return queue[0]; };
    while (cfg.outboundEnabled && next()) {
      await tms.waitForSlot(cfg.tmsWriteReserve ?? 10);
      if (!next()) return;
      const id = queue.shift();
      await withLock(id, () => firstContact(id, { paid: true }));
    }
  }
  async function runTick() {
    const t = now().getTime();
    const ago = (col, min) => new Date(t - min * 60000).toISOString();
    // 1. one reminder for silent customers
    if (cfg.outboundEnabled) for (const r of db.prepare(`SELECT id FROM conversations WHERE owner='bot' AND state IN ('contacted') AND last_customer_at IS NULL
        AND reminders_sent=0 AND first_contact_at<=?`).all(ago('', cfg.reminderMin))) {
      const c = convRow(r.id);
      // opted out through another parcel of the same customer: close this one too, never retry the send
      if (isSuppressed(c.customer_phone)) { patch(c.id, { state: 'opted_out', outcome: 'opt_out' }); continue; }
      if (say(c, 'reminder', { name: (c.customer_name || '').split(' ')[0], brand: c.brand, item: c.item })) patch(c.id, { reminders_sent: 1 });
    }
    // 2. hand over to ops after the reminder; nothing more is sent
    for (const r of db.prepare(`SELECT id FROM conversations WHERE owner='bot' AND state='contacted' AND last_customer_at IS NULL
        AND reminders_sent=1 AND last_bot_at<=?`).all(ago('', cfg.handoffMin))) {
      patch(r.id, { state: 'handed_to_ops', outcome: 'no_reply', needs_attention: 1, resolved_at: iso() });
    }
    // 3. outbox retries
    if (cfg.writesEnabled) for (const row of db.prepare(`SELECT * FROM tms_actions WHERE status IN ('retry','pending') AND next_at<=? ORDER BY id LIMIT 10`).all(iso())) {
      row.__queuedMsg = true;
      await executeRow(row);
    }
  }

  // ---------- desk ----------
  const takeover = (id, user, { force = false } = {}) => withLock(id, async () => {
    const c = convRow(id);
    if (!c) throw new Error('NOT_FOUND');
    if (c.owner === 'human' && c.owner_user !== user && !force) { const e = new Error('CONFLICT_OWNER'); e.owner = c.owner_user; throw e; }
    patch(id, { owner: 'human', owner_user: user, needs_attention: 0 });
    audit(db, user, 'takeover', 'conversation', id);
  });
  const agentReply = (id, user, text) => withLock(id, async () => {
    const c = convRow(id);
    if (c.owner !== 'human' || c.owner_user !== user) { const e = new Error('NOT_OWNER'); throw e; }
    if (isForbidden(text)) throw new Error('PROMISE_BLOCKED'); // the desk may not promise refunds or discounts either
    if (!send(c, { text }, 'agent')) throw new Error('OPTED_OUT');
    audit(db, user, 'agent_reply', 'conversation', id);
  });
  const release = (id, user, close = false) => withLock(id, async () => {
    patch(id, { owner: 'bot', owner_user: null, ...(close ? { state: 'closed_by_agent', resolved_at: iso() } : {}) });
    audit(db, user, close ? 'close' : 'release', 'conversation', id);
  });

  /** Opens a chat for a visitor. Returns null if there is no waiting NDR, or throws BUSY if the TMS cannot be asked now. */
  async function startDemo(reason) {
    for (let i = 0; i < 4; i++) {
      const row = db.prepare(`SELECT c.id FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE c.state='new' AND n.source IN ('poll','webhook','demo')
        ${reason ? 'AND n.reason_code=?' : ''} ORDER BY n.attempted_at DESC LIMIT 1`).get(...(reason ? [reason] : []));
      if (!row) return null;
      await withLock(row.id, () => firstContact(row.id, { urgent: true }));
      const state = convRow(row.id).state;
      if (state === 'contacted') return row.id;
      if (state === 'new') throw new Error('BUSY');
    }
    return null;
  }

  /** The desk presses Retry on a failed write. Same idempotency key, so it is safe. */
  async function retryAction(actionId, user) {
    const row = db.prepare('SELECT * FROM tms_actions WHERE id=?').get(actionId);
    if (!row) throw new Error('NOT_FOUND');
    return withLock(row.conversation_id, async () => {
      const reset = db.prepare("UPDATE tms_actions SET status='retry', attempts=0, error=NULL, next_at=? WHERE id=? AND status IN ('failed','retry')").run(iso(), actionId);
      if (!reset.changes) throw new Error('NOT_RETRYABLE');
      audit(db, user, 'retry_write', 'conversation', row.conversation_id, { action: row.action });
      const ok = await executeRow({ ...db.prepare('SELECT * FROM tms_actions WHERE id=?').get(actionId), __queuedMsg: true });
      return { ok, status: db.prepare('SELECT status FROM tms_actions WHERE id=?').get(actionId).status };
    });
  }

  // ---------- reporting ----------
  function metrics({ brand, from, to } = {}) {
    const cond = ['1=1'], args = [];
    if (brand) { cond.push('n.brand=?'); args.push(brand); }
    if (Number.isFinite(Date.parse(from))) { cond.push('n.attempted_at>=?'); args.push(new Date(from).toISOString()); }
    if (Number.isFinite(Date.parse(to))) { cond.push('n.attempted_at<=?'); args.push(new Date(to).toISOString()); }
    const FROM = 'FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE ' + cond.join(' AND ');
    const inScope = `conversation_id IN (SELECT c.id ${FROM})`;
    const q = (sql) => db.prepare(sql).get(...args);
    const count = (extra) => q(`SELECT COUNT(*) n ${FROM} AND ${extra}`).n;
    const contacted = count('c.first_contact_at IS NOT NULL');
    const replied = count('c.last_customer_at IS NOT NULL');
    const rescuedRows = db.prepare(`SELECT c.first_contact_at f, c.resolved_at r, c.cost_channel + c.cost_llm cost ${FROM}
      AND c.id IN (SELECT conversation_id FROM tms_actions WHERE status='done' AND action IN ('reattempt','address','payment_mode'))`).all(...args);
    const mins = rescuedRows.filter((x) => x.f && x.r).map((x) => (new Date(x.r) - new Date(x.f)) / 60000).sort((a, b) => a - b);
    const median = mins.length ? mins[Math.floor(mins.length / 2)] : null;
    const totalCost = q(`SELECT COALESCE(SUM(c.cost_channel+c.cost_llm),0) c ${FROM}`).c;
    const sla = db.prepare(`SELECT c.first_contact_at f, n.attempted_at a ${FROM} AND c.first_contact_at IS NOT NULL`).all(...args);
    const within = sla.filter((x) => new Date(x.f) - new Date(x.a) <= cfg.firstContactSlaMin * 60000).length;
    const byOutcome = Object.fromEntries(db.prepare(`SELECT COALESCE(c.outcome,c.state) o, COUNT(*) n ${FROM} GROUP BY 1`).all(...args).map((x) => [x.o, x.n]));
    // FR-39: the same figures split by brand and by language
    const split = (col) => db.prepare(`SELECT ${col} k, COUNT(*) total,
        SUM(c.first_contact_at IS NOT NULL) contacted, SUM(c.last_customer_at IS NOT NULL) replied,
        SUM(c.id IN (SELECT conversation_id FROM tms_actions WHERE status='done' AND action IN ('reattempt','address','payment_mode'))) rescued,
        SUM(c.state='opted_out') opted_out, SUM(c.state='handed_to_ops') handed_to_ops,
        ROUND(SUM(c.cost_channel + c.cost_llm), 2) cost
      ${FROM} GROUP BY 1 ORDER BY total DESC`).all(...args)
      .map((x) => ({ ...x, key: x.k ?? 'unknown', k: undefined, cost_per_rescue_inr: x.rescued ? Math.round((x.cost / x.rescued) * 100) / 100 : null }));
    return {
      by_brand: split('n.brand'), by_language: split('c.language'),
      total: q(`SELECT COUNT(*) n ${FROM}`).n, contacted, replied, rescued: rescuedRows.length,
      rto: q(`SELECT COUNT(*) n FROM tms_actions WHERE action='rto' AND status='done' AND ${inScope}`).n,
      no_reply: count("c.outcome='no_reply'"),
      opted_out: count("c.state='opted_out'"),
      handed_to_ops: count("c.state='handed_to_ops'"),
      needs_attention: count('c.needs_attention=1'),
      median_resolve_minutes: median === null ? null : Math.round(median * 10) / 10,
      sla_30min_pct: sla.length ? Math.round((within / sla.length) * 1000) / 10 : null,
      cost_total_inr: Math.round(totalCost * 100) / 100,
      cost_per_rescue_inr: rescuedRows.length ? Math.round((totalCost / rescuedRows.length) * 100) / 100 : null,
      by_outcome: byOutcome,
      failed_actions: q(`SELECT COUNT(*) n FROM tms_actions WHERE status='failed' AND ${inScope}`).n,
      queued_actions: q(`SELECT COUNT(*) n FROM tms_actions WHERE status IN ('pending','retry','sending') AND ${inScope}`).n,
    };
  }

  // ---------- health of the service itself (NFR-13) ----------
  const startedAt = now().getTime();
  let lastAlerts = '';
  function status() {
    const t = now().getTime();
    const queue = db.prepare(`SELECT SUM(status IN ('pending','retry','sending')) queued, SUM(status='failed') failed,
      MIN(CASE WHEN status IN ('pending','retry','sending') THEN created_at END) oldest FROM tms_actions`).get();
    const oldestMin = queue.oldest ? Math.round((t - Date.parse(queue.oldest)) / 60000) : 0;
    const lagSec = Math.round((t - (lastPollOk ?? startedAt)) / 1000);
    const recent = db.prepare(`SELECT c.first_contact_at f, n.attempted_at a FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE c.first_contact_at>=?`)
      .all(new Date(t - 3600e3).toISOString());
    const slaPct = recent.length ? Math.round((recent.filter((x) => Date.parse(x.f) - Date.parse(x.a) <= cfg.firstContactSlaMin * 60000).length / recent.length) * 1000) / 10 : null;
    const waiting = db.prepare("SELECT COUNT(*) n FROM conversations WHERE state='new'").get().n;
    const sorted = [...latencies].sort((a, b) => a - b);
    const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
    const alerts = [];
    const alert = (code, severity, message) => alerts.push({ code, severity, message });
    if (!cfg.writesEnabled) alert('writes_off', 'high', 'TMS writes are switched OFF; confirmed changes are queued');
    if (!cfg.outboundEnabled) alert('outbound_off', 'high', 'Outbound messages are switched OFF');
    if (queue.failed) alert('failed_writes', 'high', `${queue.failed} TMS write(s) failed and need a person`);
    if (oldestMin > 15) alert('queue_age', 'high', `Oldest queued TMS write is ${oldestMin} minutes old`);
    if (lagSec > Math.max(300, cfg.pollSec * 3)) alert('poll_lag', 'high', `No successful TMS poll for ${Math.round(lagSec / 60)} minutes`);
    if (slaPct !== null && slaPct < 95) alert('sla', 'medium', `Only ${slaPct}% of last hour's first messages met the 30-minute target`);
    if (waiting > 500) alert('backlog', 'medium', `${waiting} customers are waiting for a first message (TMS rate limit)`);
    const codes = alerts.map((a) => a.code).join(',');
    if (codes !== lastAlerts) { lastAlerts = codes; log(codes ? 'warn' : 'info', 'alerts', { codes: codes || 'clear' }); }
    return { alerts, queued: queue.queued || 0, failed: queue.failed || 0, oldest_queued_min: oldestMin, waiting_first_contact: waiting,
      poll: { ok_ever: lastPollOk !== null, lag_sec: lagSec }, sla_last_hour_pct: slaPct,
      reply_latency_ms: { samples: sorted.length, p50: pct(0.5), p95: pct(0.95) }, uptime_sec: Math.round((t - startedAt) / 1000) };
  }

  // ---------- test hooks (POST /api/eval/...) ----------
  /** Starts a conversation for one shipment, reading its NDR from the TMS with the caller's own key. */
  async function startEval({ awb, apiKey }) {
    const tag = crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 6);
    if (!limiters.has(tag)) {
      if (limiters.size >= 200) limiters.delete(limiters.keys().next().value);
      limiters.set(tag, apiKey === cfg.tmsKey ? tms.limiter : new Limiter(cfg.tmsRate));
    }
    const client = new TmsClient({ ...cfg, tmsKey: apiKey }, limiters.get(tag));
    const res = await client.call('GET', '/v1/ndr?awb=' + encodeURIComponent(awb) + '&per_page=1', undefined, { budgetMs: 25000 });
    const ev0 = res?.data?.find((e) => e.awb === awb) || res?.data?.[0];
    if (!ev0) throw new TmsError(404, 'NOT_FOUND', 'no NDR for that AWB');
    // Namespace the phone per tenant key so a STOP in one test never suppresses another tester's customer,
    // and make the NDR id unique so the same AWB can be started again.
    const ev = { ...ev0, ndr_id: db.prepare('SELECT 1 FROM ndr_events WHERE ndr_id=?').get(ev0.ndr_id) ? ev0.ndr_id + '~' + crypto.randomBytes(3).toString('hex') : ev0.ndr_id,
      customer: { ...ev0.customer, phone: String(ev0.customer?.phone || '') + '~' + tag } };
    const id = ingest(ev, 'eval');
    if (clients.size >= 500) clients.delete(clients.keys().next().value); // bounded memory
    clients.set(id, client);
    const last = db.prepare('SELECT COALESCE(MAX(id),0) m FROM messages WHERE conversation_id=?').get(id).m;
    await withLock(id, () => firstContact(id, { eval: true }));
    return { id, messages: outAfter(id, last) };
  }
  const outAfter = (id, last) => db.prepare("SELECT text FROM messages WHERE conversation_id=? AND direction='out' AND id>? ORDER BY id").all(id, last).map((m) => ({ text: m.text }));
  /** Delivers one customer message and returns the agent's replies once the turn (incl. any TMS write) is finished. */
  async function evalMessage(id, text) {
    const c = convRow(id);
    if (!c || !clients.has(id)) throw new Error('NOT_FOUND');
    const last = db.prepare('SELECT COALESCE(MAX(id),0) m FROM messages WHERE conversation_id=?').get(id).m;
    await onCustomerMessage(id, text);
    return outAfter(id, last);
  }

  return { startDemo, pollLatest, getSettings, updateSettings, retryAction, status, validEvent, startEval, evalMessage, bus, db, cfg, tms, now, convRow, ingest, pollOnce, firstContact, onCustomerMessage, tick, takeover, agentReply, release, metrics, isSuppressed, TERMINAL };
}
