# RescueDesk: Dellivery NDR Rescue on a WhatsApp-style chat

RescueDesk contacts customers right after a failed cash-on-delivery attempt, in English, Hindi, Hinglish or Tamil. It fixes the problem in the chat (new slot, corrected address, switch to prepaid, or RTO on refusal) and writes the result back to the TMS. The ops desk sees every conversation and can take over.

- **Live link:** _TBD (add after deploy)_
- **Console:** `/console.html`  **Customer chat:** `/chat.html`
- **Docs:** the architecture is in [`ARCHITECTURE.md`](ARCHITECTURE.md). The discovery note is [`docs/discovery.md`](docs/discovery.md); the longer planning documents are kept locally and are not part of this repository.

## What I built, in 3 lines
1. A poller and webhook ingest NDRs from the TMS, one conversation per NDR, and the first message goes out within 30 minutes.
2. A deterministic state machine understands customers with plain rules first, plus an optional, off-by-default LLM that only routes messages the rules cannot read; every TMS write is idempotent, rate-limited (30/min) and retried through an outbox.
3. A web chat for the customer and an ops console with takeover, metrics and cost per rescue.

## Live demo
- Ops console: https://rescuedesk-sa5z.onrender.com/console.html (test logins below)
- Customer chat: https://rescuedesk-sa5z.onrender.com/chat.html (or click **New NDR** in the console)
- Health: https://rescuedesk-sa5z.onrender.com/api/health

Hosted on Render's free tier with a Docker image. It talks to the real sandbox TMS. See the hosting notes in Known limitations.

## Quick start
Requires **Node 22.5+** (tested on Node 24). No npm dependencies to install.

```powershell
copy .env.example .env      # then edit
npm run mock                # optional: local fake TMS on :4010 (set TMS_BASE_URL=http://localhost:4010)
npm start                   # http://localhost:3000
```
Open `http://localhost:3000/console.html`, log in, then click **New demo chat** to create a demo conversation, and chat as the customer in the window that opens.

Use the real sandbox: create a key with
```powershell
curl -s -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H "Content-Type: application/json" -d '{"name":"rescuedesk"}'
```
and put it in `.env` as `TMS_API_KEY` with `TMS_BASE_URL=https://d2fx6o52qv8n2b.cloudfront.net`.

## Commands
| Command | What it does |
|---|---|
| `npm start` | API, ingest, timers and the web UI on `PORT` |
| `npm run mock` | Local mock TMS (rate limit, 500s, idempotency, same rules as the real one) |
| `npm test` | Unit and integration tests (`node --test`) |
| `npm run eval` | Replays the 300 gold conversations through the engine against the mock TMS and prints accuracy |

Also: `npm run coverage` (line coverage of `src/`) and `npm run load-test` (5,000 conversations against the mock TMS).

## Test logins
Demo-only accounts, created on first start.
| Role | Email | Password |
|---|---|---|
| Agent | `agent@example.test` | `agent123` |
| Lead | `lead@example.test` | `lead123` |
| Admin | `admin@example.test` | set by `ADMIN_PASSWORD`; no account without it |

## Feature status
Updated at the end of each build step. See the table at the bottom for the latest measured numbers.

| Feature | Status |
|---|---|
| NDR ingest by polling, de-duplicated by `ndr_id` | Built |
| Webhook receiver (`POST /api/webhooks/ndr`) | Built |
| 30-minute first contact, oldest first | Built |
| Languages: en, hi, hinglish, ta | Built (rules; Tamil/Hindi wording needs native review) |
| Re-attempt flow with date window (today..+3, no Sunday) | Built |
| Address flow with 6-digit and pincode-endpoint validation | Built |
| Prepaid flow, no discounts | Built |
| RTO on refusal / "never ordered" | Built |
| STOP: opt-out call + suppression + no more messages | Built |
| Abuse, off-topic, discount/refund asks | Built |
| One reminder then handoff to ops | Built |
| Idempotency key, limiter, retries, outbox | Built |
| Ops console: list, transcript, takeover, release, metrics, cost | Built |
| LLM fallback for unclear text | Built, **off by default**. Closed-schema routing only; masked text; tested with a fake provider. **Not yet run against the live API** (no key) |
| Real WhatsApp sender | Not built (web chat adapter only) |
| Eval on the 300 gold conversations | See "Latest results" |

## Latest results
- Line coverage of `src/`: 96% (`npm run coverage`).
- Load test (5,000 conversations, mock TMS, this laptop): none lost, no duplicate writes, reply time p95 0.87 s with 50 customers writing at once. The real TMS limit caps first contact near 20 a minute.
- `npm test`: 146 tests, 146 pass (opt-out in every state, crash recovery, roles, input limits, retention and log masking, parser, TMS client and limiter, full conversation flows, fault injection, 27 phrasings that are not in the gold set, HTTP server and auth, LLM fallback with a fake provider, server hardening, restart safety, console features, requirement gaps, test hooks, brand config).
- `npm run eval`: 300/300 gold conversations pass against the mock TMS (en 94/94, hinglish 88/88, hi 69/69, ta 49/49).
- **Caution:** I read the gold phrasings while writing the rules, so 100% is optimistic for real customers. The tests also use phrasings that are not in the gold set, but that is a small sample. Treat the gold score as a regression suite, not a forecast.
- Verified once against the **real sandbox**: a chat re-attempt for "kal shaam" produced `REATTEMPT_SCHEDULED` for the next day, evening, on the TMS shipment.

## Privacy and safety rules (enforced in code)
- The LLM is off unless `LLM_ENABLED=true` with a key and model. When on, it only sees the customer's message after `maskForLlm()` removes phone numbers, any 5+ digit number, the customer's own name and address-looking clauses. It never receives the stored address, phone, name or brand. A third party's name typed in free text cannot be detected (known limit).
- Phone numbers are never written to logs. The suppression list stores a salted hash.
- After STOP nothing is sent. The single send function checks the list.
- Replies come from reviewed templates; an output guard blocks refund, discount and free-delivery promises.
- Re-attempts are only today to +3 days, never Sunday; slots morning, afternoon, evening.
- Every TMS write carries an `Idempotency-Key`, written to the DB before the call.

## Security, durability and operations
- **Accounts:** agent (view, take over, reply, retry), lead (also CSV export, take a chat from a colleague), admin (also settings and the kill switches for writes and messages). The admin account exists only if `ADMIN_PASSWORD` (10+ characters) is set, so the public test logins cannot switch the service off.
- **HTTP:** salted password hashes, hashed session tokens, logout, login throttle, per-client rate limits, 64 KB body limit, cross-site request refusal, security headers, HSTS behind https.
- **Durability:** a write interrupted by a crash is resent with the same idempotency key; retries back off and go to the desk after `MAX_WRITE_ATTEMPTS`; a malformed feed event is skipped; polls and timer runs never overlap; optional daily database copy (`BACKUP_DIR`).
- **Privacy:** JSON logs with phones, emails and pincodes masked; personal data removed `RETENTION_DAYS` (90) after resolution, while the hashed opt-out list is kept.
- **Monitoring:** `GET /api/console/status` drives the console's alert banner (failed or old queued writes, poll lag, missed first-contact target, switches off, backlog).

## Language review
`LANGUAGE-REVIEW.md` lists every customer message in Hindi and Tamil (34 each) with a native-speaker checklist, plus a word-list gap table for what the bot understands. It is generated from the code: `node scripts/make-review-checklist.js` (add `hinglish` or `en` as arguments for those languages). Wording is not approved for real customers until a reviewer signs it.

## LLM fallback (optional)
Set `LLM_ENABLED=true`, `LLM_API_KEY`, `LLM_MODEL` (and `LLM_BASE_URL` if not the default Anthropic endpoint). It is called **only after** the rules fail to understand a message, never for STOP, abuse, yes/no, dates or slots. It returns one intent from a closed list; invalid output, a timeout or an error all fall back to the clarifying question. It cannot write to the TMS or send anything: the intent feeds the same confirm-then-write handlers. Each call adds `COST_PER_LLM_CALL` to that conversation's cost, and the console marks such messages `(llm)`.

## Contest test hooks
Set `EVAL_HOOKS_ENABLED=true` on the deployment (they return 404 otherwise).
- `POST /api/eval/conversations` with `{"awb","tms_api_key"}`: reads that shipment's NDR from the TMS with the caller's key and starts the conversation. Returns `{"conversation_id","messages":[{"text"}]}` (the opening message).
- `POST /api/eval/conversations/{id}/messages` with `{"text"}`: delivers one customer message and returns `{"messages":[{"text"}]}` after the agent has finished acting, including any TMS write (retried with the same Idempotency-Key if a response is lost).
The tester's key is kept in memory only, never stored. Phones are namespaced per key, so a STOP in one tester's run never silences another tester's customer. These conversations also appear in the console.

## Per-brand config
`config/brands.json` sets, per brand, the tone (friendly or formal: formal addresses the customer as Sir/Madam), the allowed actions (a disallowed action is never offered; the case goes to the desk; opt-out can never be disabled) and the allowed languages. The shipped file only sets tone, so nothing is restricted by default. A bad value stops the server at start-up.

## Where each contest requirement lives
| Item | Where |
|---|---|
| M1 discovery note | `docs/discovery.md` |
| M2 TMS client | `src/tms.js` (retries, backoff, rate limit, pagination, idempotency key) |
| M3 conversation agent | `src/nlu.js`, `src/engine.js`, `src/compose.js`, `src/service.js` |
| M4 write-back and timeline | outbox in `src/service.js`; the console's "Shipment timeline" panel |
| M5 ops console | `web/console.html`, `/api/console/*`, `/api/metrics` |
| M6 safety | output guard in `src/compose.js`, `maskForLlm` in `src/nlu.js`, suppression list |
| G1 eval and cost | `npm run eval`; cost per rescue on the dashboard |
| G2 brand config | `config/brands.json`, `src/brands.js` |
| Bonus | pincode check before address writes; Hindi and Tamil script replies |

## Docs vs code
The planning documents (kept outside this repository) were written before the build and assumed TypeScript, Fastify and Postgres. The code uses plain Node and SQLite instead (see the trade-offs in `ARCHITECTURE.md`). Where they differ, the code and `ARCHITECTURE.md` are right.

## Docker
`docker build -t rescuedesk .` then run with `-e TMS_API_KEY=... -v rd-data:/data -p 3000:3000`. Deployed on Render (free Docker web service); see Live demo.

## Configuration
See `.env.example`. Settings that matter: `TMS_BASE_URL`, `TMS_API_KEY`, `REMINDER_DELAY_MIN`, `HANDOFF_DELAY_MIN`, `OPS_CONTACT`, `WRITES_ENABLED` (kill switch).

## AI usage log
I used **Claude Code (Anthropic, Claude Sonnet 5.5)** as my coding assistant for this project. I set the goal, scope and priorities; the AI wrote most of the code and documents, and I decided what to build, what to defer, and how to deploy it. The checks listed below are what was actually run.

| Date | Tool | Used for | How it was checked |
|---|---|---|---|
| 2026-12-21 | Claude Code | Read the problem pack and produced the 40 planning documents (kept locally, not in the repo) | The docs assumed TypeScript, Fastify and Postgres, which the final code does not use. The README says the code and ARCHITECTURE.md are right where they differ |
| 2026-12-21 | Claude Code | Built the app: rules-based language understanding (English, Hindi, Hinglish, Tamil), conversation state machine, TMS client with idempotent write-back, rate limiter and retry, suppression list, web chat, ops console | `npm test` (automated tests) and `npm run eval` (300 gold conversations, 300/300). The rules were written after reading the gold set, so that score is optimistic; 27 extra unseen phrasings are tested separately. Also run end to end once against the real sandbox TMS and in a browser |
| 2026-12-21 | Claude Code | Wrote `Learn.md` (why each part exists, every bug found and fixed) and `LANGUAGE-REVIEW.md` (checklist for a native speaker) | Hindi and Tamil wording is a draft and has **not** yet been reviewed by a native speaker |
| 2026-12-22 | Claude Code | Added the optional LLM fallback (`src/llm.js`), off by default | Tested only with a fake provider, including a test that the request body contains no name, phone, address or pincode. **Never run against the live API** |
| 2026-12-22 | Claude Code | Hardening: security headers, login throttling, session expiry, Secure cookie, cached health check, graceful shutdown | New automated tests in `test/hardening.test.js` |
| 2026-12-22 | Claude Code | Walked me through Render deployment | I created the GitHub repo, pushed the commits and deployed it myself |
| 2026-12-23 | Claude Code (Claude Sonnet 5.6) | Audited the planning documents against the code; fixed the gaps (opt-out in every state, crash recovery, roles, rate limits, privacy retention, alerts, console and chat improvements) | 123 automated tests, the 300-conversation eval, a 5,000-conversation load test, and a browser check against the mock TMS. The Docker image was not built locally |
| 2026-12-26 | Claude Code (Claude Opus 5.6 and Claude Sonnet 5.6) | Fixed the Saturday example; checked the live site and fixed what it showed: replies of up to 48 seconds and chats opening empty when the TMS call budget was used up | 131 automated tests, the eval, the load test, a feature check against the mock TMS, and a run against a mock with the real 30/min limit |

What I did myself: chose the contest problem scope, created the repository and pushed every commit, set up and ran the Render deployment, and decided to defer git and hosting until the code was done. The AI did not hold or see my GitHub or Render credentials. The sandbox TMS key is only set as an environment variable on the host, never in the repository.

## Known limitations
- The first full read of the 2,000-NDR feed takes about two to three minutes (40 pages, sharing 20 calls a minute with first messages; the other 10 are kept for customers who are waiting). After that, a one-minute check reads only the end of the feed.
- If the TMS call budget is used up, "Start demo chat" says the delivery system is busy instead of opening a chat; trying again within a minute works.
- A reply that arrives after the server restarts while a write is queued is still sent, but the friendly success message uses a default text.
- The LLM fallback has only been tested against a fake provider, never the live API.
- Intent rules are tuned on the gold set; free-form phrasing outside it falls back to a clarifying question and then to the desk.
- The address check is limited: house number, landmark, a pincode the TMS serves, and the region the pincode belongs to (when a state or big city is named). It cannot tell a wrong pincode within the same state.
- Web chat only; no live WhatsApp. No outbound voice call (it needs a paid telephony service).
- Rate limits and login throttles are held in memory, so they reset on restart and assume a single instance.
- Language detection is word-list based. Unusual phrasing falls back to a clarifying question and then to the desk.
- The real TMS response shapes were taken from its docs page; fields not documented are read defensively.
- **Hosting is on a free tier.** The service sleeps after about 15 minutes without traffic (an uptime monitor pings `/api/health` every 5 minutes to keep it awake), the first request after a sleep can take about a minute, and there is no persistent disk. A restart or redeploy empties the local SQLite database (conversations, opt-out list, metrics); the app then re-reads the NDR feed from the TMS. Before messaging anyone it checks the shipment in the TMS, so customers who already opted out or already have a re-attempt booked are not contacted again (this check costs one TMS call per first contact, so re-checking a large backlog takes a while). A paid instance with a disk mounted at `/data` (`DB_PATH=/data/rescue.db`) removes this limit.
- After a restart the console fills in gradually while the feed is read again.
