// NFR-02 (reply time) and NFR-03 (5,000 open conversations, bursts) against the in-process mock TMS.
// Usage: node --disable-warning=ExperimentalWarning scripts/load-test.js [conversations=5000]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, seedUsers } from '../src/db.js';
import { createMock } from '../src/mock-tms.js';
import { TmsClient, Limiter } from '../src/tms.js';
import { createService } from '../src/service.js';
import { loadConfig } from '../src/config.js';

const N = Number(process.argv[2]) || 5000;
const mock = createMock({ port: 0, ratePerMin: 1e9 });
const port = await mock.start();
const cfg = loadConfig({ tmsBase: `http://localhost:${port}`, tmsKey: 'load', tmsRate: 1e9, salt: 'load' });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-load-'));
const db = openDb(path.join(dir, 'load.db')); seedUsers(db);
const svc = createService({ cfg, db, tms: new TmsClient(cfg, new Limiter(1e9)) });
const timed = async (fn) => { const t = performance.now(); await fn(); return performance.now() - t; };
const sec = (ms) => (ms / 1000).toFixed(1) + ' s';

const ingestMs = await timed(async () => {
  for (let i = 0; i < N; i++) {
    const e = mock.list[i % mock.list.length];
    // beyond the sample size, repeat events under new ids (they use the same AWBs on the mock)
    svc.ingest(i < mock.list.length ? e : { ...e, ndr_id: e.ndr_id + '-' + i, customer: { ...e.customer, phone: '9' + String(100000000 + i) } }, 'poll');
  }
});
console.log(`ingest: ${N} events in ${sec(ingestMs)} (${Math.round(N / (ingestMs / 1000))}/s)`);

const open = () => db.prepare("SELECT COUNT(*) n FROM conversations WHERE state='new'").get().n;
const contactMs = await timed(async () => { let before; do { before = open(); await svc.tick(); } while (open() && open() < before); });
console.log(`first contact: ${N - open()} sent, ${open()} waiting, ${sec(contactMs)} (${Math.round((N - open()) / (contactMs / 1000))}/s with no TMS limit)`);

const ids = db.prepare("SELECT id FROM conversations WHERE state='contacted' LIMIT 400").all().map((r) => r.id);
const lat = [];
for (let i = 0; i < ids.length; i += 50) {
  await Promise.all(ids.slice(i, i + 50).map(async (id) => lat.push(await timed(() => svc.onCustomerMessage(id, 'parso subah')))));
  await Promise.all(ids.slice(i, i + 50).map(async (id) => lat.push(await timed(() => svc.onCustomerMessage(id, 'haan')))));
}
lat.sort((a, b) => a - b);
const pct = (p) => Math.round(lat[Math.floor((lat.length - 1) * p)]);
console.log(`replies: ${lat.length} messages, 50 customers at once: p50 ${pct(0.5)} ms, p95 ${pct(0.95)} ms, max ${pct(1)} ms (target p95 <= 8000)`);
console.log(`console metrics query: ${Math.round(await timed(async () => svc.metrics()))} ms`);
const lost = N - db.prepare('SELECT COUNT(*) n FROM conversations').get().n;
console.log(`lost: ${lost}; duplicate writes: ${db.prepare('SELECT COUNT(*) - COUNT(DISTINCT idempotency_key) n FROM tms_actions').get().n}`);
console.log(`note: on the real TMS (${30} calls/min, ${cfg.tmsWriteReserve} kept for writes) first contact is capped near ${30 - cfg.tmsWriteReserve}/min; larger bursts queue and nothing is lost.`);
db.close(); await mock.stop(); fs.rmSync(dir, { recursive: true, force: true });
