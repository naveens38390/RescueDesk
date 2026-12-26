import crypto from 'node:crypto';

export class TmsError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/**
 * One shared budget for every TMS call: never more than `perMin` calls in ANY 60-second window (AC-14).
 * Background work (polling, first messages) passes a reserve and waits in line; calls made while a customer
 * is waiting pass no reserve, so they can always use the part of the budget that background work leaves free.
 */
export class Limiter {
  constructor(perMin, clock = Date.now) {
    this.cap = perMin; this.clock = clock; this.window = 61000; // one second of slack for clock and network skew
    this.stamps = []; this.pausedUntil = 0; this.line = Promise.resolve();
  }
  get tokens() {
    const cut = this.clock() - this.window;
    let i = 0;
    while (i < this.stamps.length && this.stamps[i] <= cut) i++;
    if (i) this.stamps.splice(0, i);
    return this.cap - this.stamps.length;
  }
  pauseFor(ms) { this.pausedUntil = Math.max(this.pausedUntil, this.clock() + ms); }
  /** Milliseconds until a call with this reserve could go out (0 = now). */
  waitFor(reserve = 0) {
    const now = this.clock(), short = 1 + reserve - this.tokens;
    const slot = short > 0 ? (this.stamps[Math.min(short, this.stamps.length) - 1] ?? now) + this.window - now : 0;
    return Math.max(slot, this.pausedUntil - now, 0);
  }
  canTake(reserve = 0) { return this.waitFor(reserve) === 0; }
  async take(reserve = 0, { maxWaitMs = Infinity } = {}) {
    if (reserve > 0) { // background callers take turns, so polling cannot starve first messages or the reverse
      const mine = this.line.then(() => this.grab(reserve, maxWaitMs));
      this.line = mine.catch(() => {});
      return mine;
    }
    return this.grab(0, maxWaitMs);
  }
  async grab(reserve, maxWaitMs) {
    const start = Date.now();
    for (;;) {
      const wait = this.waitFor(reserve);
      if (wait === 0) { if (this.cap < 1e6) this.stamps.push(this.clock()); return; }
      if (Date.now() - start + wait > maxWaitMs) throw new TmsError(429, 'NO_BUDGET', 'no TMS call budget in time');
      await sleep(Math.min(Math.max(wait, 20), 2000));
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

  /**
   * Retries 5xx/network errors and 429 (honours Retry-After). 4xx become TmsError and are not retried.
   * budgetMs: give up after about this long (used while a customer waits; the outbox finishes the job).
   * paid: the caller already took a slot with waitForSlot().
   */
  async call(method, path, body, { key, maxRetries = this.cfg.tmsMaxRetries, reserve = 0, budgetMs = Infinity, paid = false } = {}) {
    const deadline = Date.now() + budgetMs;
    const left = () => deadline - Date.now();
    for (let attempt = 0; ; attempt++) {
      if (!(paid && attempt === 0)) await this.limiter.take(reserve, { maxWaitMs: left() });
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
          signal: AbortSignal.timeout(Math.min(15000, Math.max(1500, left()))),
        });
      } catch (err) {
        const wait = backoff(attempt);
        if (attempt >= maxRetries || wait > left()) throw new TmsError(0, 'NETWORK', String(err.message || err));
        await sleep(wait);
        continue;
      }
      if (res.status < 500) this.lastOkAt = Date.now();
      if (res.status === 429) {
        const ra = (Number(res.headers.get('retry-after')) || 2) * 1000;
        this.limiter.pauseFor(ra);
        if (attempt >= maxRetries || ra > left()) throw new TmsError(429, 'RATE_LIMITED', 'rate limited');
        continue;
      }
      if (res.status >= 500) {
        const wait = backoff(attempt);
        if (attempt >= maxRetries || wait > left()) throw new TmsError(res.status, 'TMS_5XX', 'TMS unavailable');
        await sleep(wait);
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
  shipment(awb, opts = {}) { return this.call('GET', `/v1/shipments/${encodeURIComponent(awb)}`, undefined, opts); }
  /** Waits for a background slot; pass { paid: true } to the call that uses it. */
  waitForSlot(reserve) { return this.limiter.take(reserve); }
  canCheckShipment(reserve) { return this.limiter.canTake(reserve); }
  pincode(pin, opts = {}) { return this.call('GET', `/v1/pincodes/${encodeURIComponent(pin)}`, undefined, opts); }
  write(action, awb, params, key, opts = {}) {
    const path = {
      reattempt: 'reattempt', address: 'address', payment_mode: 'payment-mode', rto: 'rto', opt_out: 'opt-out',
    }[action];
    if (!path) throw new Error('unknown action ' + action);
    return this.call('POST', `/v1/shipments/${encodeURIComponent(awb)}/${path}`, params, { ...opts, key });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (a) => Math.min(250 * 2 ** a, 4000) * (0.5 + Math.random() / 2);
