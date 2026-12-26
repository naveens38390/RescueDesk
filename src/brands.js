// Per-brand policy: tone, which actions the bot may take, which languages it may use.
import fs from 'node:fs';

export const ACTIONS = ['reattempt', 'address', 'payment_mode', 'rto', 'opt_out'];
export const LANGS = ['en', 'hinglish', 'hi', 'ta'];
const TONES = ['friendly', 'formal'];
export const HONORIFIC = { en: 'Sir/Madam', hinglish: 'Sir/Madam', hi: 'महोदय/महोदया', ta: 'ஐயா/அம்மா' };
const BUILTIN = { tone: 'friendly', allowedActions: ACTIONS, languages: LANGS };

function check(name, c) {
  const bad = (m) => { throw new Error(`brands config, ${name}: ${m}`); };
  if (c.tone !== undefined && !TONES.includes(c.tone)) bad(`tone must be one of ${TONES}`);
  for (const [k, allowed] of [['allowedActions', ACTIONS], ['languages', LANGS]]) {
    if (c[k] === undefined) continue;
    if (!Array.isArray(c[k]) || !c[k].length) bad(`${k} must be a non-empty list`);
    for (const x of c[k]) if (!allowed.includes(x)) bad(`unknown ${k} value "${x}"`);
  }
  if (c.allowedActions && !c.allowedActions.includes('opt_out')) bad('opt_out can never be disabled (legal requirement)');
}

/** Reads the JSON file (missing file means built-in defaults). Throws on a bad value so a typo cannot silently widen what the bot may do. */
export function loadBrands(file) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error('brands config is not valid JSON: ' + e.message); }
  const def = { ...BUILTIN, ...(raw.default || {}) };
  check('default', def);
  const brands = raw.brands || {};
  for (const [n, c] of Object.entries(brands)) check(n, c);
  const forBrand = (name) => ({ ...def, ...(brands[name] || {}) });
  /** Nearest allowed language when the customer writes in one the brand does not use. */
  const clampLang = (name, lang) => {
    const ok = forBrand(name).languages;
    if (ok.includes(lang)) return lang;
    const order = { hi: ['hinglish', 'en'], ta: ['en', 'hinglish'], hinglish: ['en', 'hi'], en: ['hinglish', 'hi'] }[lang] || ['en'];
    return order.find((l) => ok.includes(l)) || ok[0];
  };
  return { forBrand, clampLang };
}
