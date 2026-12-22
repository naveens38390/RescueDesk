// The orchestrator: ingest, outreach, conversation turns, outbox, timers, takeover, metrics.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { nowIso, audit, phoneHash } from './db.js';
import { TmsError, idemKey } from './tms.js';
import { step } from './engine.js';
import { render, firstKey, slotName } from './compose.js';
import { createLlm } from './llm.js';

const TERMINAL = new Set(['opted_out', 'closed_abusive', 'handed_to_ops', 'stale_closed', 'closed_by_agent']);
const RESCUE = new Set(['reattempt', 'address', 'payment_mode']);
const TN_CITIES = new Set(['Chennai', 'Coimbatore']);
const EN_CITIES = new Set(['Bengaluru', 'Hyderabad']);
const DEFAULT_NEXT = { reattempt: 'resolved_reattempt', rto: 'resolved_rto', address: 'collecting_slot', payment_mode: 'collecting_slot' };
const DEAD_SHIPMENT = /^(RTO|DELIVERED|CANCELLED)/;

export function createService({ cfg, db, tms, now = () => new Date(), llm = createLlm(cfg) }) {
  const bus = new EventEmitter();
  const locks = new Map();
  const iso = () => now().toISOString();
  const withLock = (id, fn) => {
    const prev = locks.get(id) || Promise.resolve();
    const next = prev.then(fn, fn);
    locks.set(id, next.catch(() => {}));
    return next;
  };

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
    db.prepare(`UPDATE conversations SET ${keys.map((k) => k + '=?').join(',')} WHERE id=?`)
      .run(...keys.map((k) => (k === 'slots' ? JSON.stringify(fields[k]) : fields[k])), id);
    bus.emit('conv', { id });
  };
  const addMsg = (id, direction, sender, text, extra = {}) => {
    db.prepare('INSERT INTO messages(conversation_id,direction,sender,text,intent,lang,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, direction, sender, text, extra.intent || null, extra.lang || null, iso());
    bus.emit('msg', { id, direction, sender, text, chips: extra.chips || null });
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
    const r = render(key, lang, { ops: cfg.opsContact, ...vars });
    return send(conv, r, sender, opts);
  };

  // ---------- ingest ----------
  function ingest(ev, source) {
    const exists = db.prepare('SELECT 1 FROM ndr_events WHERE ndr_id=?').get(ev.ndr_id);
    if (exists) return null;
    db.prepare(`INSERT INTO ndr_events(ndr_id,awb,brand,reason_code,courier_remark,attempt_no,attempted_at,payment_mode,cod_amount,
      customer_name,customer_phone,preferred_language,address_line1,address_city,address_pincode,items,source,received_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      ev.ndr_id, ev.awb, ev.brand, ev.reason_code, ev.courier_remark, ev.attempt_no, ev.attempted_at, ev.payment_mode, ev.cod_amount,
      ev.customer?.name, ev.customer?.phone, ev.customer?.preferred_language ?? null,
      ev.address?.line1, ev.address?.city, ev.address?.pincode, JSON.stringify(ev.items || []), source, iso());
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO conversations(id,ndr_id,state,created_at,slots) VALUES (?,?,?,?,?)').run(id, ev.ndr_id, 'new', iso(), '{}');
    bus.emit('conv', { id });
    return id;
  }

  /** Walks every page of the open feed. The poller is the source of truth; webhooks are only a hint. */
  async function pollOnce() {
    let page = 1, added = 0, seen = new Set(), complete = false;
    for (;;) {
      const res = await tms.listNdrPage(page, 50, 'open');
      for (const ev of res.data || []) { seen.add(ev.ndr_id); if (ingest(ev, 'poll')) added++; }
      if (!res.next_page) { complete = true; break; }
      page = res.next_page;
    }
    // NDRs that left the open feed (resolved elsewhere) are closed silently, only after a full walk.
    if (complete) {
      const open = db.prepare(`SELECT c.id, c.ndr_id FROM conversations c WHERE c.state IN ('new','contacted','collecting_slot','collecting_address','awaiting_confirm')`).all();
      for (const o of open) if (!seen.has(o.ndr_id)) { patch(o.id, { state: 'stale_closed', outcome: 'closed_in_tms', resolved_at: iso() }); }
    }
    return { added, total: seen.size };
  }

  // ---------- outreach ----------
  function openingLanguage(conv) {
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
   */
  async function firstContact(id) {
    const conv = convRow(id);
    if (!conv || conv.state !== 'new') return;
    if (isSuppressed(conv.customer_phone)) { patch(id, { state: 'opted_out', outcome: 'opt_out' }); return; }
    const reserve = cfg.tmsWriteReserve ?? 10;
    if (!tms.canCheckShipment(reserve)) return; // no spare TMS tokens this tick; try again on the next one
    try {
      const s = await tms.shipment(conv.awb, { reserve });
      if (s.opted_out) { suppress(conv.customer_phone, 'tms_opted_out'); patch(id, { state: 'opted_out', outcome: 'opt_out' }); audit(db, 'system', 'tms_opted_out', 'conversation', id, {}); return; }
      const st = String(s.status || '');
      if (DEAD_SHIPMENT.test(st) || /^REATTEMPT_SCHEDULED/.test(st)) { patch(id, { state: 'stale_closed', outcome: 'already_resolved', resolved_at: iso() }); return; }
    } catch (e) {
      if (e.status !== 404) return; // TMS down or limited: wait, do not contact blind
    }
    const lang = openingLanguage(conv);
    patch(id, { language: lang });
    conv.language = lang;
    const vars = { name: (conv.customer_name || '').split(' ')[0] || '', brand: conv.brand, item: conv.item };
    // FR-09: when the language is only a guess from the city (no stated preference), add the same message in a
    // second language so the customer can answer in whichever they prefer; the language locks on their first reply.
    const guessed = !['en', 'hi', 'ta'].includes(conv.preferred_language);
    const alt = !guessed ? null : lang === 'ta' ? 'en' : lang === 'en' ? 'hinglish' : null;
    const V = { ops: cfg.opsContact, ...vars };
    const main = render(firstKey(conv.reason_code), lang, V);
    const opener = alt ? { ...main, text: main.text + '\n\n' + render(firstKey(conv.reason_code), alt, V).text } : main;
    if (send(conv, opener, 'bot')) {
      patch(id, { state: 'contacted', first_contact_at: iso(), cost_channel: cfg.costChannel });
    }
  }

  // ---------- turns ----------
  const pincodeCheck = async (pin) => {
    try {
      const r = await tms.pincode(pin);
      if (!r.valid) return { ok: false, reason: 'invalid' };
      return r.serviceable ? { ok: true } : { ok: false, reason: 'unserviceable' };
    } catch { return { ok: true, unchecked: true }; } // TMS rejects at write time anyway; do not block the chat
  };

  function onCustomerMessage(id, text) {
    return withLock(id, async () => {
      const conv = convRow(id);
      if (!conv) throw new Error('NOT_FOUND');
      addMsg(id, 'in', 'customer', text);
      patch(id, { last_customer_at: iso() });
      if (conv.owner === 'human') { patch(id, { needs_attention: 1 }); return; }
      if (TERMINAL.has(conv.state) && conv.state !== 'handed_to_ops') return; // never message again
      if (conv.state === 'handed_to_ops') { patch(id, { needs_attention: 1 }); return; }
      if (conv.state === 'new') { await firstContact(id); const c2 = convRow(id); if (c2.state === 'opted_out') return; }
      if (isSuppressed(conv.customer_phone)) return;
      if (/^resolved_/.test(conv.state)) { patch(id, { needs_attention: 1 }); return; }

      const r = await step(conv, text, { now: now(), maxMisses: cfg.maxMisses, checkPincode: pincodeCheck, llm });
      const lang = r.language;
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
    });
  }

  // ---------- TMS write-back (outbox) ----------
  async function runNewAction(conv, action, r) {
    if (action.type !== 'opt_out') {
      try {
        const s = await tms.shipment(conv.awb);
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
    }
    row.__success = action.success; row.__next = action.nextState; row.__lang = r.language;
    pending.set(row.id, { success: action.success, nextState: action.nextState });
    await executeRow(row, conv);
  }
  const pending = new Map(); // in-memory success replies; rebuilt from state after a restart (see tick)

  async function executeRow(row, convIn) {
    const conv = convIn || convRow(row.conversation_id);
    if (row.status === 'done') return true;
    if (!cfg.writesEnabled) { say(conv, 'queued'); return false; }
    db.prepare("UPDATE tms_actions SET status='sending', attempts=attempts+1 WHERE id=?").run(row.id);
    try {
      const res = await tms.write(row.action, row.awb, JSON.parse(row.params), row.idempotency_key);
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
      if (transient) {
        db.prepare("UPDATE tms_actions SET status='retry', error=?, next_at=? WHERE id=?")
          .run(String(e.message), new Date(now().getTime() + 60000).toISOString(), row.id);
        if (!row.__queuedMsg) say(conv, 'queued');
        // FR-34: after N failed tries, tell the desk (it shows under "needs attention"; cleared on success)
        const tries = db.prepare('SELECT attempts FROM tms_actions WHERE id=?').get(row.id).attempts;
        if (tries >= cfg.alertAfterFailures && !convRow(conv.id).needs_attention) {
          patch(conv.id, { needs_attention: 1 });
          audit(db, 'system', 'write_stuck', 'conversation', conv.id, { action: row.action, tries, error: String(e.message).slice(0, 120) });
        }
        return false;
      }
      db.prepare("UPDATE tms_actions SET status='failed', error=?, done_at=? WHERE id=?").run(`${e.code}: ${e.message}`, iso(), row.id);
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
  async function tick() {
    const t = now().getTime();
    const ago = (col, min) => new Date(t - min * 60000).toISOString();
    // 1. first contact, oldest NDR first
    for (const r of db.prepare(`SELECT c.id FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE c.state='new' ORDER BY n.attempted_at ASC LIMIT 25`).all()) await withLock(r.id, () => firstContact(r.id));
    // 2. one reminder for silent customers
    for (const r of db.prepare(`SELECT id FROM conversations WHERE owner='bot' AND state IN ('contacted') AND last_customer_at IS NULL
        AND reminders_sent=0 AND first_contact_at<=?`).all(ago('', cfg.reminderMin))) {
      const c = convRow(r.id);
      if (say(c, 'reminder', { name: (c.customer_name || '').split(' ')[0], brand: c.brand, item: c.item })) patch(c.id, { reminders_sent: 1 });
    }
    // 3. hand over to ops after the reminder; nothing more is sent
    for (const r of db.prepare(`SELECT id FROM conversations WHERE owner='bot' AND state='contacted' AND last_customer_at IS NULL
        AND reminders_sent=1 AND last_bot_at<=?`).all(ago('', cfg.handoffMin))) {
      patch(r.id, { state: 'handed_to_ops', outcome: 'no_reply', needs_attention: 1, resolved_at: iso() });
    }
    // 4. outbox retries
    for (const row of db.prepare(`SELECT * FROM tms_actions WHERE status IN ('retry','pending') AND next_at<=? ORDER BY id LIMIT 10`).all(iso())) {
      row.__queuedMsg = true;
      await executeRow(row);
    }
  }

  // ---------- desk ----------
  const takeover = (id, user) => withLock(id, async () => {
    const c = convRow(id);
    if (!c) throw new Error('NOT_FOUND');
    if (c.owner === 'human' && c.owner_user !== user) { const e = new Error('CONFLICT_OWNER'); e.owner = c.owner_user; throw e; }
    patch(id, { owner: 'human', owner_user: user, needs_attention: 0 });
    audit(db, user, 'takeover', 'conversation', id);
  });
  const agentReply = (id, user, text) => withLock(id, async () => {
    const c = convRow(id);
    if (c.owner !== 'human' || c.owner_user !== user) { const e = new Error('NOT_OWNER'); throw e; }
    if (!send(c, { text }, 'agent')) throw new Error('OPTED_OUT');
    audit(db, user, 'agent_reply', 'conversation', id);
  });
  const release = (id, user, close = false) => withLock(id, async () => {
    patch(id, { owner: 'bot', owner_user: null, ...(close ? { state: 'closed_by_agent', resolved_at: iso() } : {}) });
    audit(db, user, close ? 'close' : 'release', 'conversation', id);
  });

  // ---------- reporting ----------
  function metrics() {
    const q = (sql, ...a) => db.prepare(sql).get(...a);
    const contacted = q("SELECT COUNT(*) n FROM conversations WHERE first_contact_at IS NOT NULL").n;
    const replied = q('SELECT COUNT(*) n FROM conversations WHERE last_customer_at IS NOT NULL').n;
    const rescuedRows = db.prepare(`SELECT c.first_contact_at f, c.resolved_at r, c.cost_channel + c.cost_llm cost FROM conversations c
      WHERE c.id IN (SELECT conversation_id FROM tms_actions WHERE status='done' AND action IN ('reattempt','address','payment_mode'))`).all();
    const mins = rescuedRows.filter((x) => x.f && x.r).map((x) => (new Date(x.r) - new Date(x.f)) / 60000).sort((a, b) => a - b);
    const median = mins.length ? mins[Math.floor(mins.length / 2)] : null;
    const totalCost = q('SELECT COALESCE(SUM(cost_channel+cost_llm),0) c FROM conversations').c;
    const sla = db.prepare(`SELECT c.first_contact_at f, n.attempted_at a FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE c.first_contact_at IS NOT NULL`).all();
    const within = sla.filter((x) => new Date(x.f) - new Date(x.a) <= cfg.firstContactSlaMin * 60000).length;
    const byOutcome = Object.fromEntries(db.prepare('SELECT COALESCE(outcome,state) o, COUNT(*) n FROM conversations GROUP BY 1').all().map((x) => [x.o, x.n]));
    // FR-39: the same figures split by brand and by language
    const split = (col) => db.prepare(`SELECT ${col} k, COUNT(*) total,
        SUM(c.first_contact_at IS NOT NULL) contacted, SUM(c.last_customer_at IS NOT NULL) replied,
        SUM(c.id IN (SELECT conversation_id FROM tms_actions WHERE status='done' AND action IN ('reattempt','address','payment_mode'))) rescued,
        SUM(c.state='opted_out') opted_out, SUM(c.state='handed_to_ops') handed_to_ops,
        ROUND(SUM(c.cost_channel + c.cost_llm), 2) cost
      FROM conversations c JOIN ndr_events n USING(ndr_id) GROUP BY 1 ORDER BY total DESC`).all()
      .map((x) => ({ ...x, key: x.k ?? 'unknown', k: undefined, cost_per_rescue_inr: x.rescued ? Math.round((x.cost / x.rescued) * 100) / 100 : null }));
    return {
      by_brand: split('n.brand'), by_language: split('c.language'),
      total: q('SELECT COUNT(*) n FROM conversations').n, contacted, replied, rescued: rescuedRows.length,
      rto: q("SELECT COUNT(*) n FROM tms_actions WHERE action='rto' AND status='done'").n,
      opted_out: q("SELECT COUNT(*) n FROM conversations WHERE state='opted_out'").n,
      handed_to_ops: q("SELECT COUNT(*) n FROM conversations WHERE state='handed_to_ops'").n,
      needs_attention: q('SELECT COUNT(*) n FROM conversations WHERE needs_attention=1').n,
      median_resolve_minutes: median === null ? null : Math.round(median * 10) / 10,
      sla_30min_pct: sla.length ? Math.round((within / sla.length) * 1000) / 10 : null,
      cost_total_inr: Math.round(totalCost * 100) / 100,
      cost_per_rescue_inr: rescuedRows.length ? Math.round((totalCost / rescuedRows.length) * 100) / 100 : null,
      by_outcome: byOutcome,
      failed_actions: q("SELECT COUNT(*) n FROM tms_actions WHERE status='failed'").n,
      queued_actions: q("SELECT COUNT(*) n FROM tms_actions WHERE status IN ('pending','retry','sending')").n,
    };
  }

  return { bus, db, cfg, tms, now, convRow, ingest, pollOnce, firstContact, onCustomerMessage, tick, takeover, agentReply, release, metrics, isSuppressed, TERMINAL };
}
