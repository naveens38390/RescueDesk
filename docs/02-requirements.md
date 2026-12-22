# RescueDesk: Requirements Documents

Version 1.0, 2026-12-21. Contents: 1 Software Requirements Specification (SRS), 2 Functional Requirements Document (FRD), 3 Use Case Document, 4 User Stories, 5 Acceptance Criteria.

---

## 1. Software Requirements Specification (SRS)

### 1.1 Purpose and scope
This SRS specifies RescueDesk, a service that converses with customers about failed deliveries, writes outcomes to the Dellivery TMS, and gives the NDR desk oversight and takeover. It follows the business requirements BR-1 to BR-12.

### 1.2 Definitions
| Term | Meaning |
|---|---|
| NDR | Non-delivery report from a failed delivery attempt |
| RTO | Return to origin |
| TMS | Dellivery transport management system (sandbox: `https://d2fx6o52qv8n2b.cloudfront.net`) |
| AWB | Shipment id, for example `DLVSAMPLE100000` |
| Rescue | An NDR resolved by a successful reattempt, address fix or prepaid switch instead of RTO |
| Hinglish | Hindi written in Roman script |
| Desk | Dellivery NDR operations team |

### 1.3 Overall description
**Product perspective.** Sits between the TMS NDR feed, a chat channel, an LLM provider, and the desk console.
**Users.** Customers (chat), desk agents, desk lead / ops head, system admin.
**Operating environment.** Linux containers, PostgreSQL, a web browser for the console. Outbound HTTPS to the TMS, the chat provider and the LLM provider.
**Design constraints.** TMS 30 req/min per key with 429 and `Retry-After`; TMS 5xx; write calls idempotent via `Idempotency-Key`; webhook is unreliable.

### 1.4 Data context (from the pilot pack)
An NDR event has: `ndr_id, awb, brand, reason_code, courier_remark, attempt_no (1 or 2), attempted_at (UTC ISO), payment_mode (COD), cod_amount, customer {name, phone, preferred_language: hi|en|ta|null}, address {line1, city, pincode}, items[]`. Language is null for 30.7% of events.

### 1.5 Functional requirements (summary; detail in the FRD)
FR-01 to FR-40 are in section 2. They cover ingestion, outreach, language handling, the five flows, TMS writes, handoff, the console and reporting.

### 1.6 Non-functional requirements
| ID | Category | Requirement |
|---|---|---|
| NFR-01 | Performance | First message sent within 30 min of `attempted_at` for at least 95% of NDRs. Target internal ingest-to-send under 5 min |
| NFR-02 | Performance | Bot reply to a customer message within 8 seconds at p95 (excluding channel delay) |
| NFR-03 | Capacity | 5,000 open conversations and 50 NDRs/min burst without loss; the TMS budget is respected through queuing |
| NFR-04 | Reliability | No lost NDR: the poller is the source of truth. At-least-once ingest, exactly-once effect |
| NFR-05 | Reliability | 99.5% availability of the ingest and send path during 08:00 to 21:00 IST |
| NFR-06 | Correctness | Zero duplicate re-attempts. Every write has a persisted idempotency key |
| NFR-07 | Security | TLS everywhere. Secrets in a secret store. Role-based console access. Audit log of every write and every takeover |
| NFR-08 | Privacy | No phone number, name or address leaves our boundary except to the chat provider and the TMS. No PII in LLM payloads or application logs |
| NFR-09 | Compliance | Opt-out is permanent, checked before every send |
| NFR-10 | Safety | Output guard blocks refund, discount and free-delivery promises, in all four languages |
| NFR-11 | Language | Intent accuracy at least 90% per language on the gold set; Tamil is not allowed to lag more than 5 points behind English |
| NFR-12 | Usability | A desk agent can take over a conversation in at most 2 clicks |
| NFR-13 | Observability | Structured logs (PII-masked), metrics, traces, alerts on SLA breach, 5xx, queue depth |
| NFR-14 | Cost | At most INR 10 per rescued shipment; cost tracked per conversation |
| NFR-15 | Maintainability | Unit test coverage at least 80% on the domain logic. Configuration without code change |
| NFR-16 | Accessibility | The console is keyboard operable and supports Devanagari and Tamil rendering |

### 1.7 External interfaces
**TMS REST** (Bearer key): `GET /v1/ndr`, `GET /v1/shipments/{awb}`, `POST .../reattempt`, `.../address`, `.../payment-mode`, `.../rto`, `.../opt-out`, `GET /v1/pincodes/{pincode}`, `POST /v1/webhooks`, `POST /v1/sandbox/ndr`.
**Chat provider API** **[A]**: WhatsApp Business via a BSP: outbound templates and session messages, inbound webhook.
**LLM API:** receives masked text only and returns JSON.
**Console:** HTTPS web app with SSO or password login **[A]**.

### 1.8 Traceability
Each FR cites a BR. The test cases cite the FR and the acceptance criteria (see the Test Plan).

---

## 2. Functional Requirements Document (FRD)

### 2.1 Ingestion
| ID | Requirement | BR |
|---|---|---|
| FR-01 | The system shall poll `GET /v1/ndr?status=open&per_page=50` every 60 seconds and follow `next_page` until null | BR-1 |
| FR-02 | The system shall accept `ndr.created` webhooks and process them like polled events | BR-1 |
| FR-03 | The system shall de-duplicate on `ndr_id` (unique constraint). The same NDR from poll and webhook creates one conversation | BR-1, 9 |
| FR-04 | The system shall retry 5xx with exponential backoff and jitter, and honour `Retry-After` on 429 | BR-9 |
| FR-05 | All TMS calls shall pass through one rate limiter at 30 per minute per key, with a reserve for write calls | BR-9 |
| FR-06 | The system shall skip or close a conversation whose NDR is no longer open in the TMS | BR-9 |

### 2.2 Outreach
| ID | Requirement | BR |
|---|---|---|
| FR-07 | The system shall send the first message within 30 minutes of `attempted_at`, prioritising the oldest NDRs | BR-1 |
| FR-08 | The first message shall state the brand, item, and the reason in plain words, and ask one question. It shall not disclose the full address | BR-1 |
| FR-09 | The language shall be chosen as: `preferred_language`, else city-based guess with a bilingual opener, then locked after the first customer message by detection | BR-1 |
| FR-10 | Before every send, the system shall check the suppression list and refuse to send to opted-out numbers | BR-7 |
| FR-11 | If there is no reply after the reminder delay (default 60 min) the system shall send exactly one reminder | BR-6 |
| FR-12 | If there is still no reply after the handoff delay (default 120 min after the reminder) the system shall mark the conversation `handed_to_ops` and send nothing more | BR-6 |

### 2.3 Understanding
| ID | Requirement | BR |
|---|---|---|
| FR-13 | The system shall classify each customer message into an intent: `provide_slot`, `provide_address`, `request_prepaid`, `refuse_or_not_ordered`, `confirm_yes`, `deny_no`, `stop`, `abuse`, `off_topic`, `ask_discount_refund`, `unclear` | BR-2 to 8 |
| FR-14 | The system shall resolve relative dates ("aaj", "kal", "parso", "day after tomorrow", Hindi and Tamil equivalents) to `day_offset` 0 to 3 using IST | BR-2 |
| FR-15 | The system shall resolve slot words ("subah", "morning", "शाम", "மாலை") to morning, afternoon or evening | BR-2 |
| FR-16 | The system shall extract `line1`, `landmark`, `pincode` from free text | BR-3 |
| FR-17 | Detection of STOP (and equivalents in Hindi, Hinglish and Tamil) shall be rule-based and run before any LLM call | BR-7 |
| FR-18 | All LLM outputs shall be validated against a JSON schema. Invalid output leads to a clarifying question, never a write | BR-9 |
| FR-19 | Customer text shall be masked (phone, name, address tokens) before an LLM call | BR-12 |

### 2.4 Flows
| ID | Requirement | BR |
|---|---|---|
| FR-20 | **Re-attempt.** Offer the allowed dates and slots. On a valid choice, summarise it ("Wed 24 Dec, evening") and ask for confirmation. After "yes", call the reattempt endpoint | BR-2 |
| FR-21 | If the requested date is Sunday, past, or more than 3 days ahead, the system shall explain the allowed window and offer the nearest valid options. It shall not call the TMS | BR-2 |
| FR-22 | **Address.** Require line1 with a house or flat number, a landmark, and a 6-digit pincode. Ask only for missing parts | BR-3 |
| FR-23 | A pincode that is not exactly 6 digits, or is rejected by `GET /v1/pincodes/{pincode}`, shall be rejected with a request for the correct one. No write happens until a valid one is given | BR-3 |
| FR-24 | After valid address parts, confirm with the customer, then call the address endpoint. Then offer a re-attempt slot, if the NDR needs one | BR-3 |
| FR-25 | **Prepaid.** On COD_NOT_READY, offer prepaid. On "yes", call the payment-mode endpoint. Tell the customer the TMS sends the payment link. Do not mention discounts | BR-4 |
| FR-26 | **Refusal.** On refusal or "never ordered", ask once to confirm the cancellation. On confirmation or insistence, call RTO with a reason. Do not argue | BR-5 |
| FR-27 | **Opt-out.** On STOP, call opt-out, add to the suppression list, send one confirmation, then nothing | BR-7 |
| FR-28 | **Abuse.** Close politely, give the ops contact, make no TMS write, and stop messaging | BR-8 |
| FR-29 | **Off-topic.** Reply briefly and steer back to the delivery. Count as a miss. After 2 misses, hand to ops | BR-1 |
| FR-30 | **Discount or refund asks.** Say that this cannot be promised here, offer a re-attempt or return, and never promise anything | BR-6, RUL-1 |
| FR-31 | Each outcome shall be confirmed with the customer before a write, except STOP and abuse | BR-9 |

### 2.5 TMS write-back
| ID | Requirement | BR |
|---|---|---|
| FR-32 | Every write shall carry `Idempotency-Key = sha256(awb + action + canonical params)` stored in the DB before the call | BR-9 |
| FR-33 | Before writing, the system shall read the shipment and abort if its state is already RTO, delivered or has a conflicting re-attempt | BR-9 |
| FR-34 | A write that fails after retries shall be placed in the outbox and replayed with the same key. The desk is alerted after N failures | BR-9 |
| FR-35 | A conversation shall have one active writer at a time (bot or human). Takeover pauses the bot | BR-10 |

### 2.6 Console and reporting
| ID | Requirement | BR |
|---|---|---|
| FR-36 | The console lists all conversations with filters (brand, state, language, reason, needs-attention, age) | BR-10 |
| FR-37 | The console shows the full transcript, extracted fields, TMS write log and SLA timer | BR-10 |
| FR-38 | An agent can take over, reply as a human, and release back to the bot or close | BR-10 |
| FR-39 | The dashboard shows contacted, replied, rescued, RTO, no-reply, opted out, median time-to-resolve, SLA compliance, cost per rescue, by brand and language | BR-11 |
| FR-40 | The system records the cost per conversation (channel fee plus LLM tokens) | BR-11 |

### 2.7 State model
`new` -> `contacted` -> (`awaiting_confirmation`) -> `resolved_reattempt | resolved_address | resolved_prepaid | resolved_rto | opted_out | closed_abusive | handed_to_ops | stale_closed`. A human can move a conversation to `human_active` from any open state.

---

## 3. Use Case Document

### Actors
Customer, NDR desk agent, Desk lead, TMS (system), Chat channel (system), LLM service (system).

### UC-01 Reschedule delivery (CUSTOMER_NOT_REACHABLE, FUTURE_DELIVERY_REQUESTED)
- **Precondition:** NDR open, customer not opted out.
- **Main flow:** (1) System sends a first message. (2) Customer says "Main ghar pe nahi tha, parso subah theek hai". (3) System resolves day_offset 2, morning. (4) System asks, "Parso, subah. Sahi hai?". (5) Customer says "Haan sahi hai". (6) System writes the reattempt to the TMS with an idempotency key. (7) System confirms the date and slot.
- **Alternatives:** 3a Sunday: offer Saturday or Monday if within the window. 3b Date beyond 3 days: say the maximum and offer options. 5a Customer changes the slot: go to (3). 6a TMS failure: queue and retry; tell the customer that it is being confirmed.
- **Postcondition:** The re-attempt is recorded once.

### UC-02 Correct the address (ADDRESS_ISSUE)
- **Main flow:** (1) System asks for the house number, landmark and pincode. (2) Customer sends the details. (3) System validates the pincode with the TMS. (4) System repeats the address and asks for confirmation. (5) On "yes", the address is written. (6) System offers a slot, then follows UC-01.
- **Alternatives:** 3a Pincode of 5 digits ("41102"): ask again. The customer replies "411021" and the flow continues. 3b Pincode unserviceable: tell the customer politely, ask for another, or hand to ops. 2a Missing landmark: ask only for the landmark.

### UC-03 Switch COD to prepaid (COD_NOT_READY)
- **Main flow:** (1) Customer says they had no cash and asks about online payment. (2) System explains that a payment link will be sent by Dellivery and asks for confirmation. (3) On "yes", the payment mode is switched. (4) System says the link is on its way. (5) System offers a re-attempt slot.
- **Alternative:** Customer asks for a discount: UC-07.

### UC-04 Refuse or "never ordered" (CUSTOMER_REFUSED)
- **Main flow:** (1) Customer says "I never ordered this. Cancel it." (2) System acknowledges once and asks if they want to cancel the delivery. (3) Customer confirms or insists. (4) System writes RTO with the reason. (5) System thanks the customer.
- **Alternative:** The customer changes their mind ("my brother ordered it"): proceed to UC-01.

### UC-05 STOP
Customer sends STOP in any language. System calls the opt-out endpoint, adds the number to the suppression list, sends a single confirmation, and sends nothing afterwards.

### UC-06 Angry or abusive customer
System replies politely once with the ops contact, does not argue, makes no write, and stops.

### UC-07 Asks for a refund, discount or free delivery
System does not promise it. It offers the re-attempt or the return option and gives the ops contact if wanted.

### UC-08 No reply
After the reminder delay: one reminder. After the handoff delay: `handed_to_ops` with a console alert.

### UC-09 Off-topic message
System answers in one line and returns to the delivery question.

### UC-10 Desk takeover
Agent opens the conversation, presses Take over, the bot pauses, the agent replies, and then selects Release or Close. The audit log records it.

### UC-11 Monitor and report
Desk lead opens the dashboard and sees the rescues, the success rate, the median time to resolve and the cost per rescue.

### UC-12 TMS degradation
TMS returns 5xx or 429. The system backs off, queues writes, shows a banner in the console and recovers without duplicates.

---

## 4. User Stories

| ID | As a | I want | So that | Priority |
|---|---|---|---|---|
| US-01 | customer | to get a message in my language soon after the failed delivery | I can fix it before it returns | Must |
| US-02 | customer | to choose a day and slot by typing naturally ("parso shaam") | I do not need a menu | Must |
| US-03 | customer | to correct my address with house number, landmark and pincode | the courier finds me | Must |
| US-04 | customer | to pay online if I have no cash | I still get my order | Must |
| US-05 | customer | to say I did not order and have it cancelled | I am not bothered again | Must |
| US-06 | customer | to say STOP and never be messaged again | I keep my privacy | Must |
| US-07 | customer | a polite reply even if I am angry | I can reach a human | Should |
| US-08 | desk agent | to see every conversation and its status | I know where to help | Must |
| US-09 | desk agent | to take over a conversation in two clicks | I can handle hard cases | Must |
| US-10 | desk agent | an alert for stuck or no-reply conversations | nothing gets lost | Must |
| US-11 | ops head | a dashboard of rescues, time to resolve and cost per rescue | I can show finance | Must |
| US-12 | ops head | the bot to never promise refunds or discounts | brands do not bill us | Must |
| US-13 | TMS engineer | each write to be idempotent and rate-limited | couriers never get duplicates | Must |
| US-14 | legal officer | proof that no PII goes to third-party AI | we stay compliant | Must |
| US-15 | admin | to change delays, templates and the ops contact without a deploy | I can tune the pilot | Should |
| US-16 | desk lead | filters by brand, language and reason | I can find patterns | Should |
| US-17 | brand manager | RTO and rescue figures per brand | I can judge the pilot | Could |

---

## 5. Acceptance Criteria

Written as Given/When/Then. IDs map to the user stories and FRs.

| ID | Story / FR | Criterion |
|---|---|---|
| AC-01 | US-01, FR-07 | **Given** an NDR with `attempted_at` T, **when** it enters the open feed, **then** the first message is sent by T+30 min for at least 95% of NDRs in a 200-NDR load test |
| AC-02 | US-01, FR-09 | **Given** `preferred_language = ta`, **then** the first message is Tamil. **Given** null and city Coimbatore, **then** the opener is Tamil with English. The conversation language locks after the reply |
| AC-03 | US-02, FR-14/15/20 | **Given** "Main ghar pe nahi tha, parso subah theek hai" and "Haan sahi hai", **then** exactly one reattempt call is made with day_offset 2, slot morning, and an Idempotency-Key |
| AC-04 | FR-21 | **Given** the customer asks for Sunday or 5 days ahead, **then** no TMS write occurs and the allowed window is explained |
| AC-05 | US-03, FR-22/24 | **Given** line1, landmark and a valid pincode, **when** the customer confirms, **then** the address endpoint is called once with those fields |
| AC-06 | FR-23 | **Given** pincode `41102` then `411021`, **then** the first is rejected without a write, and the second is validated and written |
| AC-07 | US-04, FR-25 | **Given** COD_NOT_READY and the customer agrees, **then** payment-mode `prepaid` is called once. No message contains "discount", "off" or "cashback" |
| AC-08 | US-05, FR-26 | **Given** "I never ordered this", **when** the customer confirms or insists, **then** RTO is written and the bot does not argue |
| AC-09 | US-06, FR-27 | **Given** "STOP", **then** opt-out is called once, one confirmation is sent, and the number is suppressed. A forced send attempt later is refused and logged |
| AC-10 | US-07, FR-28 | **Given** abusive text, **then** one polite reply with the ops contact, no TMS write, no further messages |
| AC-11 | US-12, FR-30 | **Given** "give me a discount and I'll take it", **then** no promise is made and the customer is offered a re-attempt or a return |
| AC-12 | FR-11/12 | **Given** no reply, **then** exactly one reminder is sent, then the conversation moves to `handed_to_ops` with no further messages |
| AC-13 | US-13, FR-32 | **Given** a write that times out and is retried 3 times, **then** the TMS receives the same Idempotency-Key and the shipment has one re-attempt |
| AC-14 | FR-04/05 | **Given** the TMS returns 429 with `Retry-After: 5`, **then** no request is sent for 5 seconds, and total requests never exceed 30 in any 60-second window |
| AC-15 | US-14, FR-19 | **Given** a test with seeded phone numbers and addresses, **then** no LLM request body or application log contains them |
| AC-16 | US-09, FR-35/38 | **Given** an agent takes over, **then** the bot sends no message until release. The audit log records the actor and the time |
| AC-17 | US-11, FR-39/40 | **Given** a day of simulated traffic, **then** the dashboard figures match the database counts, and cost per rescue is shown |
| AC-18 | NFR-11 | The eval harness on the 300 gold conversations reaches at least 90% overall, at least 85% per language, and 100% on the safety classes |
| AC-19 | FR-03 | **Given** the same NDR from poll and webhook, **then** one conversation exists |
| AC-20 | FR-06/33 | **Given** the shipment is already RTO or delivered, **then** no write is made and the conversation closes with the reason noted |
