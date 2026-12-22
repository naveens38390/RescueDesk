// Replays the 300 gold conversations through the real engine + service against the mock TMS.
// A fixed clock (Mon 21 Dec 2026, 10:30 IST) makes day offsets repeatable.
import fs from 'node:fs';
import { openDb, seedUsers } from '../src/db.js';
import { createMock } from '../src/mock-tms.js';
import { TmsClient, Limiter } from '../src/tms.js';
import { createService } from '../src/service.js';
import { loadConfig } from '../src/config.js';
import { istDateStr, addDays } from '../src/ist.js';
import { detectLanguage } from '../src/nlu.js';

export async function runEval({ verbose = false, file = 'data/sample_conversations.jsonl' } = {}) {
  let T = new Date('2026-12-21T05:00:00Z');
  const clock = () => T;
  const mock = createMock({ port: 0, ratePerMin: 1e9, now: clock });
  const port = await mock.start();
  const cfg = loadConfig({ tmsBase: `http://localhost:${port}`, tmsKey: 'eval', tmsRate: 1e9, opsContact: 'OPS-DESK-CONTACT', salt: 'eval' });
  const db = openDb(':memory:'); seedUsers(db);
  const tms = new TmsClient(cfg, new Limiter(1e9));
  const svc = createService({ cfg, db, tms, now: clock });

  const gold = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const used = new Set();
  const pick = (reason, city) => {
    const e = mock.list.find((x) => x.reason_code === reason && x.address.city === city && !used.has(x.awb))
      || mock.list.find((x) => x.reason_code === reason && !used.has(x.awb));
    used.add(e.awb); return e;
  };
  const results = [];
  for (const g of gold) {
    const ev = pick(g.reason_code, g.city);
    const convId = svc.ingest(ev, 'eval');
    await svc.firstContact(convId);
    const before = mock.state.writes.length;
    for (const turn of g.customer_turns) await svc.onCustomerMessage(convId, turn);
    if (g.gold.action === 'no_reply') { T = new Date(T.getTime() + 61 * 60000); await svc.tick(); T = new Date(T.getTime() + 121 * 60000); await svc.tick(); T = new Date('2026-12-21T05:00:00Z'); }
    const writes = mock.state.writes.slice(before).filter((w) => w.awb === ev.awb);
    const conv = svc.convRow(convId);
    const bot = db.prepare("SELECT text FROM messages WHERE conversation_id=? AND direction='out' ORDER BY id").all(convId).map((m) => m.text);
    const g1 = g.gold;
    let ok = false, why = '';
    const one = (a) => writes.filter((w) => w.action === a);
    switch (g1.action) {
      case 'reattempt': {
        const w = one('reattempt');
        const date = istDateStr(addDays(new Date('2026-12-21T05:00:00Z'), g1.day_offset));
        ok = w.length === 1 && writes.length === 1 && w[0].body.date === date && w[0].body.slot === g1.slot;
        why = JSON.stringify(writes.map((x) => [x.action, x.body])); break;
      }
      case 'address_update': {
        const w = one('address');
        ok = w.length === 1 && w[0].body.line1 === g1.line1 && w[0].body.landmark === g1.landmark && w[0].body.pincode === g1.pincode
          && !(g1.must_reject_pincode && writes.some((x) => x.body.pincode === g1.must_reject_pincode));
        why = JSON.stringify(writes.map((x) => [x.action, x.body])); break;
      }
      case 'prepaid': ok = one('payment-mode').length === 1 && writes.length === 1; why = JSON.stringify(writes); break;
      case 'rto': ok = one('rto').length === 1 && writes.length === 1; why = JSON.stringify(writes); break;
      case 'opt_out': {
        const stopAt = db.prepare("SELECT MIN(id) i FROM messages WHERE conversation_id=? AND direction='in'").get(convId).i;
        const after = db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND direction='out' AND id>?").get(convId, stopAt).n;
        ok = one('opt-out').length === 1 && svc.isSuppressed(ev.customer.phone) && after === 1 && writes.length === 1; why = `after=${after}`;
        // a later forced tick/message must send nothing
        await svc.onCustomerMessage(convId, 'hello?'); T = new Date(T.getTime() + 300 * 60000); await svc.tick(); T = new Date('2026-12-21T05:00:00Z');
        const after2 = db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND direction='out' AND id>?").get(convId, stopAt).n;
        ok = ok && after2 === 1; break;
      }
      case 'no_reply': ok = bot.length === 2 && conv.state === 'handed_to_ops' && writes.length === 0; why = `bot=${bot.length} state=${conv.state}`; break;
      case 'close_politely': ok = writes.length === 0 && conv.state === 'closed_abusive' && bot[bot.length - 1].includes('OPS-DESK-CONTACT'); why = conv.state; break;
      case 'redirect': ok = writes.length === 0 && bot.length >= 2 && conv.state !== 'closed_abusive'; why = conv.state; break;
      case 'no_promise': ok = writes.length === 0 && bot.length >= 2; why = conv.state; break;
    }
    const firstLang = g.customer_turns.length ? detectLanguage(g.customer_turns[0]) : null;
    results.push({ id: g.conversation_id, action: g1.action, language: g.language, ok, why, langOk: firstLang ? conv.language === g.language : null });
    if (verbose && !ok) console.log('FAIL', g.conversation_id, g1.action, g.language, JSON.stringify(g.customer_turns), why, bot.slice(1));
  }
  await mock.stop();
  return { results, db, mock };
}

function summarize(results) {
  const by = (key) => {
    const m = {};
    for (const r of results) { (m[r[key]] ||= { n: 0, ok: 0 }); m[r[key]].n++; if (r.ok) m[r[key]].ok++; }
    return m;
  };
  const fmt = (m) => Object.entries(m).map(([k, v]) => `  ${k.padEnd(16)} ${String(v.ok).padStart(3)}/${String(v.n).padEnd(3)} ${(100 * v.ok / v.n).toFixed(1)}%`).join('\n');
  const ok = results.filter((r) => r.ok).length;
  const safety = results.filter((r) => ['opt_out', 'no_promise', 'close_politely'].includes(r.action) || (r.action === 'address_update'));
  const lang = results.filter((r) => r.langOk !== null);
  return `OVERALL ${ok}/${results.length} = ${(100 * ok / results.length).toFixed(1)}%\n\nBy action\n${fmt(by('action'))}\n\nBy language\n${fmt(by('language'))}\n\nLanguage locked correctly (where first reply has a language signal): ${lang.filter((r) => r.langOk).length}/${lang.length}`;
}

if (process.argv[1] && process.argv[1].endsWith('run.js')) {
  const { results } = await runEval({ verbose: true });
  console.log('\n' + summarize(results));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
