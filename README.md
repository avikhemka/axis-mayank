# Axis Accounts

Accounts, credit, stock and approvals for Axis Industry: customers, sales orders and invoices, payments, returns and credit notes, expenses, inventory by branch, receivables ageing, CSV exports, team chat with an optional `@axis` AI assistant, and Admin-controlled team access.

```
browser ──► frontend (Next.js 16, :3000) ──/api/*──► backend (FastAPI, :8000) ──► mongo (MongoDB 8, replica set)
```

Only the frontend port is published. The Next.js server forwards `/api/*` to the backend over the internal Docker network, so the browser talks to a single origin and the session cookie stays first-party. MongoDB is never exposed.

## Frontend UI

The frontend uses [shadcn/ui](https://ui.shadcn.com) (Radix base, Nova preset) on Tailwind CSS v4. There is no hand-written component CSS: every control is a shadcn component from `components/ui/`, and screens are built from those plus the few compositions in `components/app-ui.tsx`.

- Theme tokens (colors, radius, fonts) live in `frontend/app/globals.css`. The app adds two tokens to the shadcn defaults, `--success` and `--warning`, used by the `success` and `warning` Badge variants for Approved and Pending.
- Light and dark mode follow the system setting (`next-themes`).
- Fonts come from the `geist` npm package, so builds don't need internet access to Google Fonts.
- To add a component, run this in `frontend/`:

```bash
npx shadcn@latest add <component>
```

## Run it

```bash
cp .env.example .env
```

Edit `.env` and set `JWT_SECRET` (for example from `openssl rand -hex 32`). On a server others can reach, also set `SETUP_CODE`. Then:

```bash
docker compose up -d --build
```

Open http://localhost:3000. On a new installation the page asks you to **create the Admin account**. The first account is the Admin, and that screen never appears again. After that, people either choose **Request access** on the sign-in page and wait for approval, or the Admin creates their account under **Team access**.

To turn on the `@axis` chat assistant, the Admin opens **Settings**, picks a provider, enters an API key, loads and picks a model, and saves.

### Environment

| Variable | Required | Purpose |
|---|---|---|
| `JWT_SECRET` | yes | Signs session cookies and encrypts the stored assistant API key. The backend won't start without a value of at least 16 characters. Changing it signs everyone out, and the assistant key has to be entered again. |
| `SETUP_CODE` | recommended | If set, creating the first (Admin) account also asks for this code. |
| `COOKIE_SECURE` | no | Forces Secure cookies. Not needed when your HTTPS proxy sends `X-Forwarded-Proto`. |
| `APP_PORT` | no | Host port for the web app (default 3000). |

## Accounts

- **First run:** the first account created becomes the only Admin. A unique database index makes this race-free.
- **Adding people:** they request access themselves (pending until approved), or the Admin creates the account and gets a one-time password to hand over. People with a one-time password must choose their own before they can see anything.
- **Forgotten passwords:** the Admin uses **Reset password** on Team access. This gives a new one-time password and signs that person out everywhere.
- **If the Admin is locked out:**

```bash
docker compose exec backend python -m app.cli reset-password <admin-username>
```

  `python -m app.cli list-users` shows every account.
- **Sign-in throttling:** 10 wrong passwords for a username lock it for 15 minutes. An Admin password reset clears the lock.

## Chat assistant providers

| Provider | Notes |
|---|---|
| Anthropic | Claude models via the Anthropic SDK. |
| OpenRouter | One key for hundreds of models from many vendors. |
| OpenAI | GPT models. |
| Other (OpenAI-compatible) | Any `/v1/chat/completions` API: Groq, Together, Mistral, DeepSeek, Gemini's OpenAI endpoint, or a self-hosted Ollama, vLLM or LM Studio (for example `http://host.docker.internal:11434/v1`). |

The API key is stored encrypted in MongoDB and is never sent back to the browser; Settings shows only its last 4 characters. Each `@axis` question sends the provider a text summary of customers, balances, stock and expense totals.

## Roles

| | Accountant | Head of Accounts | Admin |
|---|---|---|---|
| Customers, sales orders, payments, returns, expense requests | ✓ | ✓ | ✓ |
| Products and stock | request only | direct | direct |
| Approve orders, returns, inventory changes | | ✓ | ✓ |
| CSV exports and customer statements | | ✓ | ✓ |
| Approve expenses, manage branches, team access, read all DMs | | | ✓ |
| Change an existing customer's credit limit or terms | | ✓ | ✓ |
| Settings (chat assistant provider) | | | ✓ |

Every rule is enforced by the API; the UI only hides what you can't do.

## Project layout

```
backend/
  app/main.py            startup: indexes, counters, Admin seed
  app/auth.py            bcrypt passwords, JWT cookie sessions, role guards
  app/ledger.py          stored order balances (paid / credited / outstanding / due), credit checks
  app/assistant_context.py  compact, cached data summary for the @axis assistant
  app/assistant.py       provider settings (encrypted key) and Anthropic / OpenAI-compatible calls
  app/cli.py             reset-password, list-users
  app/routers/           auth + first-run setup, views (paginated reads), exports (CSV), master data, sales, people (expenses, team, chat, assistant, settings)
  tests/smoke.py         end-to-end API test (stdlib only)
  tests/test_ledger.py   randomized consistency test: stored balances and stock vs. a from-scratch recount
frontend/
  app/(app)/             one page per section; app/login for sign-in, first-run setup and access requests
  app/api/[...path]/     runtime proxy to the backend (reads BACKEND_URL)
  components/ui/         shadcn/ui components (generated by the shadcn CLI; components.json)
  components/app-ui.tsx  app building blocks composed from them: Section, Stat, FormDialog, SelectField…
  components/            app state and polling, forms, approval buttons, shell and navigation
  lib/api.ts             fetch helpers; components/store.tsx holds me/lookups/summary, version polling and useApi()
docker-compose.yml
```

## Local development without Docker

```bash
docker run -d --name axis-mongo -p 27017:27017 mongo:8.0 --replSet rs0 --bind_ip_all
```

```bash
docker exec axis-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"
```

```bash
cd backend && pip install -r requirements.txt && JWT_SECRET=$(openssl rand -hex 32) uvicorn app.main:app --reload
```

```bash
cd frontend && npm install && npm run dev
```

The API docs are at http://localhost:8000/api/docs.

To run the smoke test against a throwaway database (it creates data). On an empty database it creates the Admin through first-run setup with these credentials:

```bash
API=http://localhost:3000 ADMIN_USERNAME=admin ADMIN_PASSWORD=... SETUP_CODE=... python backend/tests/smoke.py
```

## How data stays fast

Each order stores its own `paid`, `credited`, `outstanding`, `refund` and `dueAt`, updated in the same transaction as every payment, return or reversal. Balances, credit checks and ageing are therefore indexed lookups, whatever the history size. Existing orders are filled in once, automatically, at startup.

Each page asks the API only for what it shows: lists are paginated and searched on the server, and the dashboard and reports get ready-made totals. Responses are gzipped. Open tabs poll a tiny `GET /api/version` every 5 seconds (only while visible, never overlapping) and reload the page's data only when something changed.

Measured on three years of data (2,000 customers, 50,000 orders, 55,000 payments, 120,000 stock movements):

| | Before | After |
|---|---|---|
| Data per tab, per refresh | 36.8 MB every 5 s | ~0.1 KB version check; a page's data (2–40 KB gzipped) only when something changed |
| Sign-in to dashboard | 34 s, with a 23 s freeze | 0.8 s, no freezes |
| Customers / Orders / Reports / Inventory pages | Customers froze the tab | 70–100 ms each |
| Browser memory | 145 MB and climbing | ~11 MB |
| One full refresh, 15 users at once | up to 46 s each | under 0.4 s each |
| Payment for an 8,000-order customer | 6.5 s | 15 ms |
| `@axis` assistant context | 199 s, stock section cut off | ~0.3 s (cached 60 s), complete |
| Migrating old orders at first startup | n/a | ~2.5 s for 50,000 orders, once |

## Correcting mistakes

Nothing is ever deleted. Undoing something marks the record with who did it, when and why, and moves stock back where needed, so the history stays complete for audit. Reversed records show as **Voided** or **Cancelled** with the reason.

| Mistake | Fix | Who | Where |
|---|---|---|---|
| Pending order, expense, return or stock change | Reject it, with a note | Whoever approves that kind | Approvals |
| Payment recorded wrongly, bounced cheque, refund | **Void** the payment; the invoice balance goes back up | Head of Accounts, Admin | Order details (click the order number) |
| Order approved by mistake or called off | **Cancel order**; the invoice is withdrawn, unsold goods can go back in stock | Head of Accounts, Admin | Order details |
| Credit note approved by mistake | **Cancel credit note**; the invoice goes back up, restocked goods leave stock again | Head of Accounts, Admin | Credit note details |
| Expense approved by mistake | **Reverse expense**; it drops out of spend totals | Admin | Expense details |
| Wrong stock count | Set the right quantity (logged as a manual change) | Head of Accounts, Admin; Accountants by request | Inventory |
| Wrong customer or product details | Edit them | Everyone (credit terms: Head of Accounts, Admin) | Customer / Inventory |

An order with payments can't be cancelled until they're voided, so money is never silently lost. An order with a return waiting for approval can't be cancelled until the return is decided.

## Changes from the single-file version

- **Sign-in:** the original used Claude accounts. This version has its own accounts, with bcrypt-hashed passwords and an httpOnly session cookie. The first account becomes the Admin; everyone else requests access or is added by the Admin. Removing someone's access signs them out at once.
- **Approvals are atomic.** Approving an order checks stock, deducts it, writes the stock log, issues the invoice and links the branch in one MongoDB transaction. The old "Stock not applied" / "Apply stock" recovery state is gone because a half-applied approval can no longer happen. The same goes for returns and inventory change requests. That is why MongoDB runs as a single-node replica set.
- **Numbering** (`AX-`, `SO-`, `EX-`, `CN-`) comes from atomic counters, so two people saving at once can't get the same number.
- **Live updates** are polled (every 5 s for data, 3 s in chat, paused when the tab is hidden) instead of pushed.
- **The Claude page-permission layer** (view-only Viewers, a Head of Accounts also needing Editor access) has no equivalent. The role alone decides.
- **The assistant** runs on the server with whichever provider and model the Admin picks in Settings, rather than on each user's Claude account.
- **Mistakes can be undone** (see Correcting mistakes). The original had no way to void a payment or cancel an approved order, credit note or expense.
- **Credit limits and terms** on existing customers can only be changed by the Head of Accounts or the Admin. In the original, any accountant could raise a limit and then get past the credit check.

## Production notes

- Set `SETUP_CODE` before the first start on any server others can reach. Otherwise whoever opens the site first becomes Admin.

- Put a TLS-terminating reverse proxy (Caddy, nginx, Traefik) in front of port 3000 and set `COOKIE_SECURE=true`.
- Back up the `mongo-data` volume (`mongodump` inside the `mongo` container works well).
- MongoDB runs without authentication and is reachable only from the internal Compose network. If you expose it or run it elsewhere, enable auth and a keyfile for the replica set.
- The API docs at `/api/docs` are public (they describe the API, not your data). Remove `docs_url` in `backend/app/main.py` if you'd rather hide them.

## Known limitations

- Amounts are stored as numbers rounded to 2 decimals. Balances are rounded to the paisa, so they won't drift, but this isn't a double-entry ledger.
