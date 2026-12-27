import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb, seedUsers, audit, nowIso } from './db.js';
import { TmsClient } from './tms.js';
import { createService } from './service.js';
import { verifyPassword, hashPassword, safeEqual, sha256, clientIp, createThrottle } from './security.js';
import { purgeOld, backup, toCsv, exportRows } from './ops.js';
import { log } from './log.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const maskPhone = (p) => (p ? '******' + String(p).split('~')[0].slice(-4) : '');
const SESSION_MS = 24 * 3600 * 1000;
const MAX_BODY = 64 * 1024;
const RANK = { agent: 1, lead: 2, admin: 3 };
// Unknown email: still spend the time of a password check, so responses do not reveal which accounts exist.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export function createServer(cfg, { db = openDb(cfg.dbPath), tms = new TmsClient(cfg), now } = {}) {
  seedUsers(db, { adminPassword: cfg.adminPassword });
  const svc = createService({ cfg, db, tms, now });
  const clock = () => (now ? now() : new Date());
  const SEC = {
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Cross-Origin-Opener-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  };
  const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https';
  const json = (res, code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
  const fail = (res, code, c, m) => json(res, code, { error: { code: c, message: m } });

  /** JSON object body, at most 64 KB. Anything else is refused, never guessed at. */
  const readBody = (req) => new Promise((ok, bad) => {
    let size = 0, over = false;
    const parts = [];
    req.on('data', (d) => {
      if (over) return; // keep draining so the 413 can still be delivered
      size += d.length;
      if (size > MAX_BODY) { over = true; bad(new HttpError(413, 'TOO_LARGE', 'request body too large')); } else parts.push(d);
    });
    req.on('end', () => {
      if (over) return;
      if (!size) return ok({});
      try {
        const v = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (!v || typeof v !== 'object' || Array.isArray(v)) return bad(new HttpError(400, 'VALIDATION', 'JSON object expected'));
        ok(v);
      } catch { bad(new HttpError(400, 'VALIDATION', 'invalid JSON')); }
    });
    req.on('error', bad);
  });

  const cookie = (req, n) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find((c) => c[0] === n)?.[1];
  // Only a hash of the session token is stored, so a copy of the database cannot be used to sign in.
  const session = (req) => {
    const t = cookie(req, 'rd_session');
    if (!t) return null;
    const s = db.prepare('SELECT * FROM sessions WHERE token=?').get(sha256(t));
    if (s && Date.parse(s.created_at) + SESSION_MS < clock().getTime()) { db.prepare('DELETE FROM sessions WHERE token=?').run(s.token); return null; }
    return s || null;
  };

  // Login throttle: 8 failures per client per 15 minutes (slows password guessing on a public URL).
  const logins = createThrottle({ windowMs: 15 * 60000 });
  // Request throttle per client: protects the TMS budget and the database from a runaway or hostile client.
  const hits = createThrottle({ windowMs: 60000 });
  const limit = (req, bucket, max) => { if (!hits.take(bucket + ':' + clientIp(req), max)) throw new HttpError(429, 'RATE_LIMITED', 'too many requests, please slow down'); };
  // Health check result is cached so an uptime monitor does not spend TMS rate-limit tokens.
  let healthCache = { at: 0, tms: 'unknown' };
  const stats = { requests: 0, errors: 0 };

  const streams = new Map(); // client -> open event streams
  let openStreams = 0;
  const sse = (req, res, onSub) => {
    const ip = clientIp(req);
    if (openStreams >= 300 || (streams.get(ip) || 0) >= 20) throw new HttpError(429, 'TOO_MANY_STREAMS', 'too many live connections');
    openStreams++; streams.set(ip, (streams.get(ip) || 0) + 1);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    const off = onSub((ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
    res.on('close', () => {
      clearInterval(ping); off(); openStreams--;
      const n = (streams.get(ip) || 1) - 1;
      if (n > 0) streams.set(ip, n); else streams.delete(ip);
    });
  };
  svc.bus.setMaxListeners(0);

  /** M4: one ordered timeline of everything that happened to a shipment's rescue attempt. */
  const timelineFor = (c) => {
    const ev = [];
    const add = (at, kind, title, detail) => at && ev.push({ at, kind, title, ...(detail ? { detail } : {}) });
    const n = db.prepare('SELECT source, received_at FROM ndr_events WHERE ndr_id=?').get(c.ndr_id) || {};
    add(c.attempted_at, 'tms', 'Delivery failed at the door', c.reason_code);
    add(n.received_at, 'system', 'NDR received', 'via ' + (n.source || 'unknown'));
    for (const m of db.prepare('SELECT direction,sender,text,intent,created_at FROM messages WHERE conversation_id=? ORDER BY id').all(c.id))
      add(m.created_at, m.direction === 'in' ? 'customer' : m.sender === 'agent' ? 'agent' : 'bot', (m.direction === 'in' ? 'Customer: ' : m.sender === 'agent' ? 'Agent: ' : 'Bot: ') + m.text.slice(0, 160), m.intent || undefined);
    for (const a of db.prepare('SELECT action,params,status,attempts,error,created_at,done_at FROM tms_actions WHERE conversation_id=? ORDER BY id').all(c.id)) {
      add(a.created_at, 'tms', 'TMS write queued: ' + a.action, a.params);
      if (a.status === 'done') add(a.done_at, 'tms', 'TMS write succeeded: ' + a.action, a.attempts > 1 ? a.attempts + ' tries, same idempotency key' : undefined);
      else if (a.status === 'failed') add(a.done_at, 'tms', 'TMS write failed: ' + a.action, a.error);
      else if (a.error) add(a.created_at, 'tms', 'TMS write retrying: ' + a.action, a.error);
    }
    for (const x of db.prepare("SELECT actor,action,detail,at FROM audit_log WHERE entity='conversation' AND entity_id=? ORDER BY id").all(c.id)) {
      const d = JSON.parse(x.detail || '{}');
      add(x.at, x.action === 'state_change' ? 'state' : 'desk', x.action === 'state_change' ? `State: ${d.from || 'new'} to ${d.to}` : x.action.replace(/_/g, ' ') + (x.actor !== 'system' ? ' by ' + x.actor : ''), x.action === 'state_change' ? d.outcome : Object.keys(d).length ? JSON.stringify(d) : undefined);
    }
    return ev.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  };
  const msgs = (id, since = 0) => db.prepare('SELECT id,direction,sender,text,intent,lang,created_at FROM messages WHERE conversation_id=? AND id>? ORDER BY id').all(id, since);

  const handler = async (req, res) => {
    stats.requests++;
    for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
    if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      if (p.startsWith('/api/')) return await api(req, res, url, p);
      // static files
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'METHOD_NOT_ALLOWED', 'GET only');
      const full = path.normalize(path.join(WEB, p === '/' ? '/index.html' : p));
      if (!full.startsWith(WEB + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(full).on('error', () => res.destroy()).pipe(res);
    } catch (e) {
      if (e instanceof HttpError) { if (!res.headersSent) fail(res, e.status, e.code, e.message); return; }
      stats.errors++;
      log('error', 'request_failed', { method: req.method, path: String(req.url).split('?')[0], error: e.message });
      if (!res.headersSent) fail(res, 500, 'INTERNAL', 'internal error');
      else res.destroy();
    }
  };

  async function api(req, res, url, p) {
    const m = req.method;
    if (m === 'GET' && p === '/api/health') {
      if (Date.now() - healthCache.at > 60000) {
        healthCache = { at: Date.now(), tms: healthCache.tms }; // one probe at a time
        if (tms.lastOkAt > Date.now() - 120000) healthCache.tms = 'reachable'; // regular traffic already proves it
        else try { await tms.pincode('560038', { budgetMs: 3000 }); healthCache.tms = 'reachable'; } catch { healthCache.tms = 'unreachable'; }
      }
      let dbOk = true;
      try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
      return json(res, dbOk ? 200 : 503, { ok: dbOk, tms: healthCache.tms, writes_enabled: cfg.writesEnabled });
    }
    limit(req, 'api', 600);
    // A browser sends Origin on cross-site requests: state-changing calls from another site are refused.
    if (m !== 'GET' && req.headers.origin && !p.startsWith('/api/eval/') && !p.startsWith('/api/webhooks/')) {
      let host = null;
      try { host = new URL(req.headers.origin).host; } catch { /* "null" origin */ }
      if (host !== req.headers.host) return fail(res, 403, 'BAD_ORIGIN', 'cross-site request refused');
    }

    if (m === 'POST' && p === '/api/auth/login') {
      const ip = clientIp(req);
      if (logins.over(ip, 8)) return fail(res, 429, 'TOO_MANY_ATTEMPTS', 'too many failed logins, try again in 15 minutes');
      const b = await readBody(req);
      const u = db.prepare('SELECT * FROM users WHERE email=?').get(String(b.email || ''));
      const good = verifyPassword(String(b.password || '').slice(0, 200), u ? u.password_hash : DUMMY_HASH) && !!u;
      if (!good) { logins.add(ip); log('warn', 'login_failed', {}); return fail(res, 401, 'UNAUTHORIZED', 'bad credentials'); }
      logins.reset(ip);
      const token = crypto.randomBytes(24).toString('hex');
      db.prepare('INSERT INTO sessions(token,email,role,created_at) VALUES (?,?,?,?)').run(sha256(token), u.email, u.role, nowIso());
      audit(db, u.email, 'login', 'user', u.email);
      return json(res, 200, { email: u.email, role: u.role }, { 'Set-Cookie': `rd_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400${isHttps(req) ? '; Secure' : ''}` });
    }
    if (m === 'POST' && p === '/api/auth/logout') {
      const t = cookie(req, 'rd_session');
      if (t) db.prepare('DELETE FROM sessions WHERE token=?').run(sha256(t));
      return json(res, 200, { ok: true }, { 'Set-Cookie': 'rd_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0' });
    }
    if (m === 'POST' && p === '/api/webhooks/ndr') {
      if (cfg.webhookSecret && !safeEqual(req.headers['x-webhook-secret'] || '', cfg.webhookSecret)) return fail(res, 401, 'UNAUTHORIZED', 'bad secret');
      const b = await readBody(req);
      const ev = b.data || b.ndr || b;
      if (!svc.validEvent(ev)) return fail(res, 400, 'VALIDATION', 'ndr_id and awb required');
      const id = svc.ingest(ev, 'webhook');
      return json(res, 200, { accepted: true, duplicate: !id });
    }

    // ---- customer chat (the conversation id is an unguessable UUID) ----
    let mm;
    if ((mm = p.match(/^\/api\/chat\/([0-9a-f-]{36})(\/messages|\/stream)?$/))) {
      const id = mm[1], c = svc.convRow(id);
      if (!c) return fail(res, 404, 'NOT_FOUND', 'no such chat');
      if (!mm[2] && m === 'GET') {
        // the customer view never shows internal intent labels
        return json(res, 200, { id, brand: c.brand, item: c.item, language: c.language, state: c.state, messages: msgs(id).map(({ intent, ...x }) => x) });
      }
      if (mm[2] === '/messages' && m === 'POST') {
        limit(req, 'chat', 60);
        if (!hits.take('conv:' + id, 30)) return fail(res, 429, 'RATE_LIMITED', 'too many messages, please wait a minute');
        const b = await readBody(req);
        const text = typeof b.text === 'string' ? b.text.trim().slice(0, 1000) : '';
        if (!text) return fail(res, 400, 'VALIDATION', 'text required');
        if (db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND direction='in'").get(id).n >= 200) return fail(res, 429, 'RATE_LIMITED', 'this chat is full; the delivery desk will help you');
        await svc.onCustomerMessage(id, text);
        return json(res, 202, { accepted: true });
      }
      if (mm[2] === '/stream' && m === 'GET') {
        return sse(req, res, (emit) => {
          const h = (e) => { if (e.id === id) emit('msg', e); };
          svc.bus.on('msg', h); return () => svc.bus.off('msg', h);
        });
      }
    }
    if (m === 'POST' && p === '/api/demo/new') {
      limit(req, 'demo', 10);
      const b = await readBody(req);
      const reason = typeof b.reason === 'string' ? b.reason : null;
      try {
        const id = await svc.startDemo(reason);
        if (!id) return fail(res, 404, 'NOT_FOUND', 'no untouched NDR yet (wait for the first poll)');
        return json(res, 200, { id });
      } catch (e) {
        if (e.message === 'BUSY') return fail(res, 503, 'TMS_BUSY', 'the delivery system is busy, please try again in a few seconds');
        throw e;
      }
    }

    // ---- test hooks for the contest's automated tests (off unless EVAL_HOOKS_ENABLED=true) ----
    if (p.startsWith('/api/eval/')) {
      if (!cfg.evalHooks) return fail(res, 404, 'NOT_FOUND', 'unknown route');
      limit(req, 'eval', 300);
      let mm;
      if (m === 'POST' && p === '/api/eval/conversations') {
        const b = await readBody(req);
        if (typeof b.awb !== 'string' || !b.awb || b.awb.length > 80 || typeof b.tms_api_key !== 'string' || !/^[\x21-\x7e]{1,300}$/.test(b.tms_api_key)) return fail(res, 400, 'VALIDATION', 'awb and tms_api_key required');
        try {
          const r = await svc.startEval({ awb: b.awb, apiKey: b.tms_api_key });
          return json(res, 200, { conversation_id: r.id, messages: r.messages });
        } catch (e) {
          if (e.status === 404) return fail(res, 404, 'NOT_FOUND', 'no NDR for that AWB');
          if (e.status === 401 || e.status === 403) return fail(res, 401, 'UNAUTHORIZED', 'TMS rejected the key');
          log('error', 'eval_start_failed', { error: e.message });
          return fail(res, 502, 'TMS_UNAVAILABLE', 'could not read the NDR from the TMS');
        }
      }
      if (m === 'POST' && (mm = p.match(/^\/api\/eval\/conversations\/([0-9a-f-]{36})\/messages$/))) {
        const b = await readBody(req);
        if (typeof b.text !== 'string' || !b.text.trim()) return fail(res, 400, 'VALIDATION', 'text required');
        try { return json(res, 200, { messages: await svc.evalMessage(mm[1], b.text.slice(0, 2000)) }); }
        catch (e) { if (e.message === 'NOT_FOUND') return fail(res, 404, 'NOT_FOUND', 'no such conversation'); throw e; }
      }
      return fail(res, 404, 'NOT_FOUND', 'unknown route');
    }

    // ---- console (auth required) ----
    const s = session(req);
    if (!s) return fail(res, 401, 'UNAUTHORIZED', 'login required');
    const need = (role) => { if (RANK[s.role] < RANK[role]) throw new HttpError(403, 'FORBIDDEN', `this needs the ${role} role`); };
    const q = url.searchParams;
    if (m === 'GET' && p === '/api/auth/me') return json(res, 200, { email: s.email, role: s.role });
    if (m === 'GET' && p === '/api/metrics') return json(res, 200, svc.metrics({ brand: q.get('brand'), from: q.get('from'), to: q.get('to') }));
    if (m === 'GET' && p === '/api/console/status') return json(res, 200, { ...svc.status(), http: stats });
    if (m === 'GET' && p === '/api/console/brands') return json(res, 200, db.prepare('SELECT DISTINCT brand FROM ndr_events WHERE brand IS NOT NULL ORDER BY brand').all().map((r) => r.brand));
    if (m === 'GET' && p === '/api/console/export.csv') {
      need('lead');
      const rows = exportRows(db);
      audit(db, s.email, 'export', 'database', 'conversations', { rows: rows.length });
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="rescuedesk.csv"', 'Cache-Control': 'no-store' });
      return res.end(toCsv(rows, ['awb', 'brand', 'reason_code', 'language', 'state', 'outcome', 'attempted_at', 'first_contact_at', 'resolved_at', 'reminders_sent', 'cost_inr']));
    }
    if (p === '/api/admin/settings') {
      need('admin');
      if (m === 'GET') return json(res, 200, svc.getSettings());
      if (m === 'POST') {
        const b = await readBody(req);
        try { return json(res, 200, svc.updateSettings(s.email, b)); }
        catch (e) { if (e.message === 'INVALID_SETTING') return fail(res, 400, 'VALIDATION', 'invalid value for ' + e.key); throw e; }
      }
    }
    if (m === 'POST' && p === '/api/admin/poll') {
      limit(req, 'poll', 4);
      // After a restart a full read of the feed can take minutes: answer within 3 seconds and let it carry on.
      const run = svc.pollLatest();
      run.catch(() => {}); // still reported below if it fails in time
      let timer;
      const slow = new Promise((r) => { timer = setTimeout(r, 3000, { running: true }); });
      try { return json(res, 200, await Promise.race([run, slow]).finally(() => clearTimeout(timer))); }
      catch (e) { log('warn', 'manual_poll_failed', { error: e.message }); return fail(res, 502, 'TMS_UNAVAILABLE', 'the TMS could not be read'); }
    }
    if ((mm = p.match(/^\/api\/console\/actions\/(\d{1,12})\/retry$/)) && m === 'POST') {
      try { return json(res, 200, await svc.retryAction(Number(mm[1]), s.email)); }
      catch (e) {
        if (e.message === 'NOT_FOUND') return fail(res, 404, 'NOT_FOUND', 'no such action');
        if (e.message === 'NOT_RETRYABLE') return fail(res, 409, 'NOT_RETRYABLE', 'this write is not waiting or failed');
        throw e;
      }
    }
    if (m === 'GET' && p === '/api/console/conversations') {
      const where = [], args = [];
      if (q.get('state')) { where.push('c.state=?'); args.push(q.get('state')); }
      if (q.get('brand')) { where.push('n.brand=?'); args.push(q.get('brand')); }
      if (q.get('reason')) { where.push('n.reason_code=?'); args.push(q.get('reason')); }
      if (q.get('lang')) { where.push('c.language=?'); args.push(q.get('lang')); }
      if (q.get('attention') === '1') where.push('c.needs_attention=1');
      // age of the NDR since the failed attempt: age=lt1h | 1h-24h | gt24h
      const cut = (h) => new Date(clock().getTime() - h * 3600e3).toISOString();
      const age = q.get('age');
      if (age === 'lt1h') { where.push('n.attempted_at>?'); args.push(cut(1)); }
      else if (age === '1h-24h') { where.push('n.attempted_at<=? AND n.attempted_at>?'); args.push(cut(1), cut(24)); }
      else if (age === 'gt24h') { where.push('n.attempted_at<=?'); args.push(cut(24)); }
      if (q.get('active') === '1') where.push("c.first_contact_at IS NOT NULL");
      const rows = db.prepare(`SELECT c.id, c.state, c.owner, c.owner_user, c.outcome, c.language, c.needs_attention, c.first_contact_at, c.last_customer_at, c.last_bot_at,
        n.brand, n.reason_code, n.customer_name, n.customer_phone, n.attempted_at, n.address_city city,
        (SELECT text FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) last_text
        FROM conversations c JOIN ndr_events n USING(ndr_id) ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY c.needs_attention DESC, c.last_customer_at IS NOT NULL DESC, COALESCE(c.last_customer_at, c.first_contact_at, n.attempted_at) DESC LIMIT 200`).all(...args);
      const sla = cfg.firstContactSlaMin * 60000, t = clock().getTime();
      return json(res, 200, rows.map((r) => ({ ...r, customer_phone: maskPhone(r.customer_phone),
        age_min: Math.max(0, Math.round((t - Date.parse(r.attempted_at)) / 60000)),
        sla_breached: (r.first_contact_at ? Date.parse(r.first_contact_at) : t) - Date.parse(r.attempted_at) > sla })));
    }
    if ((mm = p.match(/^\/api\/console\/conversations\/([0-9a-f-]{36})(?:\/(takeover|messages|release))?$/))) {
      const id = mm[1], c = svc.convRow(id);
      if (!c) return fail(res, 404, 'NOT_FOUND', 'no such conversation');
      if (!mm[2] && m === 'GET') {
        const actions = db.prepare('SELECT id,action,params,status,attempts,error,created_at,done_at FROM tms_actions WHERE conversation_id=? ORDER BY id').all(id);
        const { customer_phone, items, ...safe } = c;
        // FR-37: first-contact SLA (30 min from the failed attempt)
        const due = new Date(Date.parse(c.attempted_at) + cfg.firstContactSlaMin * 60000);
        const nowT = clock();
        const sla = { due_at: due.toISOString(), first_contact_at: c.first_contact_at || null,
          status: c.first_contact_at ? (new Date(c.first_contact_at) <= due ? 'met' : 'breached') : (nowT > due ? 'breached' : 'running'),
          minutes: c.first_contact_at ? Math.round((new Date(c.first_contact_at) - Date.parse(c.attempted_at)) / 6000) / 10 : Math.round((nowT - Date.parse(c.attempted_at)) / 6000) / 10 };
        return json(res, 200, { ...safe, customer_phone: maskPhone(customer_phone), opted_out: c.state === 'opted_out' || svc.isSuppressed(customer_phone || ''),
          messages: msgs(id), actions, sla, timeline: timelineFor(c) });
      }
      try {
        if (mm[2] === 'takeover' && m === 'POST') {
          const b = await readBody(req);
          if (b.force) need('lead'); // only a lead may take a chat away from a colleague
          await svc.takeover(id, s.email, { force: !!b.force });
          return json(res, 200, { ok: true });
        }
        if (mm[2] === 'messages' && m === 'POST') { const b = await readBody(req); const text = typeof b.text === 'string' ? b.text.trim().slice(0, 1000) : ''; if (!text) return fail(res, 400, 'VALIDATION', 'text required'); await svc.agentReply(id, s.email, text); return json(res, 200, { ok: true }); }
        if (mm[2] === 'release' && m === 'POST') {
          const b = await readBody(req);
          if (c.owner === 'human' && c.owner_user !== s.email) need('lead');
          await svc.release(id, s.email, !!b.close);
          return json(res, 200, { ok: true });
        }
      } catch (e) {
        if (e.message === 'CONFLICT_OWNER') return fail(res, 409, 'CONFLICT_OWNER', `already owned by ${e.owner}`);
        if (e.message === 'NOT_OWNER') return fail(res, 409, 'NOT_OWNER', 'take over first');
        if (e.message === 'OPTED_OUT') return fail(res, 409, 'OPTED_OUT', 'customer opted out; message not sent');
        if (e.message === 'PROMISE_BLOCKED') return fail(res, 422, 'PROMISE_BLOCKED', 'not sent: the desk may not promise refunds, discounts or free delivery');
        throw e;
      }
    }
    if (m === 'GET' && p === '/api/console/stream') {
      return sse(req, res, (emit) => {
        const a = (e) => emit('conv', e), b = (e) => emit('msg', { id: e.id });
        svc.bus.on('conv', a); svc.bus.on('msg', b);
        return () => { svc.bus.off('conv', a); svc.bus.off('msg', b); };
      });
    }
    return fail(res, 404, 'NOT_FOUND', 'unknown route');
  }

  const server = http.createServer(handler);
  server.headersTimeout = 20000;
  server.requestTimeout = 60000; // slow-loris protection; event streams are responses, so they are unaffected
  server.maxHeadersCount = 100;
  let timers = [];
  const startLoops = () => {
    const safe = (name, fn) => async () => { try { await fn(); } catch (e) { log('error', name + '_failed', { error: e.message }); } };
    const report = (r) => { if (r.added) log('info', 'poll', { added: r.added, open: r.total }); };
    // Every minute: only the end of the feed. Every few minutes: the whole feed, which also notices NDRs closed elsewhere.
    const poll = safe('poll', async () => report(await svc.pollLatest()));
    const fullPoll = safe('full_poll', async () => report(await svc.pollOnce()));
    const housekeeping = safe('housekeeping', async () => {
      purgeOld(db, cfg.retentionDays, clock());
      if (cfg.backupDir) backup(db, cfg.backupDir, clock());
    });
    fullPoll(); housekeeping();
    timers.push(setInterval(fullPoll, cfg.fullPollMin * 60000));
    timers.push(setInterval(poll, cfg.pollSec * 1000));
    timers.push(setInterval(safe('tick', () => svc.tick()), 5000));
    timers.push(setInterval(safe('status', async () => { svc.status(); }), 60000));
    timers.push(setInterval(housekeeping, 6 * 3600 * 1000));
  };
  const stop = () => { timers.forEach(clearInterval); timers = []; server.close(); server.closeAllConnections?.(); };
  return { server, svc, db, startLoops, stop };
}

if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  const cfg = loadConfig();
  if (!cfg.tmsKey && !/localhost/.test(cfg.tmsBase)) log('warn', 'config', { message: 'TMS_API_KEY is empty; TMS calls will fail' });
  if (!cfg.webhookSecret) log('warn', 'config', { message: 'TMS_WEBHOOK_SECRET is empty; the webhook endpoint accepts anyone. Set it in production.' });
  if (cfg.adminPassword && cfg.adminPassword.length < 10) log('warn', 'config', { message: 'ADMIN_PASSWORD is shorter than 10 characters; no admin account was created' });
  if (cfg.salt === 'dev-salt') log('warn', 'config', { message: 'SUPPRESSION_SALT is the development default. Set it in production.' });
  const app = createServer(cfg);
  // A stray rejected promise must not take the service down; an unknown crash state must (the host restarts us).
  process.on('unhandledRejection', (e) => log('error', 'unhandled_rejection', { error: e?.message || String(e) }));
  process.on('uncaughtException', (e) => { log('error', 'uncaught_exception', { error: e.message }); process.exit(1); });
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { log('info', 'shutdown', { signal: sig }); app.stop(); setTimeout(() => { try { app.db.close(); } catch { /* already closed */ } process.exit(0); }, 300).unref(); });
  app.server.listen(cfg.port, () => log('info', 'listening', { url: `http://localhost:${cfg.port}`, tms: cfg.tmsBase }));
  app.startLoops();
}
