// Housekeeping and exports: data retention (privacy), database backup, CSV.
import fs from 'node:fs';
import path from 'node:path';
import { audit } from './db.js';
import { log } from './log.js';

/**
 * Removes personal data from conversations finished more than `days` ago. The hashed suppression list is
 * kept for ever, so an opt-out is never forgotten. The audit log is kept one year.
 */
export function purgeOld(db, days, now = new Date()) {
  if (!(days > 0)) return { anonymised: 0 };
  const cut = new Date(now.getTime() - days * 86400e3).toISOString();
  const rows = db.prepare(`SELECT c.id, c.ndr_id FROM conversations c JOIN ndr_events n USING(ndr_id)
    WHERE c.resolved_at IS NOT NULL AND c.resolved_at<? AND n.customer_name IS NOT NULL`).all(cut);
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      db.prepare("UPDATE messages SET text='[removed after retention period]' WHERE conversation_id=?").run(r.id);
      db.prepare('UPDATE ndr_events SET customer_name=NULL, customer_phone=NULL, address_line1=NULL, address_pincode=NULL WHERE ndr_id=?').run(r.ndr_id);
      db.prepare("UPDATE conversations SET slots='{}' WHERE id=?").run(r.id);
      db.prepare("UPDATE tms_actions SET params='{}', response=NULL WHERE conversation_id=? AND status IN ('done','failed')").run(r.id);
      db.prepare("UPDATE audit_log SET detail='{}' WHERE entity='conversation' AND entity_id=?").run(r.id);
    }
    db.prepare('DELETE FROM audit_log WHERE at<?').run(new Date(now.getTime() - 365 * 86400e3).toISOString());
    db.prepare('DELETE FROM sessions WHERE created_at<?').run(new Date(now.getTime() - 86400e3).toISOString());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (rows.length) audit(db, 'system', 'retention_purge', 'database', 'all', { conversations: rows.length });
  return { anonymised: rows.length };
}

/** One consistent copy of the database per day, newest `keep` retained. Useful only with a persistent disk. */
export function backup(db, dir, now = new Date(), keep = 14) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rescuedesk-${now.toISOString().slice(0, 10)}.db`);
  if (!fs.existsSync(file)) {
    db.prepare('VACUUM INTO ?').run(file);
    log('info', 'backup_written', { file });
  }
  const old = fs.readdirSync(dir).filter((f) => /^rescuedesk-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -keep);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
  return file;
}

// A leading = + - @ would be run as a formula by a spreadsheet, so it is quoted.
const cell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
};
export const toCsv = (rows, columns) => [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';

export const exportRows = (db) => db.prepare(`SELECT n.awb, n.brand, n.reason_code, c.language, c.state, c.outcome, n.attempted_at,
  c.first_contact_at, c.resolved_at, c.reminders_sent, ROUND(c.cost_channel + c.cost_llm, 2) cost_inr
  FROM conversations c JOIN ndr_events n USING(ndr_id) ORDER BY n.attempted_at DESC`).all();
