# RescueDesk: Design Documents

Version 1.0, 2026-12-21. Contents: 1 Software Design Document (SDD), 2 High-Level Design, 3 Low-Level Design, 4 Database Design, 5 API Documentation, 6 UI/UX Design, 7 Architecture Diagram, 8 Coding Standard, 9 Git Branching Strategy.

**Channel decision (updates assumption A1).** The contest brief expects a "WhatsApp-style web chat you build". RescueDesk therefore ships its own web chat (customer view) behind a `ChannelAdapter` interface. A WhatsApp BSP, Telegram or Twilio adapter can be added without touching the orchestrator.

**Suggested stack [A]:** TypeScript, Node 20, Fastify, PostgreSQL (SQLite for local dev), a React (Vite) front end for both the customer chat and the ops console, Server-Sent Events for live updates, Vitest for tests, Docker for deployment. Any equivalent stack satisfies the design.

---

## 1. Software Design Document (SDD)

### 1.1 Design goals
1. **Safety by construction.** The LLM never calls the TMS and never sends a message directly. It only returns structured JSON. Code validates and acts.
2. **Exactly-once effects.** Idempotency key persisted before each write, with an outbox.
3. **PII minimisation.** A masking boundary sits in front of the LLM.
4. **Operability.** The desk can see and take over everything.
5. **Cost.** Rules first, LLM second, templates for repeat text.

### 1.2 Key design decisions and trade-offs
| Decision | Alternative | Why |
|---|---|---|
| Deterministic state machine with the LLM as a parser | Free-form agent with tools | A free agent can be talked into booking a Sunday or promising a discount. A parser cannot |
| Poll as the source of truth, webhook as a hint | Webhook only | The TMS team says the webhook drops events |
| Postgres outbox for TMS writes | Direct call from the handler | Survives crashes and 5xx without a double write |
| One central rate limiter | Per-caller retries | Reads and writes share the 30/min budget |
| Rule-based STOP, date and slot parsing, with the LLM as a fallback | LLM for everything | Cheaper, faster, and the safety path never depends on a model |
| Template replies per language, LLM only for the free-text clarifications | LLM-written replies | Controlled wording means no accidental promises, and it costs less |
| Masking by tokens (`<PHONE>`, `<ADDR>`) | Sending raw text | Legal requirement |
| SSE for the console | WebSocket | Simpler, enough for one-way pushes |

### 1.3 Modules
Ingestion, Conversation Engine (state machine), NLU (rules plus LLM), Reply Composer (templates plus guard), Channel Adapter, TMS Client (limiter, retry, idempotency), Outbox Worker, Scheduler (reminders, handoff, SLA), Suppression Service, Console API, Metrics and Cost, Audit.

### 1.4 Cross-cutting concerns
Configuration (env plus DB settings), structured logging with a PII scrubber, correlation ids (`ndr_id`, `conversation_id`), feature flags (`WRITES_ENABLED` kill switch, `OUTBOUND_ENABLED`), time handling in IST for the date window.

---

## 2. High-Level Design (HLD)

### 2.1 Flow
1. **Ingest.** Poller (every 60 s) and the webhook receiver push NDRs into `ndr_events` (unique on `ndr_id`) and create a `conversation`.
2. **Outreach.** Scheduler picks `new` conversations by oldest `attempted_at`, composes the first message, checks the suppression list, and sends via the channel adapter.
3. **Conversation.** An inbound customer message goes to NLU, then the state machine, then the reply composer and the guard, then the channel.
4. **Outcome.** The state machine emits an `Action` (for example `reattempt`), which is written to the outbox with an idempotency key, executed by the outbox worker through the TMS client, and the result is stored and reflected in the conversation.
5. **Oversight.** The console reads conversations through the API and receives updates by SSE. Takeover sets `owner = human` and the engine stops replying.
6. **Reporting.** The metrics module aggregates conversation outcomes and cost.

### 2.2 Components and trust boundaries
- Inside the boundary: orchestrator, DB, console.
- Crossing it: TMS (customer name, phone, address needed), channel (phone and text needed), LLM (**masked text only**).

### 2.3 Failure behaviour
| Failure | Behaviour |
|---|---|
| TMS 5xx | Backoff with jitter, then the outbox retries with the same key |
| TMS 429 | Wait for `Retry-After`, limiter pauses everyone |
| Webhook missed | Next poll picks it up |
| LLM down or invalid | Rules fallback, or a clarifying question, or handoff after 2 misses |
| Process crash mid-write | Outbox row is `pending`/`sending`. On restart it resends with the same key |
| Channel down | Message queued, retried, alert after N minutes |

### 2.4 Scalability
The pilot is about 2,000 NDRs. A single process plus Postgres is enough. Workers are stateless apart from a DB advisory lock per conversation, so they can scale out horizontally. The TMS limiter is the cap, and a shared Postgres or Redis counter extends it across instances.

---

## 3. Low-Level Design (LLD)

### 3.1 Conversation state machine
```
new --send first msg--> contacted
contacted --customer msg--> (intent) --> collecting_slot | collecting_address | awaiting_confirm | ...
awaiting_confirm --yes--> executing --success--> resolved_<type>
awaiting_confirm --no--> collecting_*
any --STOP--> opted_out
any --abuse--> closed_abusive
contacted --reminder timer--> reminded --handoff timer--> handed_to_ops
any --takeover--> human_active --release--> previous bot state
```
The engine is a pure function `step(state, event) -> {state', replies[], actions[]}`. That makes it unit-testable against the gold set with no network.

### 3.2 NLU contract
Input to the LLM (masked): `{lang_hint, reason_code, last_bot_question, text}`.
Output schema:
```json
{
  "intent": "provide_slot|provide_address|request_prepaid|refuse_or_not_ordered|confirm_yes|deny_no|stop|abuse|off_topic|ask_discount_refund|unclear",
  "language": "en|hi|hinglish|ta",
  "day_offset": 0,
  "slot": "morning|afternoon|evening",
  "address": {"line1": "", "landmark": "", "pincode": ""}
}
```
Validation: unknown keys dropped, `day_offset` in 0..3, pincode matches `^[1-9][0-9]{5}$`. Anything else is treated as `unclear`.

**Masking:** the phone, name and the stored address are never put into the prompt. When the customer's own message contains an address, the pincode and house details must be extracted, so the extraction runs **locally by regex and heuristics first**. The LLM sees only the text with 10-digit numbers replaced by `<PHONE>`. If a message must go to an LLM to extract an address, the address words are replaced with `<ADDR>` and the structured fields are filled by the local parser. **[A]** If Legal rules that even this is too much, the address extraction stays fully local and the LLM is used only for intent.

### 3.3 Rule-first parsing
1. Normalise (NFKC, lowercase, strip punctuation).
2. STOP list: `stop, unsubscribe, band karo, mat bhejo, रोको, बंद करो, मत भेजो, நிறுத்து, வேண்டாம்` and so on.
3. Yes/no lists per language (`haan, sahi hai, हाँ, सही है, ஆம், சரி`).
4. Date words: `aaj/आज/இன்று=0`, `kal/कल/நாளை=1`, `parso/परसों/நாளை மறுநாள்=2`, weekday names mapped to the next occurrence, and "day after tomorrow".
5. Slot words: `subah/सुबह/காலை=morning`, `dopahar/दोपहर/மதியம்=afternoon`, `shaam/शाम/மாலை=evening`.
6. Pincode: `\b[1-9]\d{5}\b`, and a 5-digit or 7-digit near-miss is flagged as `bad_pincode`.
7. If rules are not confident, call the LLM.

### 3.4 Date window
`allowedDates(nowIST)` returns dates from today to +3 days that are not Sunday. If the current time has passed the evening slot, today is excluded **[A]**. A request outside the set yields `OUT_OF_WINDOW` with alternatives.

### 3.5 TMS client
```
call(method, path, body, {idempotencyKey}) :
  await limiter.take()            # 30/min token bucket, shared
  res = fetch(...)
  if 429: limiter.pauseFor(Retry-After); retry
  if 5xx: sleep(backoff(attempt)+jitter); retry (max 5)
  if 4xx: no retry; surface typed error (e.g. PINCODE_NOT_SERVICEABLE)
```
The limiter reserves capacity: 20/min for the poller and reads, and the rest for writes, with writes able to borrow.

### 3.6 Idempotency key
`key = sha256(awb | action | canonical_json(params))`. For a re-attempt, the params are `{date, slot}`. A changed slot is a different key and is allowed only after the earlier action is superseded, and the engine checks the shipment timeline first to avoid two active re-attempts.

### 3.7 Outbox worker
```
loop: row = SELECT ... WHERE status IN ('pending','retry') AND next_at<=now FOR UPDATE SKIP LOCKED
      mark sending; call TMS with row.key
      success -> done; transient -> retry with next_at; permanent -> failed + alert
```

### 3.8 Reply composer and guard
Replies come from templates keyed by `(intent_state, language)` with slots (`{date}`, `{slot}`). The guard rejects text that matches `refund|discount|cashback|free delivery|% off|वापस पैसे|छूट|தள்ளுபடி|இலவசம்` (affirmative promises), and swaps in a safe fallback. Tamil and Hindi templates are reviewed by the desk lead.

### 3.9 Scheduler
Timers are rows in `timers(conversation_id, kind, due_at, done)`. Kinds: `reminder`, `handoff`, `sla_alert`. A tick every 30 seconds claims due timers with `SKIP LOCKED`.

### 3.10 Takeover
`conversations.owner IN ('bot','human')` plus `owner_user`. The engine checks `owner` in the same transaction as the reply, with a row lock, so a human and the bot cannot both write.

### 3.11 Cost tracking
Each conversation row has `cost_channel_inr` and `cost_llm_inr`, updated per message from the token counts and the configured rates. A rescue is counted when the outcome is `reattempt`, `address` or `prepaid` and the TMS write succeeded.

---

## 4. Database Design Document

PostgreSQL. All timestamps are `timestamptz` stored in UTC, with display in IST.

### 4.1 Tables
**ndr_events**
| Column | Type | Notes |
|---|---|---|
| ndr_id | text PK | from the TMS |
| awb | text, indexed | |
| brand | text | |
| reason_code | text | enum of 5 |
| courier_remark | text | |
| attempt_no | smallint | |
| attempted_at | timestamptz | SLA anchor |
| payment_mode | text | |
| cod_amount | numeric | |
| customer_name | text | PII |
| customer_phone | text | PII, indexed |
| preferred_language | text null | hi/en/ta/null |
| address_line1, address_city, address_pincode | text | PII |
| items | jsonb | |
| status | text | open/closed |
| received_at, source | timestamptz, text | poll/webhook |

**conversations**
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| ndr_id | text FK unique | one conversation per NDR |
| language | text | locked after the first reply |
| state | text | state machine |
| owner | text | bot/human |
| owner_user | text null | |
| outcome | text null | reattempt/address/prepaid/rto/opt_out/abusive/no_reply/handed |
| first_contact_at, last_msg_at, resolved_at | timestamptz | |
| reminders_sent | smallint | max 1 |
| miss_count | smallint | |
| cost_channel_inr, cost_llm_inr | numeric | |
| slots | jsonb | collected `{day_offset, slot, address{...}}` |

**messages**: `id, conversation_id FK, direction (in/out), sender (customer/bot/agent), text, lang, intent, created_at, llm_used bool, tokens_in, tokens_out`. Index `(conversation_id, created_at)`.

**tms_actions** (the outbox)
`id, conversation_id, awb, action (reattempt/address/payment_mode/rto/opt_out), params jsonb, idempotency_key UNIQUE, status (pending/sending/done/retry/failed), attempts, next_at, response jsonb, created_at, done_at`.

**suppression**: `phone_hash PK, reason, created_at`. Phones are stored as a salted hash so the list does not hold plain numbers. The send path hashes before lookup.

**timers**: `id, conversation_id, kind, due_at, done`.

**audit_log**: `id, actor, action, entity, entity_id, detail jsonb, at`.

**settings**: `key PK, value jsonb` (reminder delay, handoff delay, ops contact, templates version).

**users**: `id, email, password_hash, role (agent/lead/admin)`.

### 4.2 Constraints
Unique `ndr_events.ndr_id`; unique `conversations.ndr_id`; unique `tms_actions.idempotency_key`; partial unique index on `tms_actions(awb) WHERE action='reattempt' AND status IN ('pending','sending','retry')` so there can be only one in-flight re-attempt for each shipment.

### 4.3 Retention
Messages: 90 days then anonymised **[A]**. PII columns in `ndr_events` are nulled at the same time. Audit log kept for 1 year.

### 4.4 ER overview
`ndr_events 1—1 conversations 1—* messages`; `conversations 1—* tms_actions`; `conversations 1—* timers`. See the Mermaid diagram in section 7.

---

## 5. API Documentation

### 5.1 Upstream: Dellivery TMS (consumed)
Base `https://d2fx6o52qv8n2b.cloudfront.net`. Header `Authorization: Bearer <key>`. Limit 30/min per key. Writes accept `Idempotency-Key`.
| Method and path | Use |
|---|---|
| `POST /v1/sandbox/tenants {"name"}` | Create a key |
| `GET /v1/ndr?status=open&page=1&per_page=50` | Feed. Follow `next_page` until null. `?awb=` for one |
| `GET /v1/shipments/{awb}` | State and timeline |
| `POST /v1/shipments/{awb}/reattempt {"date":"YYYY-MM-DD","slot","note"}` | Re-attempt |
| `POST /v1/shipments/{awb}/address {"line1","landmark","city","pincode"}` | Address |
| `POST /v1/shipments/{awb}/payment-mode {"mode":"prepaid"}` | Prepaid |
| `POST /v1/shipments/{awb}/rto {"reason"}` | RTO |
| `POST /v1/shipments/{awb}/opt-out {}` | Opt-out |
| `GET /v1/pincodes/{pincode}` | Serviceability |
| `POST /v1/webhooks {"url"}` | Register for `ndr.created` |
| `POST /v1/sandbox/ndr {"reason_code","language","customer_name"}` | Test NDR |

Exact response shapes were not in the pack. **They must be confirmed against the live sandbox on Day 1** and the client types updated.

### 5.2 RescueDesk API (provided)
> The contest says "required endpoints and tool names kept exactly". The full brief ("Read full brief") was not in the pack, so check it and rename these endpoints if it prescribes names.

| Method and path | Purpose | Auth |
|---|---|---|
| `POST /api/webhooks/ndr` | Receive `ndr.created` from the TMS | shared secret header |
| `POST /api/chat/:conversationId/messages` | Customer sends a message (web chat) `{text}` | chat token |
| `GET /api/chat/:conversationId/stream` | SSE of bot and agent messages for the customer view | chat token |
| `GET /api/console/conversations?state=&brand=&lang=&reason=&attention=` | List | agent |
| `GET /api/console/conversations/:id` | Transcript, fields, TMS action log | agent |
| `POST /api/console/conversations/:id/takeover` | Take over | agent |
| `POST /api/console/conversations/:id/messages` | Agent reply `{text}` | agent |
| `POST /api/console/conversations/:id/release` | Return to the bot `{close?:bool}` | agent |
| `GET /api/console/stream` | SSE of conversation updates | agent |
| `GET /api/metrics?from=&to=&brand=` | KPIs and cost | lead |
| `POST /api/admin/ingest/poll` | Trigger a poll now | admin |
| `POST /api/admin/simulate` | Create a sandbox NDR and conversation for demos | admin |
| `GET /api/health` | Liveness and TMS reachability | none |
| `POST /api/auth/login` | Console login | none |

Example: `POST /api/chat/c_123/messages` with `{"text":"parso shaam"}` returns `202 {"accepted":true}`, and the replies arrive on the SSE stream.

Example metrics response:
```json
{"contacted":1840,"replied":1102,"rescued":640,"rto":210,"no_reply":530,"opted_out":31,
 "rescue_rate":0.348,"median_resolve_minutes":74,"sla_30min_pct":0.97,
 "cost_total_inr":3920,"cost_per_rescue_inr":6.13}
```
(The numbers above are illustrative only.)

**Errors.** JSON `{error:{code,message}}`. Codes: `VALIDATION`, `UNAUTHORIZED`, `NOT_FOUND`, `CONFLICT_OWNER` (bot or human owns it), `TMS_UNAVAILABLE`, `OPTED_OUT`.

---

## 6. UI/UX Design Document

### 6.1 Users and principles
Customers on a phone (low literacy in some cases, regional scripts); desk agents on desktop. Principles: one question per message, short sentences, large tap targets, the language of the customer, and no jargon.

### 6.2 Customer chat (WhatsApp-style)
- Header: brand and "Delivery help", with a small "Powered by Dellivery".
- Bubbles: customer right (green), bot left (white), agent left with a "Dellivery team" label.
- Quick-reply chips under the last bot message: slot options ("Kal, subah"), "Haan / Nahi", "Mujhe nahi chahiye". Chips are shortcuts, and typing is always allowed. Chips appear in the conversation language.
- Typing indicator, delivery ticks, timestamps in IST.
- Fonts that render Devanagari and Tamil (Noto Sans family).
- Demo launcher page: choose an NDR (or generate one) to open its chat.

### 6.3 Ops console
1. **Inbox** (left): list with brand, reason chip, language, state badge, age, red SLA marker, "needs attention" flag. Filters on top. Newest-attention first.
2. **Conversation** (centre): transcript, with the intent and extracted fields shown beside each customer message. Composer disabled until "Take over".
3. **Context panel** (right): shipment facts (AWB, brand, item, COD amount, attempt no), collected slot/address, TMS action log with status, cost so far, takeover/release/close buttons.
4. **Dashboard tab**: tiles (contacted, replied, rescued, RTO, no-reply, opted-out), median time to resolve, 30-min SLA %, cost per rescue, and charts by brand and by language.
5. **Banner**: "TMS degraded: writes queued (n)".

### 6.4 States and edge cases
Empty states ("no conversations need attention"), loading skeletons, failed send with retry, human-owned badge, opted-out lock (composer disabled with a reason).

### 6.5 Accessibility
Contrast AA, keyboard navigation, focus rings, `lang` attribute per message for screen readers.

### 6.6 Sample copy (to be reviewed by native speakers)
- en: "Hi Kavya, this is Dellivery for your Wakefit order (Kurta). We couldn't deliver today. When would you like us to try again?"
- hinglish: "Namaste Kavya, Dellivery se. Aapka Wakefit ka order (Kurta) aaj deliver nahi ho paya. Kab dobara try karein?"
- Tamil and Hindi versions are drafted by a native reviewer on the desk **[A]**.

---

## 7. Architecture Diagram

```mermaid
flowchart LR
  subgraph TMS[Dellivery TMS sandbox]
    FEED[GET /v1/ndr]
    WH[webhook ndr.created]
    WR[write endpoints\nreattempt, address, payment-mode, rto, opt-out]
    PIN[GET /v1/pincodes]
  end
  subgraph APP[RescueDesk]
    POLL[Poller 60s] --> ING[Ingestion + dedupe]
    HOOK[Webhook receiver] --> ING
    ING --> DB[(PostgreSQL)]
    SCH[Scheduler\nreminder, handoff, SLA] --> ENG
    ENG[Conversation engine\nstate machine] <--> NLU[NLU\nrules then LLM]
    NLU --> MASK[PII masker] --> LLM[(LLM provider)]
    ENG --> COMP[Reply composer + guard]
    COMP --> CH[Channel adapter]
    ENG --> OUTBOX[(tms_actions outbox)]
    OUTBOX --> WORKER[Outbox worker] --> CLIENT[TMS client\nlimiter, retry, idempotency]
    ENG <--> DB
    API[Console API + SSE] <--> DB
  end
  CUST[Customer web chat] <--> CH
  CONSOLE[Ops console] <--> API
  FEED --> POLL
  WH --> HOOK
  CLIENT --> WR
  CLIENT --> PIN
  POLL -.shares limiter.- CLIENT
```

```mermaid
erDiagram
  ndr_events ||--|| conversations : has
  conversations ||--o{ messages : contains
  conversations ||--o{ tms_actions : triggers
  conversations ||--o{ timers : schedules
  users ||--o{ audit_log : acts
```

---

## 8. Coding Standard Document

**Language and tooling.** TypeScript strict mode, ESLint (recommended plus `no-floating-promises`), Prettier, Vitest. CI runs `lint`, `typecheck`, `test`.

**Naming.** `camelCase` variables and functions, `PascalCase` types and classes, `UPPER_SNAKE` constants, `snake_case` DB columns, `kebab-case` filenames.

**Structure.** `src/ingest`, `src/engine`, `src/nlu`, `src/compose`, `src/channel`, `src/tms`, `src/outbox`, `src/console`, `src/metrics`, `src/db`, `src/config`. Domain logic (`engine`, `nlu/rules`, `compose`) is pure and has no I/O.

**Rules.**
1. Validate all external input with a schema (zod). Never trust LLM output.
2. Only `tms/client.ts` may call the TMS. Only `channel/send.ts` may send a message, and it always checks suppression.
3. Never log phone numbers, names or addresses. Use the `redact()` helper, and use ids in logs.
4. Time: use one `ist.ts` helper. No raw `new Date()` arithmetic for date windows.
5. No magic numbers. Delays, limits and rates live in `config`.
6. Errors: typed errors (`TmsError`, `ValidationError`); no empty `catch`.
7. Functions under about 40 lines, one responsibility. Comments explain why, not what.
8. Secrets only from the environment. `.env` is git-ignored and `.env.example` is committed.
9. Each bug fix comes with a regression test. Each gold-set failure becomes a unit test.
10. Dependencies: pin versions, review before adding.
11. Commits follow Conventional Commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).
12. Code review checklist: PII, idempotency, rate-limit, guard, test, docs.

---

## 9. Git Branching Strategy

Trunk-based with short-lived branches, which suits a solo five-day build.

- `main`: always deployable. The live link deploys from it.
- `feat/<area>-<short>`, `fix/<short>`, `docs/<short>`, `test/<short>`: branch from `main`, merge by PR (or a squash merge when solo) within a day.
- Tags: `v0.1.0` (Day 3 end-to-end), `v0.2.0` (Day 4 eval), `v1.0.0` (submission).
- **Contest rules:** the repo is public and created after 21 Dec 00:00; commit regularly across all five days (no single big dump); **no secrets in the repo or its history** (use `.gitignore`, run a secret scan such as `gitleaks` before each push, rotate any key that leaks); README.md and ARCHITECTURE.md live at the repo root.
- Protect `main` against force-push. Hotfixes: `fix/*` then a patch tag.
- Release flow: PR, then CI green, then merge, then tag, then deploy, then smoke test the live link in an incognito window.
