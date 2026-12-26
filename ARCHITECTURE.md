# RescueDesk Architecture

## 1. Diagram
```mermaid
flowchart LR
  subgraph TMS[Dellivery TMS]
    FEED[GET /v1/ndr]
    WH[webhook ndr.created]
    WR[reattempt / address / payment-mode / rto / opt-out]
    PIN[GET /v1/pincodes]
  end
  subgraph APP[RescueDesk single Node process]
    POLL[poller 60s] --> ING[ingest + dedupe]
    HOOK[webhook receiver] --> ING
    ING --> DB[(SQLite)]
    TICK[scheduler tick 5s\nfirst contact, reminder, handoff] --> SVC
    SVC[service\nper-conversation lock] --> ENG[engine step\npure state machine]
    ENG --> NLU[nlu rules]
    NLU -. only if rules fail .-> LLM[optional LLM\nclosed schema, masked text]
    ENG --> COMP[composer templates + guard]
    COMP --> SEND[send: suppression check]
    SVC --> OUTBOX[(tms_actions outbox)]
    OUTBOX --> WORKER[outbox worker] --> CLIENT[TMS client\nlimiter, retry, idempotency]
    API[console API + SSE]
  end
  CUST[customer web chat] <--> API
  CONSOLE[ops console] <--> API
  FEED --> POLL
  WH --> HOOK
  CLIENT --> WR
  CLIENT --> PIN
  POLL -. same limiter .- CLIENT
```

## 2. Flow
1. **Ingest.** At start and every 10 minutes the poller walks `GET /v1/ndr?status=open` page by page (50 per page, 40 calls for 2,000 NDRs); every minute in between it reads only the end of the feed (the feed is in id order, so new NDRs are there), which costs 1 or 2 calls; the webhook is only a hint. `ndr_id` is unique, so duplicates are ignored. Each new NDR creates one conversation in state `new`.
2. **First contact.** A 5-second tick picks `new` conversations, oldest `attempted_at` first, and sends a template in the customer's language.
3. **Conversation.** An inbound message goes to `engine.step(conv, text, ctx)`, which has no side effects of its own (the pincode check is injected): it returns the new state, the replies and at most one action. Rules parse the text (STOP, yes/no, date, slot, pincode, address, abuse, refund asks). If the rules cannot read the message and the optional LLM is enabled, `llm.classify` returns one validated intent (closed list, day 0-3, slot) that is fed into the same handlers; otherwise a clarifying question is asked.
4. **Write-back.** The engine never calls the TMS. An action goes into the `tms_actions` outbox with `idempotency_key = sha256(awb|action|params)`. The worker sends it through the TMS client, which shares one call budget with the poller. A partial unique index allows only one in-flight re-attempt per AWB.
5. **Oversight.** The console reads conversations from the API and gets live updates by SSE. Take over sets `owner='human'`; the bot then ignores customer messages until Release.
6. **Timers.** No reply after `REMINDER_DELAY_MIN` gives exactly one reminder; after `HANDOFF_DELAY_MIN` more the conversation goes to ops and nothing more is sent.

## 3. Data model (SQLite)
| Table | Purpose and key columns |
|---|---|
| `ndr_events` | `ndr_id` PK, `awb`, `brand`, `reason_code`, `attempted_at`, customer and address fields, `raw` JSON |
| `conversations` | `id`, `ndr_id` unique, `language`, `state`, `owner`, `outcome`, `slots` JSON, `reminders_sent`, `miss_count`, `first_contact_at`, `resolved_at`, cost columns |
| `messages` | `conversation_id`, `direction`, `sender` (customer/bot/agent), `text`, `intent`, `created_at` |
| `tms_actions` | The outbox. `idempotency_key` UNIQUE, `action`, `params`, `status`, `attempts`, `next_at`, `response` |
| `suppression` | `phone_hash` PK (salted SHA-256). Checked before every send |
| `audit_log` | Takeovers, releases, setting changes, blocked sends |
| `users`, `sessions` | Console logins |

## 4. Trade-offs
| Decision | Why | Cost |
|---|---|---|
| Rules first, LLM only as a router of last resort | STOP, dates, slots and pincodes must never depend on a model; cheaper, faster, testable. The LLM only helps with phrasing the rules miss | One more external dependency when enabled; mitigated by closed-schema output, masking, timeouts and falling back to the clarifying question |
| Pure engine, outbox for writes | The same code runs in tests, the eval and production; crash-safe, no double booking | A little more code than a direct call |
| Poll as truth, webhook as a hint | The TMS team says the webhook drops events | Up to 60 s extra latency, still inside the 30-minute target |
| Template replies, not LLM-written | No accidental refund or discount promise; fixed cost | Less natural; the guard adds a second line of defence |
| SQLite (`node:sqlite`), single process | Zero dependencies, simple deploy, enough for ~2,000 NDRs | One writer; moving to Postgres needs a driver swap in `db.js` |
| SSE not WebSocket | One-way updates are enough | None for this use |
| Shared limiter with a write reserve | Reads and writes share 30/min; writes must not starve | Poll may slow down under heavy write load |

## 5. Safety and privacy controls
- **No PII to AI.** The LLM is off by default. When on, `nlu.maskForLlm` is the only input path: it strips phones, 5+ digit numbers, the customer's own name and address-like clauses, and the payload never includes the stored name, phone, address or brand (asserted by a test that captures the real request body). Logs use ids only.
- **Opt-out.** `send()` is the only way out and it checks `suppression` first. STOP triggers the TMS opt-out call and adds the hash. Detection is rule-based in four languages and runs before anything else.
- **No promises.** Templates are fixed, and `guard()` replaces any reply that contains refund, discount, cashback or free-delivery wording.
- **No duplicate bookings.** Idempotency key persisted first, the same key on every retry, one in-flight re-attempt per AWB, and the shipment state is read before a write.
- **Rate limit.** At most 30 calls in any 60 seconds (sliding window), 10 of them kept for customers who are waiting; `Retry-After` honoured; a call made while a customer waits gives up after 3 to 4 seconds and the outbox finishes the job; 5xx is retried with exponential backoff and jitter.
- **Prompt injection.** Customer text is never executed; it is parsed into a closed set of intents and validated values.

## 6. Failure modes
| Failure | Behaviour |
|---|---|
| TMS 5xx or timeout | Backoff, then the outbox retries later with the same key |
| TMS 429 | The limiter pauses for `Retry-After` |
| Crash mid-write | Row left `sending`; on restart it is retried with the same key |
| Webhook missed | The next poll finds the NDR |
| Customer replies after RTO | The shipment state is checked; the customer is told it can no longer be changed and the conversation is handed to ops |
| Bad pincode | Rejected locally (not 6 digits) or by the pincode endpoint; nothing is written |

## 7. What I would do next
Real WhatsApp adapter, Postgres, measuring the LLM fallback against the live API on a labelled set of messy messages, native-speaker review of Tamil and Hindi wording, quiet-hours policy.

## Server hardening (added 2026-12-22)
- Security headers on every response: `nosniff`, `X-Frame-Options: DENY`, no referrer, and a Content-Security-Policy that only allows the app's own origin (inline scripts are still allowed because the pages use them; a known weakness).
- Login throttle: 8 failed attempts per client IP in 15 minutes returns 429. The count is in memory, so it resets on restart.
- Sessions expire after 24 hours on the server, not only in the cookie. The cookie is `Secure` when the proxy says the request was https.
- `/api/health` caches its TMS check for 60 seconds and skips it when recent traffic already proved the TMS is up, so an uptime monitor does not use TMS rate-limit tokens.
- SIGTERM/SIGINT stop the loops and close the database before exit, so a host redeploy does not cut a write in half.

## First-contact safety check (added 2026-12-22)
Before the first message the service reads the shipment from the TMS. Opted-out customers are suppressed locally and not messaged; shipments already re-attempt-scheduled or dead are closed as `already_resolved`; if the TMS cannot be asked (error, rate limit, no spare tokens) the conversation stays `new` and is retried on the next tick. This makes the TMS, not the local SQLite file, the memory that survives a restart. Trade-off: one extra TMS call per first contact.

## Requirement gaps closed (2026-12-22)
- **FR-09** When the language is only a guess from the city, the first message carries the same text in a second language (Tamil guess + English, English guess + Hinglish). A stated `preferred_language` gets one language. The language locks on the customer's first reply.
- **FR-33** Before a re-attempt write, if the TMS already holds a different re-attempt (date or slot) for the parcel, nothing is written; the case goes to the desk as `conflicting_reattempt`. The same date and slot passes through.
- **FR-34** After `ALERT_AFTER_FAILURES` (default 3) failed tries on a write, the conversation is flagged needs-attention and an audit row `write_stuck` is added. The flag clears when the write succeeds.
- **FR-36** Console age filter (under 1 hour, 1 to 24 hours, over 24 hours since the failed attempt).
- **FR-37** Conversation view shows the first-contact SLA: running, met or breached, with minutes.
- **FR-39** `/api/metrics` returns `by_brand` and `by_language` (total, contacted, replied, rescued, opted out, handed to ops, cost, cost per rescue); the console shows them under "Breakdown by brand and language".

## Test hooks, timeline and brand policy (added 2026-12-22)
- **Test hooks** (`/api/eval/...`, behind `EVAL_HOOKS_ENABLED`): `startEval` builds a per-conversation `TmsClient` from the caller's key (kept in an in-memory map, never persisted), reads the NDR with `GET /v1/ndr?awb=`, and contacts the customer immediately. Unlike normal first contact it fails open if the TMS cannot be asked (a test must get an opening message), but still honours a TMS opt-out. `evalMessage` waits for the full turn, including the TMS write, and returns only the replies added during it. Eval conversations are excluded from the poller's stale-close.
- **Timeline (M4):** `timelineFor` merges the failed attempt, NDR receipt, every message, every TMS write step (queued, retried, succeeded or failed), every state change (logged in `patch`) and desk actions into one ordered list per shipment.
- **Brand policy (G2):** `src/brands.js` validates `config/brands.json`. The engine blocks disallowed actions both at the offer and again at confirmation; the language is clamped inside the engine so slot names follow it.

## Robustness and operations (added 2026-12-23)
- **Opt-out before everything.** STOP is checked before the state machine, so it works after a resolution, after handoff and while a desk agent owns the chat.
- **Outbox.** A row is claimed with a conditional update before sending, so two callers cannot send it twice. Rows left in `sending` by a crash are retried at start-up with the same key. Retries run every minute until the desk is alerted, then back off to 15 minutes, then fail to the desk, where Retry re-uses the key.
- **One run at a time.** A slow poll or timer run is shared by later callers instead of overlapping.
- **Roles.** agent < lead < admin. Admin exists only when `ADMIN_PASSWORD` is set.
- **Privacy.** `log.js` masks before writing; `ops.js` anonymises after the retention period and keeps the hashed suppression list.
- **Trade-off:** rate limits, throttles and latency samples live in memory. That is right for one instance; several instances would need a shared store.
