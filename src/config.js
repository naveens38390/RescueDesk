import fs from 'node:fs';

// Tiny .env loader (no dependency). Real env vars win.
if (fs.existsSync('.env')) {
  for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}
const e = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : v === 'true');

export function loadConfig(over = {}) {
  return {
    port: num(e.PORT, 3000),
    dbPath: e.DB_PATH || 'data/rescuedesk.db',
    sessionSecret: e.SESSION_SECRET || 'dev-secret',
    salt: e.SUPPRESSION_SALT || 'dev-salt',
    tmsBase: e.TMS_BASE_URL || 'http://localhost:4010',
    tmsKey: e.TMS_API_KEY || '',
    tmsRate: num(e.TMS_RATE_LIMIT_PER_MIN, 30),
    tmsMaxRetries: 5,
    tmsWriteReserve: num(e.TMS_WRITE_RESERVE, 10),
    webhookSecret: e.TMS_WEBHOOK_SECRET || '',
    pollSec: num(e.POLL_INTERVAL_SEC, 60),
    fullPollMin: num(e.FULL_POLL_INTERVAL_MIN, 10),
    reminderMin: num(e.REMINDER_DELAY_MIN, 60),
    handoffMin: num(e.HANDOFF_DELAY_MIN, 120),
    maxMisses: 2,
    opsContact: e.OPS_CONTACT || 'the Dellivery NDR desk',
    writesEnabled: bool(e.WRITES_ENABLED, true),
    outboundEnabled: bool(e.OUTBOUND_ENABLED, true),
    llmEnabled: bool(e.LLM_ENABLED, false),
    llmKey: e.LLM_API_KEY || '',
    llmModel: e.LLM_MODEL || '',
    llmBase: e.LLM_BASE_URL || 'https://api.anthropic.com',
    llmTimeoutMs: num(e.LLM_TIMEOUT_MS, 6000),
    costChannel: num(e.COST_PER_CONVERSATION_CHANNEL, 1.0),
    costLlmCall: num(e.COST_PER_LLM_CALL, 0.2),
    brandsFile: e.BRANDS_FILE || 'config/brands.json',
    evalHooks: /^(1|true|yes)$/i.test(e.EVAL_HOOKS_ENABLED || ''),
    alertAfterFailures: num(e.ALERT_AFTER_FAILURES, 3),
    firstContactSlaMin: 30,
    adminPassword: e.ADMIN_PASSWORD || '',
    retentionDays: num(e.RETENTION_DAYS, 90),
    backupDir: e.BACKUP_DIR || '',
    maxWriteAttempts: num(e.MAX_WRITE_ATTEMPTS, 30),
    ...over,
  };
}
