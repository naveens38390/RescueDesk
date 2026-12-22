import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb, seedUsers, hashPassword, audit, nowIso } from './db.js';
import { TmsClient } from './tms.js';
import { createService } from './service.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const maskPhone = (p) => (p ? '******' + String(p).slice(-4) : '');

export function createServer(cfg, { db = openDb(cfg.dbPath), tms = new TmsClient(cfg), now } = {}) {
  seedUsers(db);
  const svc = createService({ cfg, db, tms, now });
  const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'" };
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const fail = (res, code, c, m) => json(res, code, { error: { code: c, message: m } });
  const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e6) req.destroy(); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch { ok({}); } }); });
  const cookie = (req, n) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find((c) => c[0] === n)?.[1];
  const SESSION_MS = 24 * 3600 * 1000;
  const session = (req) => {
    const t = cookie(req, 'rd_session');
    const s = t ? db.prepare('SELECT * FROM sessions WHERE token=?').get(t) : null;
    if (s && Date.parse(s.created_at) + SESSION_MS < (now ? now() : new Date()).getTime()) { db.prepare('DELETE FROM sessions WHERE token=?').run(t); return null; }
    return s || null;
  };
  // Login throttle: 8 failures per client per 15 minutes (slows password guessing on a public URL).
  const fails = new Map();
  const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const throttled = (ip) => { const f = fails.get(ip); return f && f.n >= 8 && Date.now() - f.t < 15 * 60000; };
  const noteFail = (ip) => { const f = fails.get(ip); fails.set(ip, f && Date.now() - f.t < 15 * 60000 ? { n: f.n + 1, t: f.t } : { n: 1, t: Date.now() }); if (fails.size > 5000) fails.clear(); };
  // Health check result is cached so an uptime monitor does not spend TMS rate-limit tokens.
  let healthCache = { at: 0, tms: 'unknown' };

  const sse = (req, res, onSub) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    const off = onSub((ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
    req.on('close', () => { clearInterval(ping); off(); });
  };

  const msgs = (id, since = 0) => db.prepare('SELECT id,direction,sender,text,intent,lang,created_at FROM messages WHERE conversation_id=? AND id>? ORDER BY id').all(id, since);

  const handler = async (req, res) => {
    for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      if (p.startsWith('/api/')) return await api(req, res, url, p);
      // static
      let f = p === '/' ? '/index.html' : p;
      const full = path.normalize(path.join(WEB, f));
      if (!full.startsWith(WEB) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    } catch (e) {
      console.error('request error', e.message);
      if (!res.headersSent) fail(res, 500, 'INTERNAL', 'internal error');
    }
  };

  async function api(req, res, url, p) {
    const m = req.method;
    if (m === 'GET' && p === '/api/health') {
      if (Date.now() - healthCache.at > 60000) {
        let tmsOk;
        try { await tms.pincode('560038'); tmsOk = 'reachable'; } catch { tmsOk = 'unreachable'; }
        healthCache = { at: Date.now(), tms: tmsOk };
      }
      return json(res, 200, { ok: true, tms: healthCache.tms, writes_enabled: cfg.writesEnabled });
    }
    if (m === 'POST' && p === '/api/auth/login') {
      const ip = clientIp(req);
      if (throttled(ip)) return fail(res, 429, 'TOO_MANY_ATTEMPTS', 'too many failed logins, try again in 15 minutes');
      const b = await readBody(req);
      const u = db.prepare('SELECT * FROM users WHERE email=?').get(String(b.email || ''));
      if (!u || u.password_hash !== hashPassword(String(b.password || ''))) { noteFail(ip); return fail(res, 401, 'UNAUTHORIZED', 'bad credentials'); }
      fails.delete(ip);
      const token = crypto.randomBytes(24).toString('hex');
      db.prepare('INSERT INTO sessions(token,email,role,created_at) VALUES (?,?,?,?)').run(token, u.email, u.role, nowIso());
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': `rd_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
      return res.end(JSON.stringify({ email: u.email, role: u.role }));
    }
    if (m === 'POST' && p === '/api/webhooks/ndr') {
      if (cfg.webhookSecret && req.headers['x-webhook-secret'] !== cfg.webhookSecret) return fail(res, 401, 'UNAUTHORIZED', 'bad secret');
      const b = await readBody(req);
      const ev = b.data || b.ndr || b;
      if (!ev.ndr_id || !ev.awb) return fail(res, 400, 'VALIDATION', 'ndr_id and awb required');
      const id = svc.ingest(ev, 'webhook');
      return json(res, 200, { accepted: true, duplicate: !id });
    }

    // ---- customer chat (the conversation id is an unguessable UUID) ----
    let mm;
    if ((mm = p.match(/^\/api\/chat\/([0-9a-f-]{36})(\/messages|\/stream)?$/))) {
      const id = mm[1], c = svc.convRow(id);
      if (!c) return fail(res, 404, 'NOT_FOUND', 'no such chat');
      if (!mm[2] && m === 'GET') return json(res, 200, { id, brand: c.brand, item: c.item, language: c.language, state: c.state, messages: msgs(id) });
      if (mm[2] === '/messages' && m === 'POST') {
        const b = await readBody(req);
        const text = String(b.text || '').trim().slice(0, 1000);
        if (!text) return fail(res, 400, 'VALIDATION', 'text required');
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
      const b = await readBody(req);
      const row = db.prepare(`SELECT c.id FROM conversations c JOIN ndr_events n USING(ndr_id) WHERE c.state IN ('new') AND n.source IN ('poll','webhook','demo')
        ${b.reason ? 'AND n.reason_code=?' : ''} ORDER BY n.attempted_at DESC LIMIT 1`).get(...(b.reason ? [b.reason] : []));
      if (!row) return fail(res, 404, 'NOT_FOUND', 'no untouched NDR yet (wait for the first poll)');
      svc.firstContact(row.id);
      return json(res, 200, { id: row.id });
    }

    // ---- console (auth required) ----
    const s = session(req);
    if (!s) return fail(res, 401, 'UNAUTHORIZED', 'login required');
    if (m === 'GET' && p === '/api/auth/me') return json(res, 200, { email: s.email, role: s.role });
    if (m === 'GET' && p === '/api/metrics') return json(res, 200, svc.metrics());
    if (m === 'POST' && p === '/api/admin/poll') { return json(res, 200, await svc.pollOnce()); }
    if (m === 'GET' && p === '/api/console/conversations') {
      const q = url.searchParams, where = [], args = [];
      if (q.get('state')) { where.push('c.state=?'); args.push(q.get('state')); }
      if (q.get('brand')) { where.push('n.brand=?'); args.push(q.get('brand')); }
      if (q.get('reason')) { where.push('n.reason_code=?'); args.push(q.get('reason')); }
      if (q.get('lang')) { where.push('c.language=?'); args.push(q.get('lang')); }
      if (q.get('attention') === '1') where.push('c.needs_attention=1');
      // age of the NDR since the failed attempt: age=lt1h | 1h-24h | gt24h
      const cut = (h) => new Date((now ? now() : new Date()).getTime() - h * 3600e3).toISOString();
      const age = q.get('age');
      if (age === 'lt1h') { where.push('n.attempted_at>?'); args.push(cut(1)); }
      else if (age === '1h-24h') { where.push('n.attempted_at<=? AND n.attempted_at>?'); args.push(cut(1), cut(24)); }
      else if (age === 'gt24h') { where.push('n.attempted_at<=?'); args.push(cut(24)); }
      if (q.get('active') === '1') where.push("c.first_contact_at IS NOT NULL");
      const rows = db.prepare(`SELECT c.id, c.state, c.owner, c.owner_user, c.outcome, c.language, c.needs_attention, c.first_contact_at, c.last_customer_at, c.last_bot_at,
        n.brand, n.reason_code, n.customer_name, n.customer_phone, n.attempted_at, n.address_city city,
        (SELECT text FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) last_text
        FROM conversations c JOIN ndr_events n USING(ndr_id) ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY c.needs_attention DESC, COALESCE(c.last_customer_at, c.first_contact_at, n.attempted_at) DESC LIMIT 200`).all(...args);
      return json(res, 200, rows.map((r) => ({ ...r, customer_phone: maskPhone(r.customer_phone) })));
    }
    if ((mm = p.match(/^\/api\/console\/conversations\/([0-9a-f-]{36})(?:\/(takeover|messages|release))?$/))) {
      const id = mm[1], c = svc.convRow(id);
      if (!c) return fail(res, 404, 'NOT_FOUND', 'no such conversation');
      if (!mm[2] && m === 'GET') {
        const actions = db.prepare('SELECT id,action,params,status,attempts,error,created_at,done_at FROM tms_actions WHERE conversation_id=? ORDER BY id').all(id);
        const { customer_phone, items, ...safe } = c;
        // FR-37: first-contact SLA (30 min from the failed attempt)
        const due = new Date(Date.parse(c.attempted_at) + cfg.firstContactSlaMin * 60000);
        const nowT = (now ? now() : new Date());
        const sla = { due_at: due.toISOString(), first_contact_at: c.first_contact_at || null,
          status: c.first_contact_at ? (new Date(c.first_contact_at) <= due ? 'met' : 'breached') : (nowT > due ? 'breached' : 'running'),
          minutes: c.first_contact_at ? Math.round((new Date(c.first_contact_at) - Date.parse(c.attempted_at)) / 6000) / 10 : Math.round((nowT - Date.parse(c.attempted_at)) / 6000) / 10 };
        return json(res, 200, { ...safe, customer_phone: maskPhone(customer_phone), messages: msgs(id), actions, sla });
      }
      try {
        if (mm[2] === 'takeover' && m === 'POST') { await svc.takeover(id, s.email); return json(res, 200, { ok: true }); }
        if (mm[2] === 'messages' && m === 'POST') { const b = await readBody(req); if (!String(b.text || '').trim()) return fail(res, 400, 'VALIDATION', 'text required'); await svc.agentReply(id, s.email, String(b.text).slice(0, 1000)); return json(res, 200, { ok: true }); }
        if (mm[2] === 'release' && m === 'POST') { const b = await readBody(req); await svc.release(id, s.email, !!b.close); return json(res, 200, { ok: true }); }
      } catch (e) {
        if (e.message === 'CONFLICT_OWNER') return fail(res, 409, 'CONFLICT_OWNER', `already owned by ${e.owner}`);
        if (e.message === 'NOT_OWNER') return fail(res, 409, 'NOT_OWNER', 'take over first');
        if (e.message === 'OPTED_OUT') return fail(res, 409, 'OPTED_OUT', 'customer opted out; message not sent');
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
  let timers = [];
  const startLoops = () => {
    const safe = (name, fn) => async () => { try { await fn(); } catch (e) { console.error(name, 'failed:', e.message); } };
    const poll = safe('poll', async () => { const r = await svc.pollOnce(); if (r.added) console.log(`poll: +${r.added} new NDRs (${r.total} open)`); });
    poll(); timers.push(setInterval(poll, cfg.pollSec * 1000));
    timers.push(setInterval(safe('tick', () => svc.tick()), 5000));
  };
  return { server, svc, db, startLoops, stop: () => { timers.forEach(clearInterval); server.close(); } };
}

if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  const cfg = loadConfig();
  if (!cfg.tmsKey && !/localhost/.test(cfg.tmsBase)) console.warn('TMS_API_KEY is empty; TMS calls will fail');
  if (!cfg.webhookSecret) console.warn('TMS_WEBHOOK_SECRET is empty; the webhook endpoint accepts anyone. Set it in production.');
  const app = createServer(cfg);
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { console.log(sig, 'received, shutting down'); app.stop(); try { app.db.close(); } catch {} setTimeout(() => process.exit(0), 300).unref(); });
  app.server.listen(cfg.port, () => console.log(`RescueDesk on http://localhost:${cfg.port}  (TMS: ${cfg.tmsBase})`));
  app.startLoops();
}
