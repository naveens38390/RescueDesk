import { openDb, seedUsers } from '../src/db.js';
import { createMock } from '../src/mock-tms.js';
import { TmsClient, Limiter } from '../src/tms.js';
import { createService } from '../src/service.js';
import { loadConfig } from '../src/config.js';

export const T0 = new Date('2026-12-21T05:00:00Z'); // Mon 10:30 IST

export async function setup({ fail = 0, over = {}, llm, brands } = {}) {
  const clock = { t: new Date(T0) };
  const now = () => clock.t;
  const mock = createMock({ port: 0, failRate: fail, ratePerMin: 1e9, now });
  const port = await mock.start();
  const cfg = loadConfig({ tmsBase: `http://localhost:${port}`, tmsKey: 'k', tmsRate: 1e9, opsContact: 'OPS-CONTACT', salt: 't', ...over });
  const db = openDb(':memory:'); seedUsers(db);
  const tms = new TmsClient(cfg, new Limiter(1e9));
  const svc = createService({ cfg, db, tms, now, ...(llm !== undefined ? { llm } : {}), ...(brands ? { brands } : {}) });
  const mk = async (reason = 'CUSTOMER_NOT_REACHABLE', i = 0) => {
    const ev = mock.list.filter((e) => e.reason_code === reason)[i];
    const id = svc.ingest(ev, 'test'); await svc.firstContact(id); return { id, ev };
  };
  const bot = (id) => db.prepare("SELECT text FROM messages WHERE conversation_id=? AND direction='out' ORDER BY id").all(id).map((m) => m.text);
  const writes = (awb) => mock.state.writes.filter((w) => w.awb === awb);
  return { clock, mock, cfg, db, tms, svc, mk, bot, writes, close: () => mock.stop() };
}
