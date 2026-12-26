// Local stand-in for the Dellivery TMS: same endpoints and rules as the sandbox, plus fault injection.
// Used by tests and the eval so they are fast, repeatable and never touch the real sandbox.
import http from 'node:http';
import fs from 'node:fs';
import { istDateStr, istWeekday, addDays } from './ist.js';

export function createMock({ port = 0, failRate = 0, ratePerMin = 30, now = () => new Date(), dataFile = 'data/ndr_events.jsonl' } = {}) {
  const events = fs.existsSync(dataFile)
    ? fs.readFileSync(dataFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const ships = new Map();
  const state = { writes: [], calls: 0, idem: new Map(), hits: [], webhooks: [], rejected429: 0, keys: new Set(), loseWriteResponses: 0 };
  const open = new Map();
  events.forEach((e, i) => {
    const ev = { ...e, ndr_id: 'NDRMOCK' + String(i + 1).padStart(5, '0'), awb: 'DLVMOCK' + String(100000 + i),
      attempted_at: new Date(now().getTime() - (i % 50) * 60000).toISOString() };
    open.set(ev.awb, ev);
    ships.set(ev.awb, { awb: ev.awb, brand: ev.brand, status: 'NDR', payment_mode: ev.payment_mode, cod_amount: ev.cod_amount,
      address: { ...ev.address }, next_attempt: null, opted_out: false,
      timeline: [{ at: ev.attempted_at, event: 'DELIVERY_FAILED', detail: ev.reason_code }] });
  });
  const list = [...open.values()];

  const send = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const err = (res, code, c, m) => send(res, code, { error: { code: c, message: m } });
  const stamps = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      state.calls++;
      state.keys.add(String(req.headers.authorization || ''));
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      if (p === '/_debug/state') return send(res, 200, { writes: state.writes, calls: state.calls });
      const t = Date.now();
      while (stamps.length && t - stamps[0] > 60000) stamps.shift();
      if (stamps.length >= ratePerMin) { state.rejected429++; return send(res, 429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'Retry-After': '2' }); }
      stamps.push(t);
      if (failRate && Math.random() < failRate) return err(res, 500, 'INTERNAL', 'injected failure');
      let j = {};
      try { j = body ? JSON.parse(body) : {}; } catch { return err(res, 400, 'BAD_JSON', 'bad json'); }

      if (req.method === 'GET' && p === '/v1/ndr') {
        const page = Number(url.searchParams.get('page') || 1), per = Number(url.searchParams.get('per_page') || 50);
        const awb = url.searchParams.get('awb');
        const rows = awb ? list.filter((e) => e.awb === awb) : list.filter((e) => ships.get(e.awb).status === 'NDR');
        const data = rows.slice((page - 1) * per, page * per);
        return send(res, 200, { data, page, per_page: per, total: rows.length, next_page: page * per < rows.length ? page + 1 : null });
      }
      let m;
      if (req.method === 'GET' && (m = p.match(/^\/v1\/shipments\/([^/]+)$/))) {
        const s = ships.get(m[1]); return s ? send(res, 200, s) : err(res, 404, 'NOT_FOUND', 'no such shipment');
      }
      if (req.method === 'GET' && (m = p.match(/^\/v1\/pincodes\/(.+)$/))) {
        const pin = m[1];
        if (!/^[1-9]\d{5}$/.test(pin)) return send(res, 200, { pincode: pin, valid: false, serviceable: false });
        return send(res, 200, { pincode: pin, valid: true, serviceable: !pin.startsWith('99') });
      }
      if (req.method === 'POST' && (m = p.match(/^\/v1\/shipments\/([^/]+)\/(reattempt|address|payment-mode|rto|opt-out)$/))) {
        const [, awb, act] = m;
        const s = ships.get(awb);
        if (!s) return err(res, 404, 'NOT_FOUND', 'no such shipment');
        const key = req.headers['idempotency-key'];
        if (key && state.idem.has(key)) return send(res, 200, state.idem.get(key));
        let result;
        if (act === 'reattempt') {
          const d = now();
          const ok = [0, 1, 2, 3].map((i) => addDays(d, i)).filter((x) => istWeekday(x) !== 0).map(istDateStr);
          if (!ok.includes(j.date)) return err(res, 422, 'BAD_DATE', `date must be between ${istDateStr(d)} and ${istDateStr(addDays(d, 3))}`);
          if (!['morning', 'afternoon', 'evening'].includes(j.slot)) return err(res, 422, 'BAD_SLOT', 'bad slot');
          s.next_attempt = { date: j.date, slot: j.slot }; s.status = 'REATTEMPT_SCHEDULED';
        } else if (act === 'address') {
          if (!/^[1-9]\d{5}$/.test(j.pincode || '')) return err(res, 422, 'BAD_PINCODE', 'pincode must be 6 digits');
          if (String(j.pincode).startsWith('99')) return err(res, 422, 'PINCODE_NOT_SERVED', 'pincode not served');
          s.address = { line1: j.line1, landmark: j.landmark, city: j.city, pincode: j.pincode };
        } else if (act === 'payment-mode') { s.payment_mode = j.mode; }
        else if (act === 'rto') { s.status = 'RTO_INITIATED'; }
        else if (act === 'opt-out') { s.opted_out = true; }
        s.timeline.push({ at: new Date().toISOString(), event: act.toUpperCase(), detail: JSON.stringify(j) });
        result = { ok: true, awb, action: act, status: s.status };
        state.writes.push({ awb, action: act, body: j, key });
        if (key) state.idem.set(key, result);
        // Fault injection: the write succeeded but the response is lost (the connection drops)
        if (state.loseWriteResponses > 0) { state.loseWriteResponses--; return req.socket.destroy(); }
        return send(res, 200, result);
      }
      if (req.method === 'POST' && p === '/v1/webhooks') { state.webhooks.push(j.url); return send(res, 200, { ok: true }); }
      return err(res, 404, 'NOT_FOUND', 'unknown route');
    });
  });
  return {
    state, ships, list,
    start: () => new Promise((r) => server.listen(port, () => r(server.address().port))),
    stop: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}

if (process.argv[1] && process.argv[1].endsWith('mock-tms.js')) {
  const m = createMock({ port: Number(process.env.MOCK_PORT || 4010), failRate: Number(process.env.MOCK_FAIL || 0), ratePerMin: Number(process.env.MOCK_RATE || 30) });
  m.start().then((p) => console.log('mock TMS on :' + p));
}
