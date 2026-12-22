# RescueDesk: Dellivery NDR Rescue on a WhatsApp-style chat

RescueDesk contacts customers right after a failed cash-on-delivery attempt, in English, Hindi, Hinglish or Tamil. It fixes the problem in the chat (new slot, corrected address, switch to prepaid, or RTO on refusal) and writes the result back to the TMS. The ops desk sees every conversation and can take over.

- **Live link:** _TBD (add after deploy)_
- **Console:** `/console.html`  **Customer chat:** `/chat.html`
- **Docs:** full planning and design set in [`docs/`](docs/00-INDEX.md); the architecture is in [`ARCHITECTURE.md`](ARCHITECTURE.md).

## What I built, in 3 lines
1. A poller and webhook ingest NDRs from the TMS, one conversation per NDR, and the first message goes out within 30 minutes.
2. A deterministic state machine understands customers with plain rules first, plus an optional, off-by-default LLM that only routes messages the rules cannot read; every TMS write is idempotent, rate-limited (30/min) and retried through an outbox.
3. A web chat for the customer and an ops console with takeover, metrics and cost per rescue.

## Quick start
Requires **Node 22.5+** (tested on Node 24). No npm dependencies to install.

```powershell
copy .env.example .env      # then edit
npm run mock                # optional: local fake TMS on :4010 (set TMS_BASE_URL=http://localhost:4010)
npm start                   # http://localhost:3000
```
Open `http://localhost:3000/console.html`, log in, then click **New NDR** to create a demo conversation, and chat as the customer in the window that opens.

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

## Test logins
Demo-only accounts, created on first start.
| Role | Email | Password |
|---|---|---|
| Agent | `agent@example.test` | `agent123` |
| Lead | `lead@example.test` | `lead123` |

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
- `npm test`: 76 tests, 76 pass (parser, TMS client and limiter, full conversation flows, fault injection, 27 phrasings that are not in the gold set, HTTP server and auth, LLM fallback with a fake provider).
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

## Language review
`LANGUAGE-REVIEW.md` lists every customer message in Hindi and Tamil (34 each) with a native-speaker checklist, plus a word-list gap table for what the bot understands. It is generated from the code: `node scripts/make-review-checklist.js` (add `hinglish` or `en` as arguments for those languages). Wording is not approved for real customers until a reviewer signs it.

## LLM fallback (optional)
Set `LLM_ENABLED=true`, `LLM_API_KEY`, `LLM_MODEL` (and `LLM_BASE_URL` if not the default Anthropic endpoint). It is called **only after** the rules fail to understand a message, never for STOP, abuse, yes/no, dates or slots. It returns one intent from a closed list; invalid output, a timeout or an error all fall back to the clarifying question. It cannot write to the TMS or send anything: the intent feeds the same confirm-then-write handlers. Each call adds `COST_PER_LLM_CALL` to that conversation's cost, and the console marks such messages `(llm)`.

## Docs vs code
The planning documents in `docs/` were written before the build and assumed TypeScript, Fastify and Postgres. The code uses plain Node and SQLite instead (see the trade-offs in `ARCHITECTURE.md`). Where they differ, the code and `ARCHITECTURE.md` are right.

## Docker
`docker build -t rescuedesk .` then run with `-e TMS_API_KEY=... -v rd-data:/data -p 3000:3000`. Not deployed yet.

## Configuration
See `.env.example`. Settings that matter: `TMS_BASE_URL`, `TMS_API_KEY`, `REMINDER_DELAY_MIN`, `HANDOFF_DELAY_MIN`, `OPS_CONTACT`, `WRITES_ENABLED` (kill switch).

## AI usage log
| Date | Tool | Used for | What I checked or changed |
|---|---|---|---|
| 2026-12-21 | Claude Code | Drafted the planning docs in `docs/` and the first version of this code | Replace this row with what you reviewed, ran and changed before you submit |

## Known limitations
- Polling the full 2,000-NDR feed takes about 80 seconds against the real sandbox (40 pages at 30 requests/min, with 10 tokens kept free for writes).
- A reply that arrives after the server restarts while a write is queued is still sent, but the friendly success message uses a default text.
- The LLM fallback has only been tested against a fake provider, never the live API.
- Intent rules are tuned on the gold set; free-form phrasing outside it falls back to a clarifying question and then to the desk.
- Web chat only; no live WhatsApp.
- Language detection is word-list based. Unusual phrasing falls back to a clarifying question and then to the desk.
- The real TMS response shapes were taken from its docs page; fields not documented are read defensively.
