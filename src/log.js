// Structured JSON logs. Personal data is scrubbed before anything is written (NFR-08, NFR-13).
export function scrub(value) {
  return String(value)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<EMAIL>')
    .replace(/(?<![\w-])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\w-])/g, '<PHONE>')
    .replace(/(Bearer\s+)[\w.-]+/gi, '$1<KEY>')
    .replace(/(?<!\d)[1-9]\d{5}(?!\d)/g, '<PIN>');
}

const clean = (v) => (typeof v === 'string' ? scrub(v) : v);

export function log(level, event, fields = {}) {
  if (level === 'debug' && process.env.LOG_LEVEL !== 'debug') return;
  const line = { at: new Date().toISOString(), level, event };
  // Only flat scalar fields: objects (which could carry an address) are never logged.
  for (const [k, v] of Object.entries(fields)) if (v === null || typeof v !== 'object') line[k] = clean(v);
  (level === 'error' ? console.error : console.log)(JSON.stringify(line));
}
