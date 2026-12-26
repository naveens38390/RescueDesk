# Discovery note: Dellivery NDR rescue pilot

Written 22 Dec 2026, from the client brief, the kick-off call and the sandbox. Nothing here is a measured result yet; targets are the client's.

## 1. Users
| Who | What they need |
|---|---|
| **Customers** (COD buyers, many in Hinglish, Hindi script or Tamil) | A short chat in their language that fixes the delivery without a phone call. Some are angry or abusive; some never ordered. |
| **NDR desk agents** (40 people, Gurugram; lead: Fatima) | See every conversation, jump in, hand back. Today they call from a spreadsheet and reach about 35%. |
| **Ops head** (Ritu) | How many were rescued, how fast, and what a rescue costs (she needs a story for finance above INR 10). |
| **Brands** | Fewer RTOs. They are touchy about promises (a past 10% discount was billed back to Dellivery). |
| **Courier and TMS team** (Karan) | Never a double-booked re-attempt: couriers are penalised. |

## 2. Today's process
About 18% of COD shipments fail the first attempt. Agents call customers from a spreadsheet, often after the courier has already marked the parcel for return. Each RTO costs the brand INR 150-200. RTO rate on pilot brands is 31%.

## 3. Success metrics
**Client's 4-week targets:** RTO rate 31% to under 24%; re-attempt success above 70%; median time to resolve under 2 hours.
**What this build measures (console dashboard):** contacted, replied, rescued (a re-attempt, address fix or prepaid switch written to the TMS), RTO, opted out, handed to desk; median minutes to resolve; share of first contacts inside 30 minutes; cost per rescue (channel plus AI calls); each split by brand and language.
**Not measurable in this pilot:** the real RTO rate and re-attempt *delivery* success, because they depend on the courier's next run. A proxy to track is "re-attempt booked and not later cancelled".

## 4. Scope
**In scope**
- Poll the TMS NDR feed every 60 s (webhook accepted as a hint only), one conversation per NDR, first message within 30 minutes, oldest first.
- Chat in English, Hindi, Hinglish and Tamil. Outcomes: new slot, corrected address (house number, landmark, pincode checked against the TMS), switch to prepaid, RTO on refusal.
- Every outcome confirmed with the customer before a write; every write carries an Idempotency-Key and goes through one shared rate limiter with retries.
- One reminder, then the desk. Polite close on abuse. STOP opts out permanently.
- Ops console: live list and filters, transcript, per-shipment timeline, takeover and release, metrics.
- Optional AI fallback for unreadable messages (off by default; masked text; cannot write).
**Non-scope**
- Real WhatsApp or SMS delivery (a web chat stands in).
- Voice calls, refunds, discounts, free delivery, any commercial promise.
- Courier-side changes; payment links (the TMS sends them).
- Multi-tenant brand self-service (brand settings are a config file).
- Load beyond the 30 requests per minute the sandbox allows.

## 5. Key trade-offs
- **Rules first, AI last.** STOP, dates, slots and pincodes are rule-based so they are fast, testable and never depend on a model. The AI only routes messages the rules cannot read.
- **Confirm before write.** Costs one extra customer turn, prevents a wrong or duplicate courier booking.
- **The poller is the source of truth.** The webhook drops events (per the TMS team), so it is only a hint.
- **TMS is the memory.** Before first contact the app asks the TMS whether the customer already opted out or the NDR is already resolved, so a restart never re-messages anyone.

## 6. Risks
| Risk | Mitigation |
|---|---|
| Duplicate re-attempt after a retried write | Persisted idempotency key reused on every retry; check the shipment first |
| TMS rate limit (30/min) and random 500s | Shared token bucket, backoff with jitter, honour Retry-After, outbox with replay |
| Promise of money or discount slips into a reply | Output guard blocks refund/discount/free-delivery wording in all four languages |
| Customer data reaches a third-party AI | Masking function is the only path to the model; tested on the real request body |
| Message after STOP | Suppression list checked in the single send path, plus the TMS opt-out flag |
| Wrong Hindi or Tamil wording | Review checklist for a native speaker (not yet done) |
| Rules over-fit to the 300 sample conversations | Separate set of unseen phrasings; fallback is a clarifying question then the desk |
| Free hosting resets local data | TMS check before first contact; documented limitation |

## 7. Week-1 rollout measurements
First-contact time against the 30-minute target; reply rate by language; share of conversations that reach a confirmed outcome versus the desk; re-attempt bookings later cancelled or failed; wrong-reschedule incidents (target zero); opt-out rate; messages per resolution; cost per rescue.
