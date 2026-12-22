# Dellivery NDR Rescue Assistant: Initiation and Planning Documents

Project codename: **RescueDesk**. Version 1.0, 2026-12-21.
Source material: `client_brief.md`, `kickoff_transcript.md`, `ndr_events.jsonl` (2,000 events), `sample_conversations.jsonl` (300 conversations), `README.md`, and the TMS sandbox docs.

**Conventions.** Items marked **[A]** are assumptions that nobody at Dellivery has confirmed. They are collected in section 7 of the Project Plan so Ritu can confirm or correct them.

Contents: 1 Project Proposal, 2 Project Charter, 3 Feasibility Study, 4 Business Requirements Document, 5 Project Scope Document, 6 Project Plan, 7 Risk Management Plan.

---

## 1. Project Proposal

### 1.1 Problem
About 18% of Dellivery's cash-on-delivery (COD) shipments fail on the first attempt and generate an NDR (non-delivery report). The 40-person NDR desk in Gurugram calls customers from a spreadsheet and reaches about 35% of them, usually after the courier has marked the shipment for return-to-origin (RTO). Each RTO costs the brand INR 150 to 200 in two-way freight, and brands are leaving over RTO rates. RTO on the pilot brands is 31%.

### 1.2 Evidence from the pilot data
| Fact (from `ndr_events.jsonl`, n = 2,000) | Value |
|---|---|
| Payment mode | 100% COD |
| Reasons | Customer not reachable 757 (37.9%), address issue 462 (23.1%), customer refused 266 (13.3%), future delivery requested 270 (13.5%), COD not ready 245 (12.3%) |
| Attempt number | Attempt 1: 985, attempt 2: 1,015 |
| Preferred language on record | Hindi 675, English 452, Tamil 260, **missing 613 (30.7%)** |
| Brands | 10 (Wakefit, Plum, boAt, Snitch, Bewakoof, and others) |
| Cities | 10, including Delhi, Mumbai, Bengaluru, Chennai, Patna, Lucknow, Coimbatore |

### 1.3 Proposed solution
A conversational chat assistant that:
1. Ingests NDRs (polling and webhook) and contacts the customer **within 30 minutes** of the failed attempt.
2. Converses in English, Hindi (Devanagari), Hinglish (Roman script) and Tamil.
3. Resolves five outcomes: re-attempt slot, corrected address, switch to prepaid, RTO on refusal, and opt-out.
4. Writes the outcome to the TMS safely (idempotent, no double-booking).
5. Gives the NDR desk a live console to see every conversation, take over, and view rescue metrics and cost per rescue.

### 1.4 Benefits
- Pilot targets: RTO down from 31% to under 24%, re-attempt success above 70%, median time-to-resolve under 2 hours.
- Desk time moves from calling every NDR to handling only exceptions.
- Estimated freight saved is INR 150 to 200 for each rescued shipment.

### 1.5 Approach, timeline, cost
Five-day forward-deployed build (the engagement), then a 4-week measured pilot. The delivery pack is the engagement input. The estimated run cost must stay below **INR 10 per rescued shipment**, and the cost model is in the Feasibility Study.

### 1.6 Ask
Approval of the scope in section 5, access to the TMS sandbox keys, a WhatsApp Business sender **[A]** (or an alternative chat channel), and a named reviewer on the NDR desk for UAT.

---

## 2. Project Charter

| Item | Detail |
|---|---|
| Project name | Dellivery NDR Rescue Pilot (RescueDesk) |
| Sponsor | Ritu Malhotra, Head of Last-Mile Operations |
| Business owner (desk) | Fatima, NDR desk lead |
| Technical counterpart | Karan, TMS engineer |
| Delivery lead | Forward deployed engineer (5-day placement) |
| Purpose | Cut RTOs by reaching NDR customers fast, in their language, and fixing the delivery problem inside the chat. |
| Objectives | (1) First contact within 30 min of the NDR. (2) Resolve slot, address and payment issues in chat. (3) Write the outcome back to the TMS with no double-booking. (4) Give the desk full visibility and takeover. (5) Report rescues and cost per rescue. |
| Success criteria (4 weeks) | RTO on pilot brands under 24% (baseline 31%); re-attempt success over 70%; median time-to-resolve under 2 hours; cost per rescued shipment at or below INR 10. |
| Hard constraints | No customer phone or address in third-party AI logs. Customers who say STOP are never messaged again. No promise of refunds, discounts or free delivery. Re-attempts only today to +3 days, never Sunday, slots morning, afternoon or evening. Never double-book a re-attempt. Respect the TMS limit of 30 requests/min. |
| Deliverable at Friday demo | Desk screen that shows every conversation, allows takeover, and shows rescues and cost per rescue. |
| Assumptions | See Project Plan section 7. |
| Milestones | Day 1 design sign-off. Day 3 end-to-end flow on sandbox. Day 4 eval harness at target. Day 5 demo. Weeks 2 to 5 live pilot. |
| Authority | The delivery lead may choose the technology. Any change to the constraints above needs sponsor approval. |
| Sign-off | Sponsor: ____ Date: ____  Desk lead: ____  TMS: ____ |

### Stakeholders
| Stakeholder | Interest | Influence |
|---|---|---|
| Ritu Malhotra | Rescue volume, cost per rescue, brand retention | High |
| Fatima and the NDR desk | Takeover tools, fewer repetitive calls | High |
| Karan and the TMS team | System stability, no duplicate writes | High |
| Dellivery Legal | PII, opt-out compliance | High (veto) |
| Brands (10 pilot) | RTO rate, no unauthorised promises | Medium |
| End customers | Fast, polite help in their language | Medium |
| Couriers | No duplicate stops | Medium |

---

## 3. Feasibility Study

### 3.1 Technical feasibility: **Feasible**
| Concern | Finding | Mitigation |
|---|---|---|
| TMS rate limit 30/min per key, flaky (5xx) | One pilot of about 2,000 NDRs over days is well under the limit, but bursts could exceed it. Both the poller and writes share the budget. | Central token bucket, 429 `Retry-After` honoured, exponential backoff on 5xx. |
| Webhook drops events | Known by the TMS team. | Poll `GET /v1/ndr?status=open` as the source of truth. The webhook is only an accelerator. Dedupe on `ndr_id`. |
| Double-booking on retry | Without `Idempotency-Key` the TMS does not dedupe. | Deterministic key on every write, persisted before the call. |
| Four languages and scripts | Gold set: English 94, Hinglish 88, Hindi 69, Tamil 49 of 300. | LLM for intent and entity extraction plus deterministic rules. Evaluate per language. |
| 30.7% of customers have no language on record | Cannot choose the opening language from the record. | Infer from the city and state, send a short bilingual opener, then lock the language from the first reply. **[A]** |
| PII to third-party AI | Legal prohibits it. | Tokenise phone, name and address before any LLM call. Keep PII logs only in our own store. Deterministic code, not the LLM, handles pincode and address fields. |
| Pincode rejection | The TMS rejects pincodes it does not serve. The gold set includes 5-digit typos such as `41102`, then `411021`. | Validate with a 6-digit check, then `GET /v1/pincodes/{pincode}`, before writing. |

### 3.2 Operational feasibility: **Feasible with desk change**
The desk shifts from outbound calling to exception handling: hostile customers, no-reply handoffs, and "never ordered" disputes. A takeover button and a shared inbox are required for adoption.

### 3.3 Economic feasibility: **Feasible; the INR 10 ceiling is the binding constraint**
All figures are planning estimates **[A]**, to be replaced by measured values in the pilot.

| Cost element | Per NDR (INR) | Basis |
|---|---|---|
| WhatsApp conversation fees | 0.8 to 1.5 | Utility-category template plus user-initiated session; confirm the BSP price list |
| LLM tokens | 0.3 to 1.0 | About 3 to 5 short turns, small model, PII-masked |
| Hosting and DB | 0.1 to 0.3 | Amortised |
| **Per NDR contacted** | **about 1.2 to 2.8** | |

If the rescue rate is 25% of contacted NDRs, the cost per rescue is **INR 4.8 to 11.2**, which is borderline at the top end. If it is 35% the range is 3.4 to 8.0. The delivery pack requires finance a story above INR 10, so the design keeps cost low: templates for the first message, a small model, and no LLM call on a turn that rules can resolve (for example "STOP"). Benefit per rescue is INR 150 to 200 of freight, which is about 15 to 40 times the cost.

### 3.4 Legal and compliance feasibility: **Feasible with controls**
STOP handling via the TMS opt-out endpoint plus a local suppression list that is checked before every send. Consent and template approval for the chat channel **[A]**. DPDP Act style data minimisation: store only what the flow needs, retain per section 5.9 of the Maintenance Document (06-release-and-operations.md).

### 3.5 Schedule feasibility
Five days is tight but feasible because the scope is narrow (five NDR reasons, six TMS endpoints) and a gold set exists for evaluation. The pilot channel approval lead time is the main schedule risk.

### 3.6 Options considered
| Option | Verdict |
|---|---|
| A. Keep calling, add more agents | Rejected: does not reach customers inside 30 minutes. |
| B. Rule-only menu bot | Rejected: poor on Hinglish and Tamil free text. |
| **C. Hybrid: rules and state machine, LLM for understanding** | **Recommended** |
| D. Fully LLM agent with tool access | Rejected: risk of unauthorised promises, PII leakage, double writes. |

**Recommendation: proceed with Option C.**

---

## 4. Business Requirements Document (BRD)

### 4.1 Business objectives
| ID | Objective | Measure |
|---|---|---|
| BO-1 | Reduce RTO on pilot brands | 31% to below 24% in 4 weeks |
| BO-2 | Raise re-attempt success | Above 70% |
| BO-3 | Resolve fast | Median time to resolve under 2 hours |
| BO-4 | Reach everyone fast | Contact within 30 min of NDR |
| BO-5 | Control unit cost | At most INR 10 per rescued shipment |
| BO-6 | Protect brand and legal position | Zero promises of refund, discount or free delivery; zero messages after STOP; zero PII in third-party AI logs |

### 4.2 Business requirements
| ID | Requirement | Objective |
|---|---|---|
| BR-1 | Contact every NDR customer on chat in their own language within 30 minutes | BO-4 |
| BR-2 | Let the customer choose a new delivery slot (today to +3 days, no Sunday, three slots) | BO-1, 2 |
| BR-3 | Let the customer correct the address (house number, landmark, valid pincode) | BO-1, 2 |
| BR-4 | Let a COD-not-ready customer switch to prepaid via the TMS payment link, without discount | BO-1 |
| BR-5 | Mark RTO when the customer refuses or says "never ordered" and insists | BO-6 |
| BR-6 | Send one reminder to a non-replier, then hand over to the ops team | BO-3 |
| BR-7 | Honour STOP permanently | BO-6 |
| BR-8 | Politely end abusive conversations, no write-back, give the ops contact | BO-6 |
| BR-9 | Write every outcome to the TMS so the courier app shows it, with no duplicates | BO-2 |
| BR-10 | Provide the NDR desk a live view of all conversations with takeover | BO-3 |
| BR-11 | Report rescues, success rate, time to resolve and cost per rescue | BO-1 to 5 |
| BR-12 | Keep customer phone numbers and addresses out of third-party AI logs | BO-6 |

### 4.3 Business rules
| ID | Rule | Source |
|---|---|---|
| RUL-1 | Never promise refunds, discounts or free delivery. Offer only a re-attempt or return | Brief, transcript |
| RUL-2 | Re-attempt date is between today and today+3 (IST), not Sunday | Brief, API |
| RUL-3 | Slots: morning, afternoon, evening | Brief |
| RUL-4 | If a customer insists they never ordered, mark RTO and do not argue | Transcript |
| RUL-5 | One reminder only, then the ops team | Transcript |
| RUL-6 | After STOP: call opt-out, send no further messages (a single confirmation is allowed) | Transcript, gold set |
| RUL-7 | An address needs line1 (with house number), a landmark and a serviceable pincode | Transcript |
| RUL-8 | Check the pincode endpoint before writing the address | Transcript |
| RUL-9 | Every TMS write carries an Idempotency-Key | Transcript |
| RUL-10 | Ignore off-topic chat and steer back to the delivery | Gold set (`redirect`) |

### 4.4 Out of business scope
Refunds, discounts, brand-specific policy changes, voice calls, order creation, payments handling (the TMS sends the link).

---

## 5. Project Scope Document

### 5.1 In scope
- NDR ingestion (poll plus webhook), de-duplication, prioritisation.
- Chat orchestration for five reason codes: `CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `FUTURE_DELIVERY_REQUESTED`, `CUSTOMER_REFUSED`, `COD_NOT_READY`.
- Languages: English, Hindi (Devanagari), Hinglish (Roman), Tamil.
- Nine outcome behaviours from the gold set: reattempt, address_update, prepaid, rto, no_reply, close_politely, redirect, no_promise, opt_out.
- TMS write-back: reattempt, address, payment-mode, rto, opt-out, pincode lookup.
- Desk console: conversation list, transcript, takeover/release, filters, metrics.
- PII-masking layer for LLM calls; suppression list; audit log.
- Evaluation harness over the 300 gold conversations.
- All documents listed in this set.

### 5.2 Out of scope
Voice IVR, new brands beyond the 10 pilot brands, non-COD NDRs (none in the data), refund or discount workflows, courier app changes (the TMS does it), WhatsApp number procurement, multi-tenant billing.

### 5.3 Deliverables
Running service, desk console, eval harness and report, this document set, deployment scripts.

### 5.4 Acceptance
Defined in the UAT document and the acceptance criteria. Headline gate: at least 90% overall pass on the gold set, with **100% pass on the safety cases** (opt_out, no_promise, close_politely, pincode rejection). **[A]** thresholds proposed by the delivery lead.

### 5.5 Constraints and dependencies
Sandbox limits (30/min, flaky), channel approval, desk reviewer availability, Legal sign-off on data flows.

---

## 6. Project Plan

### 6.1 Five-day engagement
| Day | Work | Output |
|---|---|---|
| 1 | Read the pack; design sign-off with Ritu, Fatima, Karan; create sandbox key; TMS client with limiter, retry and idempotency; DB schema | SDD, TMS client, schema |
| 2 | Ingestion (poll, webhook, dedupe); conversation state machine; PII masking; language handling | Working inbound flow |
| 3 | LLM intent and entity layer; the 5 flows; write-back; opt-out and suppression; reminder and handoff timers | End-to-end on sandbox |
| 4 | Eval harness on the 300 gold conversations; fix by failure class; desk console; metrics and cost tracking | Eval report, console |
| 5 | Hardening (fault injection: 500s, 429s, dropped webhooks); UAT with the desk; Friday demo; handover | Demo, runbook |

### 6.2 Pilot (weeks 2 to 5)
| Week | Activity |
|---|---|
| 2 | Limited launch: 2 brands, daily review of transcripts with the desk |
| 3 | All 10 brands, tune templates and thresholds |
| 4 | Full load; weekly KPI report |
| 5 | Final KPI review vs targets; go/no-go for scale-up |

### 6.3 Roles (RACI summary)
| Task | Delivery lead | Ritu | Fatima | Karan | Legal |
|---|---|---|---|---|---|
| Requirements | R | A | C | C | C |
| TMS integration | R | I | I | A/C | I |
| Language and tone | R | I | A/C | | |
| Data-flow review | R | I | | | A |
| UAT | R | A | R | | |
| Go-live | R | A | C | C | C |

### 6.4 Communication
Daily 15-minute check-in with the desk lead. Friday demo. Weekly KPI one-pager in the pilot. Issues go to a shared tracker.

### 6.5 Quality gates
Gate 1 (end Day 2): inbound flow tested. Gate 2 (Day 4): eval at or above threshold. Gate 3 (Day 5): UAT signed. Gate 4 (Week 5): KPI review.

### 6.6 Effort and budget
One FDE for 5 days plus about 4 hours per day of desk reviewer time. Run cost is per section 3.3. No licence spend is assumed beyond channel and LLM usage.

### 7. Assumptions to confirm
| # | Assumption | Owner |
|---|---|---|
| A1 | "Chat" means WhatsApp Business via a BSP | Ritu |
| A2 | First contact is a template message; the customer reply opens the session | Ritu |
| A3 | Opening language: from `preferred_language`, else inferred from the city (Tamil Nadu: Tamil; north: Hindi/Hinglish bilingual); locked after the customer's first reply | Fatima |
| A4 | Reminder is sent 60 minutes after first contact if there is no reply; handoff to ops after a further 120 minutes, configurable | Ritu |
| A5 | The ops contact number or email to give to angry customers | Fatima |
| A6 | A "rescue" = the TMS records a successful change (reattempt, address or prepaid) and the shipment is then delivered. Interim rescue = the write succeeded | Ritu |
| A7 | Customer-facing identity is the brand name plus "delivered by Dellivery" | Ritu |
| A8 | Quiet hours: no first message from 21:00 to 08:00 IST except that attempts after 21:00 are queued to 08:00. This conflicts with the 30-minute target, so it needs a decision | Ritu, Legal |
| A9 | Retention: chat transcripts 90 days, then anonymised | Legal |

---

## 7. Risk Management Plan

### 7.1 Method
Score likelihood (L) and impact (I) from 1 to 5. Exposure = L x I. Review twice a week during the build and weekly in the pilot. Owner reports changes to the delivery lead.

### 7.2 Risk register
| ID | Risk | L | I | Exp | Response | Owner |
|---|---|---|---|---|---|---|
| R1 | Duplicate re-attempt booked (retry without idempotency, or a race between a human takeover and the bot) | 3 | 5 | 15 | Idempotency key persisted before the call. One writer per conversation (lock). Check shipment timeline before writing. Test with fault injection | Delivery lead |
| R2 | PII sent to the LLM or in third-party logs | 2 | 5 | 10 | Tokenise before the call. Allow-list payload builder. Automated test that scans outgoing LLM payloads for 10-digit numbers and pincodes. Disable provider logging and training where possible | Delivery lead, Legal |
| R3 | Message sent after STOP | 2 | 5 | 10 | Suppression check at the single send function. Local list updated before the TMS call. Inbound STOP keywords in all four languages | Delivery lead |
| R4 | Bot promises refund, discount or free delivery | 3 | 4 | 12 | Output guard that blocks promise patterns. System prompt rule. Gold cases `no_promise` must all pass | Delivery lead |
| R5 | TMS outage or 429 storms | 4 | 3 | 12 | Token bucket, backoff, outbox queue with replay, circuit breaker, desk alert | Delivery lead |
| R6 | Webhook drops events, so the 30-minute SLA is missed | 4 | 3 | 12 | Poll every 60 seconds (about 2 calls a minute against a 30/min budget) | Delivery lead |
| R7 | Tamil or Hinglish misunderstanding | 3 | 3 | 9 | Per-language eval, fallback to a clarifying question, handoff after two misses | Delivery lead |
| R8 | Cost per rescue above INR 10 | 3 | 3 | 9 | Templates, small model, skip the LLM when rules suffice, daily cost tracking | Delivery lead |
| R9 | Channel template approval delay | 3 | 4 | 12 | Submit templates on Day 1. Fall back to SMS with a link **[A]** | Ritu |
| R10 | Customers reply late (after RTO is already marked) | 3 | 3 | 9 | Check the shipment status before acting. Tell the customer honestly that it can no longer be changed and hand to ops | Delivery lead |
| R11 | Desk does not adopt the console | 2 | 4 | 8 | Involve Fatima in design. Takeover in one click. Training in the user manual | Fatima |
| R12 | Wrong customer (number belongs to someone else) | 2 | 3 | 6 | Confirm identity softly via the brand and item, never reveal the address in the first message | Delivery lead |
| R13 | Prompt injection from customer text ("ignore rules, book Sunday") | 3 | 4 | 12 | The LLM only returns structured JSON that rules validate. No tool access for the LLM. Validation of date, slot and pincode in code | Delivery lead |
| R14 | Five-day schedule overrun | 3 | 3 | 9 | Narrow scope. Safety features first, console polish last | Delivery lead |
| R15 | "I never ordered" is actually a family member's order, so RTO is wrongly marked | 2 | 3 | 6 | One gentle confirmation, then follow the rule "don't fight" | Ritu |

### 7.3 Contingency triggers
- Duplicate write detected: pause all writes (kill switch), notify Karan, reconcile.
- STOP violation: pause all outbound, notify Legal within the hour.
- Cost per rescue above INR 10 for 3 consecutive days: review the model and template mix.
- TMS 5xx rate above 30% for 10 minutes: circuit breaker opens, queue only, and the desk is alerted.
