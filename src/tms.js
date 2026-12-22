import crypto from 'node:crypto';

export class TmsError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/** One shared token bucket: all TMS calls (poll + writes) draw from it. */
export class Limiter {
  constructor(perMin, clock = Date.now) {
    this.cap = perMin; this.tokens = perMin; this.clock = clock;
    this.last = clock(); this.pausedUntil = 0;
  }
  refill() {
    const now = this.clock();
    this.tokens = Math.min(this.cap, this.tokens + ((now - this.last) / 60000) * this.cap);
    this.last = now;
  }
  pauseFor(ms) { this.pausedUntil = Math.max(this.pausedUntil, this.clock() + ms); }
  /** Non-blocking: true if a call with this reserve could go out right now. */
  canTake(reserve = 0) { this.refill(); return this.pausedUntil <= this.clock() && this.tokens >= 1 + reserve; }
  /** reserve: tokens that must stay free for higher-priority callers (the poller leaves room for writes). */
  async take(reserve = 0) {
    for (;;) {
      this.refill();
      const wait = Math.max(this.pausedUntil - this.clock(), 0);
      if (wait === 0 && this.tokens >= 1 + reserve) { this.tokens -= 1; return; }
      const need = wait || Math.ceil(((1 + reserve - this.tokens) / this.cap) * 60000);
      await new Promise((r) => setTimeout(r, Math.min(Math.max(need, 20), 2000)));
    }
  }
}

export const idemKey = (awb, action, params) =>
  crypto.createHash('sha256').update(`${awb}|${action}|${canon(params)}`).digest('hex');
const canon = (o) => JSON.stringify(sortKeys(o));
const sortKeys = (o) =>
  Array.isArray(o) ? o.map(sortKeys)
  : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])]))
  : o;

export class TmsClient {
  constructor(cfg, limiter, fetchFn = fetch) {
    this.cfg = cfg; this.limiter = limiter || new Limiter(cfg.tmsRate); this.fetch = fetchFn;
    this.calls = 0;
  }

  /** Retries 5xx/network errors and 429 (honours Retry-After). 4xx become TmsError and are not retried. */
  async call(method, path, body, { key, maxRetries = this.cfg.tmsMaxRetries, reserve = 0 } = {}) {
    for (let attempt = 0; ; attempt++) {
      await this.limiter.take(reserve);
      this.calls++;
      let res;
      try {
        res = await this.fetch(this.cfg.tmsBase + path, {
          method,
          headers: {
            Authorization: `Bearer ${this.cfg.tmsKey}`,
            'Content-Type': 'application/json',
            ...(key ? { 'Idempotency-Key': key } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(15000),
        });
      } catch (err) {
        if (attempt >= maxRetries) throw new TmsError(0, 'NETWORK', String(err.message || err));
        await sleep(backoff(attempt));
        continue;
      }
      if (res.status === 429) {
        const ra = Number(res.headers.get('retry-after')) || 2;
        this.limiter.pauseFor(ra * 1000);
        if (attempt >= maxRetries) throw new TmsError(429, 'RATE_LIMITED', 'rate limited');
        continue;
      }
      if (res.status >= 500) {
        if (attempt >= maxRetries) throw new TmsError(res.status, 'TMS_5XX', 'TMS unavailable');
        await sleep(backoff(attempt));
        continue;
      }
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
      if (!res.ok) throw new TmsError(res.status, json?.error?.code || 'HTTP_' + res.status, json?.error?.message || text.slice(0, 200));
      return json;
    }
  }

  listNdrPage(page, perPage = 50, status = 'open') {
    return this.call('GET', `/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`, undefined, { reserve: this.cfg.tmsWriteReserve ?? 10 });
  }
  shipment(awb, { reserve = 0 } = {}) { return this.call('GET', `/v1/shipments/${encodeURIComponent(awb)}`, undefined, { reserve }); }
  canCheckShipment(reserve) { return this.limiter.canTake(reserve); }
  pincode(pin) { return this.call('GET', `/v1/pincodes/${encodeURIComponent(pin)}`); }
  write(action, awb, params, key) {
    const path = {
      reattempt: 'reattempt', address: 'address', payment_mode: 'payment-mode', rto: 'rto', opt_out: 'opt-out',
    }[action];
    if (!path) throw new Error('unknown action ' + action);
    return this.call('POST', `/v1/shipments/${encodeURIComponent(awb)}/${path}`, params, { key });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (a) => Math.min(250 * 2 ** a, 4000) * (0.5 + Math.random() / 2);
