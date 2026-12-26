// Small security helpers for the HTTP layer: password hashing, client address, request throttling.
import crypto from 'node:crypto';

export const hashPassword = (pw, salt = crypto.randomBytes(12).toString('hex')) =>
  salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex');

export function verifyPassword(pw, stored) {
  const [salt, hex] = String(stored || '').split(':');
  if (!salt || !hex) return false;
  const a = Buffer.from(hex, 'hex'), b = crypto.scryptSync(String(pw), salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Constant-time string compare (hashes first so the length does not leak either). */
export const safeEqual = (a, b) => crypto.timingSafeEqual(
  crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** Behind a proxy the socket address is the proxy; prefer the header the edge sets itself. */
export const clientIp = (req) => String(req.headers['cf-connecting-ip']
  || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

/** Fixed-window counter per key. take() returns false once the key is over its limit. */
export function createThrottle({ windowMs = 60000, clock = Date.now, maxKeys = 5000 } = {}) {
  const map = new Map();
  const get = (key) => {
    const t = clock(), e = map.get(key);
    if (e && t - e.t < windowMs) return e;
    if (map.size >= maxKeys) map.delete(map.keys().next().value); // drop the oldest key, never wipe everyone
    const fresh = { t, n: 0 };
    map.delete(key); map.set(key, fresh);
    return fresh;
  };
  return {
    take: (key, limit) => ++get(key).n <= limit,
    add: (key) => { get(key).n++; },
    over: (key, limit) => get(key).n >= limit,
    reset: (key) => map.delete(key),
  };
}
