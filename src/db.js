import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashPassword } from './security.js';

export { hashPassword };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ndr_events (
  ndr_id TEXT PRIMARY KEY, awb TEXT NOT NULL, brand TEXT, reason_code TEXT, courier_remark TEXT,
  attempt_no INTEGER, attempted_at TEXT, payment_mode TEXT, cod_amount REAL,
  customer_name TEXT, customer_phone TEXT, preferred_language TEXT,
  address_line1 TEXT, address_city TEXT, address_pincode TEXT, items TEXT,
  source TEXT, received_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_ndr_awb ON ndr_events(awb);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, ndr_id TEXT UNIQUE NOT NULL, language TEXT, lang_locked INTEGER DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new', owner TEXT NOT NULL DEFAULT 'bot', owner_user TEXT,
  outcome TEXT, slots TEXT DEFAULT '{}', reminders_sent INTEGER DEFAULT 0, miss_count INTEGER DEFAULT 0,
  created_at TEXT, first_contact_at TEXT, last_customer_at TEXT, last_bot_at TEXT, resolved_at TEXT,
  needs_attention INTEGER DEFAULT 0, cost_channel REAL DEFAULT 0, cost_llm REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_conv_state ON conversations(state);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, direction TEXT, sender TEXT,
  text TEXT, intent TEXT, lang TEXT, created_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_msg_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS tms_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, awb TEXT NOT NULL, action TEXT NOT NULL,
  params TEXT, idempotency_key TEXT UNIQUE NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER DEFAULT 0, next_at TEXT, response TEXT, error TEXT, created_at TEXT, done_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_one_inflight_reattempt ON tms_actions(awb)
  WHERE action='reattempt' AND status IN ('pending','sending','retry');
CREATE TABLE IF NOT EXISTS suppression (phone_hash TEXT PRIMARY KEY, reason TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT, action TEXT, entity TEXT, entity_id TEXT, detail TEXT, at TEXT
);
CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, password_hash TEXT, role TEXT);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, email TEXT, role TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE INDEX IF NOT EXISTS ix_action_conv ON tms_actions(conversation_id, status);
CREATE INDEX IF NOT EXISTS ix_action_due ON tms_actions(status, next_at);
CREATE INDEX IF NOT EXISTS ix_ndr_attempted ON ndr_events(attempted_at);
CREATE INDEX IF NOT EXISTS ix_audit_entity ON audit_log(entity, entity_id);
`;

export const nowIso = () => new Date().toISOString();

export function openDb(file = ':memory:') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA);
  return db;
}

export const phoneHash = (phone, salt) =>
  crypto.createHash('sha256').update(salt + String(phone).replace(/\D/g, '').slice(-10)).digest('hex');

/**
 * The agent and lead logins are the contest's public test logins. The admin account (settings and kill
 * switches) exists only when the operator sets ADMIN_PASSWORD, so a visitor cannot switch the service off.
 */
export function seedUsers(db, { adminPassword = '' } = {}) {
  const ins = db.prepare('INSERT OR REPLACE INTO users(email,password_hash,role) VALUES (?,?,?)');
  ins.run('agent@example.test', hashPassword('agent123'), 'agent');
  ins.run('lead@example.test', hashPassword('lead123'), 'lead');
  if (adminPassword.length >= 10) ins.run('admin@example.test', hashPassword(adminPassword), 'admin');
  else db.prepare("DELETE FROM users WHERE email='admin@example.test'").run();
}

export function audit(db, actor, action, entity, entityId, detail = {}) {
  db.prepare('INSERT INTO audit_log(actor,action,entity,entity_id,detail,at) VALUES (?,?,?,?,?,?)')
    .run(actor, action, entity, entityId, JSON.stringify(detail), nowIso());
}
