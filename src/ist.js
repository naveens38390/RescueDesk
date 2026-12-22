// All business dates are in India Standard Time (UTC+5:30, no DST).
const OFFSET_MS = 5.5 * 3600 * 1000;
const pad = (n) => String(n).padStart(2, '0');

/** A Date whose UTC getters show IST wall-clock fields. */
export const toIst = (d) => new Date(d.getTime() + OFFSET_MS);
export const istDateStr = (d) => {
  const x = toIst(d);
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
};
export const istWeekday = (d) => toIst(d).getUTCDay(); // 0 = Sunday
export const istHour = (d) => toIst(d).getUTCHours();
export const addDays = (d, n) => new Date(d.getTime() + n * 86400000);

export const SLOT_START_HOUR = { morning: 9, afternoon: 13, evening: 17 };

/** Allowed re-attempt dates: today .. today+3, never Sunday. */
export function allowedDates(now, maxAhead = 3) {
  const out = [];
  for (let i = 0; i <= maxAhead; i++) {
    const d = addDays(now, i);
    if (istWeekday(d) !== 0) out.push({ offset: i, date: istDateStr(d), weekday: istWeekday(d) });
  }
  return out;
}

/** Is (offset, slot) bookable right now? Returns {ok} or {ok:false, reason}. */
export function checkSlot(now, offset, slot, maxAhead = 3) {
  if (!Number.isInteger(offset) || offset < 0 || offset > maxAhead) return { ok: false, reason: 'out_of_window' };
  const d = addDays(now, offset);
  if (istWeekday(d) === 0) return { ok: false, reason: 'sunday' };
  if (offset === 0 && istHour(now) >= SLOT_START_HOUR[slot]) return { ok: false, reason: 'slot_passed' };
  return { ok: true, date: istDateStr(d), weekday: istWeekday(d) };
}
