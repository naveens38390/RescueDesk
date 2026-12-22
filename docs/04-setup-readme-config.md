# RescueDesk: Environment Setup, README and Configuration

Version 1.0, 2026-12-21. Stack assumptions follow the Design Documents: Node 20, TypeScript, Fastify, PostgreSQL, React (Vite), Docker.

---

## 1. Environment Setup Guide

### 1.1 Prerequisites
| Tool | Version | Check |
|---|---|---|
| Node.js | 20 LTS or newer | `node -v` |
| npm | 10+ | `npm -v` |
| Git | 2.40+ | `git --version` |
| Docker Desktop (optional but recommended) | 24+ | `docker -v` |
| PostgreSQL | 15+ (or use Docker) | `psql --version` |
| gitleaks (recommended) | any | `gitleaks version` |

On Windows use PowerShell or Git Bash. Paths below use forward slashes.

### 1.2 Get the code
```powershell
git clone <your-public-repo-url> rescuedesk
cd rescuedesk
```

### 1.3 Create a TMS sandbox key
```powershell
curl -s -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H "Content-Type: application/json" -d '{"name":"rescuedesk-dev"}'
```
Copy the returned key into `.env` as `TMS_API_KEY`. Each key gets its own copy of the 2,000 NDR events with its own AWB and NDR id prefix. Create **separate keys** for dev, test and the live demo so that tests never consume the demo data.

### 1.4 Start the database
```powershell
docker compose up -d db
```

### 1.5 Configure
```powershell
copy .env.example .env
```
Edit `.env` (see the configuration reference in section 3).

### 1.6 Install, migrate, seed, run
```powershell
npm install
npm run db:migrate
npm run db:seed        # creates the demo users (see README, test logins)
npm run dev            # API on :3000, web on :5173
```

### 1.7 Verify
| Check | Command or action | Expected |
|---|---|---|
| Health | `curl http://localhost:3000/api/health` | `{"ok":true,"tms":"reachable"}` |
| Poll | `npm run poll:once` | Count of NDRs ingested; re-running adds 0 |
| Chat | Open `http://localhost:5173/demo`, pick an NDR | First bot message appears |
| Console | Open `http://localhost:5173/console`, log in | The conversation is listed |
| Tests | `npm test` | All green |
| Eval | `npm run eval` | Prints per-language and per-action accuracy |

### 1.8 Troubleshooting
| Symptom | Cause | Fix |
|---|---|---|
| `429` in the logs | Shared limiter budget exceeded by two running instances | Run one instance per key |
| `ECONNREFUSED 5432` | DB not up | `docker compose ps`, then restart |
| Devanagari or Tamil shows as boxes | Missing font | Make sure the Noto Sans fonts are loaded in `index.html` |
| Poller finds 0 NDRs | Key created but everything is closed, or wrong key | Check `status=open`, check the key |
| Webhook never fires locally | The TMS cannot reach localhost | Use a tunnel or rely on polling (which is the source of truth anyway) |

---

## 2. README (template for the repository root)

The contest requires: setup, `.env.example`, test logins, feature status and an AI usage log. Fill the bracketed parts honestly from what is actually built and working on the live link.

````markdown
# RescueDesk: Dellivery NDR Rescue on WhatsApp-style chat

**Live link:** [URL]   **Console:** [URL]/console   **Repo:** [URL]

RescueDesk contacts customers within 30 minutes of a failed COD delivery, in English,
Hindi, Hinglish or Tamil, fixes the problem (new slot, corrected address, prepaid,
RTO on refusal) and writes the result back to the TMS. The ops desk sees every
conversation and can take over.

## What I built, in 3 lines
1. Poller + webhook ingest NDRs, one conversation per NDR, first message inside 30 minutes.
2. A deterministic state machine uses rules first and an LLM only to parse masked text; every TMS write is idempotent, rate-limited and queued in an outbox.
3. A web chat for customers and an ops console with takeover, metrics and cost per rescue.

## Quick start
See "Environment Setup" below, or run: `docker compose up --build`.

## Environment
Copy `.env.example` to `.env`. Variables are documented in `docs/configuration.md`.
No secrets are committed.

## Test logins
| Role | Email | Password |
|---|---|---|
| Agent | agent@example.test | [seeded password] |
| Lead | lead@example.test | [seeded password] |
(Demo-only accounts, created by `npm run db:seed`.)

## Try it
1. Open `/demo`, click "New NDR" (creates a sandbox NDR).
2. Chat as the customer, for example: `Main ghar pe nahi tha, parso subah theek hai`, then `Haan sahi hai`.
3. Open `/console` and watch the conversation and the TMS write.

## Feature status
| Feature | Status |
|---|---|
| NDR ingest (poll) | [Done / Partial / Not done] |
| NDR ingest (webhook) | [ ] |
| Re-attempt flow | [ ] |
| Address flow with pincode check | [ ] |
| Prepaid flow | [ ] |
| RTO on refusal | [ ] |
| STOP / opt-out | [ ] |
| Abuse, off-topic, no-promise handling | [ ] |
| One reminder, then handoff | [ ] |
| Idempotent writes, rate limit, retries | [ ] |
| Ops console, takeover | [ ] |
| Metrics and cost per rescue | [ ] |
| Eval result on 300 gold conversations | [x]% overall (see `npm run eval`) |

## Architecture
See `ARCHITECTURE.md`.

## Tests and evaluation
`npm test`, `npm run eval`. Latest eval report: `docs/eval-report.md`.

## Privacy and safety
No phone numbers or addresses go to the LLM. STOP is permanent. The bot never promises refunds, discounts or free delivery.

## AI usage log
| Date | Tool | What I used it for | What I verified or changed |
|---|---|---|---|
| [date] | [Claude Code] | [e.g. drafted the documentation set] | [what I reviewed] |

## Known limitations
[List honestly.]
````

### ARCHITECTURE.md outline (required by the contest)
1. Diagram (use the Mermaid diagrams in the Design Documents, section 7).
2. Data model (database design, section 4).
3. Flows (ingest, conversation, write-back, takeover).
4. Trade-offs (design decisions table, section 1.2).
5. Safety and privacy controls (masking, guard, suppression, idempotency).
6. Failure modes and how they are handled.
7. What I would do next.

---

## 3. Configuration Documentation

### 3.1 Environment variables (`.env.example`)
```dotenv
# --- Server ---
NODE_ENV=development
PORT=3000
PUBLIC_BASE_URL=http://localhost:3000
SESSION_SECRET=change-me-long-random

# --- Database ---
DATABASE_URL=postgres://rescuedesk:rescuedesk@localhost:5432/rescuedesk

# --- TMS ---
TMS_BASE_URL=https://d2fx6o52qv8n2b.cloudfront.net
TMS_API_KEY=
TMS_RATE_LIMIT_PER_MIN=30
TMS_WRITE_RESERVE=10
TMS_MAX_RETRIES=5
TMS_WEBHOOK_SECRET=change-me

# --- Polling ---
POLL_INTERVAL_SEC=60
POLL_PAGE_SIZE=50

# --- Conversation timing ---
FIRST_CONTACT_SLA_MIN=30
REMINDER_DELAY_MIN=60
HANDOFF_DELAY_MIN=120
MAX_REMINDERS=1
MAX_MISSES=2

# --- Business rules ---
REATTEMPT_MAX_DAYS_AHEAD=3
REATTEMPT_BLOCKED_WEEKDAYS=0
TIMEZONE=Asia/Kolkata
OPS_CONTACT=
BRAND_DISPLAY_FROM_NDR=true

# --- LLM ---
LLM_PROVIDER=anthropic
LLM_API_KEY=
LLM_MODEL=
LLM_MAX_TOKENS=300
LLM_TIMEOUT_MS=6000
LLM_ENABLED=true

# --- Channel ---
CHANNEL=webchat
# CHANNEL_API_TOKEN=   (for a WhatsApp/Telegram/Twilio adapter)

# --- Safety switches ---
WRITES_ENABLED=true
OUTBOUND_ENABLED=true
PII_SCAN_ON_LLM_PAYLOAD=true
SUPPRESSION_SALT=change-me

# --- Cost model (INR, replace with real rates) ---
COST_PER_CONVERSATION_CHANNEL=
COST_PER_1K_TOKENS_IN=
COST_PER_1K_TOKENS_OUT=

# --- Logging ---
LOG_LEVEL=info
```
`LLM_MODEL` and the cost rates are left blank on purpose. Take them from your provider's current price list rather than from this document.

### 3.2 Tunable settings (stored in the `settings` table and editable in the console)
| Key | Default | Meaning |
|---|---|---|
| reminder_delay_min | 60 | Minutes of silence before the single reminder |
| handoff_delay_min | 120 | Minutes after the reminder before the handoff |
| ops_contact | (blank) | Shown to angry or confused customers |
| quiet_hours | off | Pending decision A8 |
| templates_version | 1 | Reply template set |

### 3.3 Configuration rules
1. Secrets (`TMS_API_KEY`, `LLM_API_KEY`, `SESSION_SECRET`, `TMS_WEBHOOK_SECRET`, `SUPPRESSION_SALT`) come only from the environment or the host secret store.
2. Different values per environment. Never reuse the demo key for tests.
3. A config change that affects customers (delays, templates) is recorded in `audit_log`.
4. `WRITES_ENABLED=false` runs the system read-only (a dry run): the engine behaves normally, but the outbox does not call the TMS. Use it for rehearsals.
5. Validate the config at startup with a schema, and fail fast with a clear message.
