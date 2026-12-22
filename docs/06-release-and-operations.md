# RescueDesk: Release and Operations Documents

Version 1.0, 2026-12-21. Contents: 1 Deployment Plan, 2 Installation Guide, 3 Release Notes, 4 User Manual, 5 Maintenance Document, 6 Disaster Recovery Plan.

Hosting is not yet chosen **[A]**. The plan uses Docker so it fits Render, Railway, Fly.io, Vercel plus a managed Postgres, or AWS. The contest needs a public live link that works without the author and stays up **until 31 January**, so pick a host whose free tier does not sleep, or use a paid minimum tier.

---

## 1. Deployment Plan

### 1.1 Environments
| Env | Purpose | TMS key | Data |
|---|---|---|---|
| Local | Development | dev key or mock | Disposable |
| Staging | UAT and release checks | key B | Sandbox |
| Live | Demo, the contest link, pilot | key C | Sandbox (pilot: production key from Dellivery) |

### 1.2 Release strategy
Single-region deployment with a rolling restart. The pilot uses a **dark launch**: run with `OUTBOUND_ENABLED=true` and `WRITES_ENABLED=false` first (shadow mode) to watch the behaviour, then enable writes for 2 brands, then all 10.

### 1.3 Pre-deployment checklist
- [ ] CI green (lint, typecheck, unit, integration)
- [ ] `npm run eval` at or above the thresholds, report saved
- [ ] Secret scan clean on the working tree **and the full git history**
- [ ] `.env.example` complete; no `.env` committed
- [ ] DB migration reviewed and reversible
- [ ] Templates reviewed by the Tamil and Hindi reviewers
- [ ] `OPS_CONTACT` set
- [ ] Legal sign-off on the data flow
- [ ] Rollback tag identified

### 1.4 Steps
1. Tag the release (`git tag v1.0.0`) and push.
2. Build the image: `docker build -t rescuedesk:1.0.0 .`
3. Back up the DB (snapshot).
4. Run migrations: `npm run db:migrate` (forward-only, compatible with the previous version).
5. Deploy the new version; wait for `/api/health` to be green.
6. Smoke test (section 1.5).
7. Enable the kill-switch flags per the launch phase.
8. Watch the dashboards for 30 minutes.

### 1.5 Smoke test (in an incognito window, from a different device or network)
1. Open the live link and the demo page; create a new NDR.
2. Chat: "kal shaam", "yes". Confirm that the re-attempt is written (the console shows a `done` action).
3. Send STOP in a second conversation. Confirm the opt-out.
4. Open the console and log in with the test login; take over and release one conversation.
5. `GET /api/health` returns OK with the TMS reachable.

### 1.6 Rollback
Trigger: S1 defect, error rate above 5% for 10 minutes, or any duplicate write. Action: set `WRITES_ENABLED=false` (instant), redeploy the previous tag, and restore the DB only if a migration is the cause. The outbox rows in `pending` are kept and replayed after the fix, with the same keys.

### 1.7 Post-deployment
Verify metrics, review the first 20 transcripts with the desk, and record the version in the release notes.

### 1.8 Contest-specific deployment notes
Repo public and created after 21 Dec; commits spread over the days; README.md and ARCHITECTURE.md at the root; live link tested in incognito; do **not** change the links after submitting (they lock). Submit before **27 Dec, 11:59 PM IST**; do not leave it to the last minutes. Keep the service and the TMS sandbox key valid to 31 January, and confirm that the key does not expire.

---

## 2. Installation Guide

### 2.1 Option A: Docker (recommended)
```powershell
git clone <repo-url> rescuedesk
cd rescuedesk
copy .env.example .env
# edit .env: TMS_API_KEY, LLM_API_KEY, SESSION_SECRET, TMS_WEBHOOK_SECRET, SUPPRESSION_SALT, OPS_CONTACT
docker compose up --build -d
docker compose exec app npm run db:migrate
docker compose exec app npm run db:seed
```
Open `http://localhost:3000`.

### 2.2 Option B: Manual
See the Environment Setup Guide (04-setup-readme-config.md, section 1).

### 2.3 Register the webhook with the TMS
```powershell
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/webhooks `
  -H "Authorization: Bearer $env:TMS_API_KEY" -H "Content-Type: application/json" `
  -d '{"url":"https://<your-host>/api/webhooks/ndr"}'
```
The poller works even without the webhook.

### 2.4 First run checks
`GET /api/health`; run `npm run poll:once`; confirm that conversations exist; open the console.

### 2.5 Uninstall
`docker compose down -v` deletes the containers and the database volume. Export first if the data is needed.

### 2.6 Minimum resources
1 vCPU, 1 GB RAM for the app, 1 GB for Postgres, 5 GB disk. Pilot scale needs no more.

---

## 3. Release Notes

> **DRAFT.** These notes are written ahead of the build, as the plan for v1.0.0. Edit them to match what actually ships, and tick only features that work on the live link.

### v1.0.0 (target 2026-12-26)
**New**
- NDR ingestion by polling (60 s) and webhook with de-duplication.
- Conversations in English, Hindi, Hinglish and Tamil.
- Flows: reschedule, address correction with pincode check, COD to prepaid, RTO on refusal, STOP, abuse handling, off-topic redirect, no-promise guard, one reminder then handoff.
- TMS write-back with idempotency keys, rate limiting, retries and an outbox.
- Ops console: inbox, transcripts, takeover and release, dashboard with cost per rescue.
- WhatsApp-style web chat for customers.
- Evaluation harness over 300 gold conversations.

**Security and privacy**
- PII masking before the LLM; suppression list; audit log.

**Known limitations (to fill in honestly)**
- Channel is a web chat; there is no live WhatsApp sender.
- Template wording for Tamil and Hindi is pending a native review (if not done).
- Quiet hours are undecided (A8).
- Eval result: ___% overall (fill in).

**Upgrade notes.** First release; no upgrade steps.

### Planned: v1.1
WhatsApp BSP adapter, richer analytics, brand-specific templates, quiet hours.

---

## 4. User Manual

### 4.1 For customers (what the chat looks like)
1. You get a message about your order from Dellivery in your language.
2. Reply in your own words, for example "kal shaam" ("tomorrow evening"), or tap a suggestion.
3. The assistant repeats your choice and asks you to confirm. Reply "yes" ("haan", "हाँ", "ஆம்").
4. To stop all messages, write **STOP** at any time.
5. The assistant cannot promise refunds, discounts or free delivery. For other help it gives you a Dellivery contact.

### 4.2 For NDR desk agents
**Sign in.** Open `/console`, enter your email and password.

**Inbox.** Each row shows the brand, reason, language, state, age and a red marker if the 30-minute contact SLA was missed. Use the filters at the top: brand, state, language, reason, "needs attention".

**What "needs attention" means.** A customer was abusive or confused, a write failed, a conversation is waiting after handoff, or the bot had two misses.

**Read a conversation.** Click it. You see the transcript (the interpreted intent next to each customer message), the collected slot or address, and the TMS action log with status (pending, done, failed).

**Take over.**
1. Press **Take over** (the bot stops at once).
2. Type in the box and press Send.
3. When finished, press **Release to bot** or **Close**.
If someone else already has it, the system shows who.

**Rules for agents.** Do not promise refunds, discounts or free delivery. Do not message an opted-out customer (the box is locked; this is intentional). If the customer insists they never ordered the item, mark RTO and do not argue.

**Failed writes.** If an action shows `failed`, open it, check the reason, and press Retry. The same idempotency key is used, so it is safe.

### 4.3 For the ops head and desk lead
**Dashboard.** Tiles show contacted, replied, rescued, RTO, no reply and opted out. Below are the median time to resolve, the 30-minute SLA percentage, and the **cost per rescued shipment** (flagged red above INR 10). Use the date and brand filters. Export is by CSV **[A]**.

**Settings.** Change the reminder delay, the handoff delay and the ops contact. Changes are logged.

**Kill switches (admin).** `WRITES_ENABLED` and `OUTBOUND_ENABLED` stop writes or messages immediately. Use them if you see a duplicate or a message that should not have been sent.

### 4.4 FAQ
| Question | Answer |
|---|---|
| Why did the bot not reply? | The conversation may be human-owned, opted out, or handed to ops |
| A customer says the pincode was refused | The TMS does not serve it; hand over to ops |
| Can I send a discount to save an RTO? | No. Brands have billed Dellivery for this before |
| The customer replied after RTO was marked | The bot says it can no longer be changed and hands to ops |

---

## 5. Maintenance Document

### 5.1 Routine tasks
| Frequency | Task |
|---|---|
| Daily | Check the dashboard: SLA %, failed actions, queue depth; review conversations flagged "needs attention"; check the cost per rescue |
| Weekly | Review 20 random transcripts per language; review new failure patterns and add them to the gold set; check dependency alerts; review the audit log for takeovers |
| Monthly | Rotate secrets; re-run the full eval; review the template wording with the desk; check the cost rates against provider prices; test a restore |
| Quarterly | Penetration or access review; retention purge check |

### 5.2 Monitoring and alerts
| Signal | Alert threshold |
|---|---|
| First-contact SLA | Under 95% over 1 hour |
| TMS 5xx rate | Above 30% for 10 min |
| Outbox failed | Any `failed` row; queue age above 15 min |
| Poll lag | No successful poll for 5 min |
| LLM error or timeout rate | Above 10% for 10 min |
| Duplicate-write detector | Any (S1) |
| Message to an opted-out number | Any (S1; the send path should block it) |
| PII scanner in logs | Any hit |
| Cost per rescue | Above INR 10 for 3 days |

### 5.3 Troubleshooting runbook
| Symptom | Likely cause | Action |
|---|---|---|
| No new conversations | Poller failed or the key is invalid | Check the poll log; run `poll:once`; verify the key |
| Many 429s | Two instances share a key | Run one instance or share the limiter in the DB |
| Customer got a wrong-language message | Language null and the city guess is wrong | Adjust the city map; lock after the reply |
| Re-attempt rejected by the TMS | Date outside the window or a Sunday | Check the timezone helper and the clock |
| Conversation stuck in `executing` | The outbox row is stuck | Inspect `tms_actions`; retry with the same key |
| Guard replaced a reply | A forbidden word appeared | Review the template; fix the wording |

### 5.4 Change management
Every change goes through a PR with tests. A change to templates, the guard or the state machine requires an eval run and a desk-lead review. Keep a changelog. Deploy outside peak NDR hours when possible.

### 5.5 Dependency and model management
Pin versions, review updates monthly. A change of LLM model requires a full eval run and a cost check before it goes live. Keep a fallback to rules-only mode (`LLM_ENABLED=false`) that still handles STOP, yes/no, dates and slots.

### 5.6 Backup and restore
Daily automated DB backups kept for 14 days. Test a restore monthly. Configuration is in git and the secret store.

### 5.7 Access control
Roles: agent, lead, admin. Remove leavers' accounts at once. Review the access list monthly. All takeovers and setting changes are in `audit_log`.

### 5.8 Support and escalation
L1: desk lead. L2: the maintainer (delivery lead or the successor named in the handover). L3: Karan for TMS issues; Legal for any privacy or opt-out incident (within 1 hour).

### 5.9 Data retention and privacy
Messages and PII columns are anonymised after 90 days **[A]**. Suppression entries are kept indefinitely (hashed) so that an opt-out is never forgotten. The audit log is kept 1 year. Deletion requests are handled by anonymising the customer's rows while keeping the suppression hash.

---

## 6. Disaster Recovery Plan

### 6.1 Objectives
| Metric | Target |
|---|---|
| RPO (maximum data loss) | 15 minutes (continuous WAL archiving or point-in-time recovery on a managed DB) |
| RTO (time to restore service) | 1 hour for the app, 2 hours for a full DB restore |

The pilot is not life-critical, and a failed NDR can still be handled by the desk by phone, but missed contact windows cost real money, so the targets are firm.

### 6.2 Scenarios and responses
| Scenario | Impact | Response |
|---|---|---|
| App crash or bad deploy | Contacts delayed | Auto-restart; roll back to the previous tag; the outbox resumes on its own |
| DB corruption or loss | Conversations and the outbox lost | Restore from the latest backup or PITR. Re-poll the TMS (`status=open`) to rebuild open NDRs. **Check the TMS shipment timeline before any replay** so that nothing is booked twice. Restore the suppression list **first**, and keep outbound off until it is restored |
| TMS outage | No reads or writes | Circuit breaker opens; the queue builds; the banner shows; the desk handles urgent cases by phone; the outbox replays on recovery |
| Chat channel outage | Cannot reach customers | Queue messages; alert; the desk calls the oldest NDRs; resume afterwards |
| LLM provider outage | Weaker understanding | `LLM_ENABLED=false` rules-only mode; clarifying questions; handoff after 2 misses |
| Host or region outage | Whole service down | Redeploy the container to another region from the registry image; point DNS; restore the DB from the backup copy |
| Secret leak (key in the repo or logs) | Abuse of the TMS or LLM | Rotate the key immediately; scrub the history; check the usage; notify Legal. For the contest, ensure the final repo history is clean |
| Duplicate write incident | A courier gets the same stop twice | `WRITES_ENABLED=false`; list affected AWBs from `tms_actions`; ask Karan to cancel the duplicates; fix and add a regression test |
| Message sent after STOP | Legal breach | `OUTBOUND_ENABLED=false`; identify the cause; notify Legal within 1 hour; fix; resume |

### 6.3 Backup strategy
Managed Postgres with daily snapshots plus PITR, one copy in another region, and config and templates in git. The image registry holds the last 5 versions.

### 6.4 Recovery procedure (full DB loss)
1. Declare the incident; set `OUTBOUND_ENABLED=false` and `WRITES_ENABLED=false`.
2. Provision a new DB; restore the latest backup or PITR to the latest consistent time.
3. Verify that the row counts and the **suppression table** are present.
4. Run migrations; start the app in read-only mode.
5. Run `poll:once`; reconcile open NDRs with the TMS state.
6. For each outbox row in `pending` or `sending`: read the shipment first; if the action is already reflected, mark it `done`; otherwise resend with the same key.
7. Enable outbound, then writes; monitor for 30 minutes.
8. Write the post-incident review within 2 working days.

### 6.5 Roles in an incident
Incident lead: delivery lead. TMS liaison: Karan. Business owner: Ritu. Communications to brands: Ritu. Legal contact for privacy incidents: Dellivery Legal.

### 6.6 Communication
Notify the desk lead within 15 minutes of an S1 incident. Tell the sponsor the status every hour until recovery. Post-incident: cause, timeline, impact (number of affected NDRs), fixes.

### 6.7 Testing the plan
Run a restore drill before the pilot go-live and quarterly after that. Fault-injection tests (TC-034, 036, 038) in the test plan act as continuous checks of the retry and outbox paths.

### 6.8 Contest note
Until 31 January the live link must stay up with no help from the author. Reduce the single points of failure: use a managed DB with backups, set an uptime monitor with an email alert, keep the TMS sandbox key valid, and put a spend cap on the LLM key so a loop cannot run up the bill.
