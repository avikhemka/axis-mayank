# Axis Accounts

Accounts, credit, stock and approvals for **Axis Industry**, a multi-branch distribution business. One web app for the whole accounts team:

- **Customers** with credit limits, payment terms and statements.
- **Sales orders**, which become invoices on approval, deduct stock and track payments.
- **Returns and credit notes**, which reduce invoices and can restock goods.
- **Expenses** against the business, an employee or a customer.
- **Inventory** per branch, with a full stock history.
- **Approvals**, with separate rights for Accountants, the Head of Accounts and the Admin.
- **Reports:** receivables ageing and CSV exports.
- **Team chat**, direct messages to the Admin, and an optional `@axis` AI assistant that answers questions about the books.

Built with **Next.js 16** (React 19, shadcn/ui, Tailwind CSS v4), **FastAPI** (Python 3.13) and **MongoDB 8**, and deployed with **Docker Compose**.

---

## Contents

1. [Quick start](#quick-start)
2. [Architecture](#architecture)
3. [Configuration](#configuration)
4. [Accounts, roles and sign-in](#accounts-roles-and-sign-in)
5. [Using the app](#using-the-app)
6. [Correcting mistakes](#correcting-mistakes)
7. [The `@axis` chat assistant](#the-axis-chat-assistant)
8. [Deploying to a server](#deploying-to-a-server)
9. [Backups, restore and updates](#backups-restore-and-updates)
10. [Development](#development)
11. [Testing](#testing)
12. [Performance](#performance)
13. [API reference](#api-reference)
14. [Project layout](#project-layout)
15. [Troubleshooting](#troubleshooting)
16. [Known limitations](#known-limitations)

---

## Quick start

You need Docker with the Compose plugin (`docker compose version`).

```bash
git clone https://github.com/avikhemka/axis-mayank.git
```

```bash
cd axis-mayank
```

```bash
cp .env.example .env
```

Open `.env` and set `JWT_SECRET` to a long random value. You can generate one with:

```bash
openssl rand -hex 32
```

If anyone other than you can reach the machine, also set `SETUP_CODE` (see [Configuration](#configuration)). Then start everything:

```bash
docker compose up -d --build
```

Open **http://localhost:3000**. On a new installation, the page asks you to **create the Admin account**. The first account created is the Admin, and that screen never appears again.

Then, as the Admin:

1. **Branches:** add your branches.
2. **Inventory:** add products, then click a quantity to set opening stock.
3. **Customers:** create customers.
4. **Team access:** add your team, or approve people who requested access from the sign-in page.
5. **Settings:** optionally turn on the `@axis` assistant.

To stop the app, run `docker compose down`. Your data stays in the `mongo-data` Docker volume.

---

## Architecture

```
browser ──► frontend  (Next.js, port 3000, published)
                │  /api/*  forwarded at runtime
                ▼
            backend   (FastAPI + uvicorn, port 8000, internal only)
                │
                ▼
            mongo     (MongoDB 8, single-node replica set, internal only)
```

- **One published port.** Only the frontend is exposed. It serves the UI and forwards every `/api/*` request to the backend over the internal Docker network. The browser talks to a single origin, so the session cookie stays first-party and no CORS setup is needed.
- **Transactions.** MongoDB runs as a one-node replica set, which is what enables multi-document transactions. Approving an order checks stock, deducts it, writes the stock log and issues the invoice in one transaction: it all happens or none of it does. Compose initialises the replica set automatically in the Mongo healthcheck.
- **Stored balances.** Each order stores its own `paid`, `credited`, `outstanding`, `refund` and `dueAt`, updated in the same transaction as every payment, return or reversal. Balances, credit checks and ageing are indexed lookups, however much history there is.
- **Small, paged reads.** Each page asks the API only for what it shows. Lists are paginated and searched on the server, the dashboard and reports get ready-made totals, and responses are gzipped.
- **Live updates.** Open tabs check a tiny `GET /api/version` every 5 seconds, only while the tab is visible and never overlapping, and reload the page's data only when something changed. Chat checks for new messages every 3 seconds while it is open.

---

## Configuration

All settings live in `.env` next to `docker-compose.yml`. Start from `.env.example`, which documents each one. Never commit `.env`; it is in `.gitignore`.

| Variable | Default | Purpose |
|---|---|---|
| `JWT_SECRET` | none, **required** | Signs session cookies and encrypts the stored assistant API key. Must be at least 16 characters, or the backend refuses to start. Changing it signs everyone out, and the assistant key has to be entered again in Settings. |
| `SETUP_CODE` | empty | When set, creating the first (Admin) account also asks for this code. **Set it on any server others can reach**; otherwise whoever opens the site first becomes the Admin. |
| `APP_PORT` | `3000` | Host port the web app is published on. |
| `COOKIE_SECURE` | `false` | Forces the `Secure` flag on cookies. Usually unnecessary: cookies are marked Secure automatically when your HTTPS proxy sends `X-Forwarded-Proto: https`. |
| `JWT_TTL_HOURS` | `12` | How long a sign-in lasts. |
| `LOGIN_MAX_FAILURES` | `10` | Wrong passwords allowed per username in 15 minutes before it is locked for 15 minutes. |
| `MONGO_DB` | `axis` | Database name. |
| `COMPANY_NAME` | `Axis Industry` | Used in the assistant's instructions. |
| `CURRENCY_LABEL` | `Rs (Nepali rupees)` | Currency description given to the assistant. |

The assistant's provider, model and API key are **not** environment variables. The Admin sets them in the app under **Settings**, and the key is stored encrypted.

After changing `.env`, apply it with:

```bash
docker compose up -d
```

---

## Accounts, roles and sign-in

### How accounts are created

- **First run:** the first account created becomes the **Admin**. There is only ever one Admin; a unique database index makes this safe even if two people try at once.
- **Requesting access:** anyone can choose **Request access** on the sign-in page and pick a username, password and designation (Accountant or Head of Accounts). They see nothing until the Admin approves them under **Team access**, where the Admin can also change the role.
- **Admin-created accounts:** on **Team access → Add a team member**, the Admin gets a one-time password to hand over. The person must choose their own password the first time they sign in.

### Roles

| What | Accountant | Head of Accounts | Admin |
|---|:-:|:-:|:-:|
| Customers, sales orders, payments, returns, expense requests | ✓ | ✓ | ✓ |
| Change an existing customer's credit limit or terms | | ✓ | ✓ |
| Products and stock | request only | ✓ | ✓ |
| Approve sales orders, returns and inventory changes | | ✓ | ✓ |
| Void payments, cancel orders and credit notes | | ✓ | ✓ |
| CSV exports and customer statements | | ✓ | ✓ |
| Approve and reverse expenses | | | ✓ |
| Branches, team access, all direct messages, Settings | | | ✓ |

Every rule is enforced by the API; the UI only hides what you can't do.

### Passwords and security

- Passwords are hashed with bcrypt. Sessions are signed JWTs in an `httpOnly`, `SameSite=Lax` cookie.
- **Sign-in throttling:** after `LOGIN_MAX_FAILURES` wrong passwords for a username (default 10), that username is locked for 15 minutes.
- **Changing your password:** use the menu under your name, top right. Changing it signs you out on your other devices.
- **Forgotten passwords:** the Admin uses **Reset password** on Team access. This issues a one-time password, signs that person out everywhere, and clears any lock.
- **Removing access** on Team access signs the person out at once.
- **If the Admin is locked out**, run this on the server:

```bash
docker compose exec backend python -m app.cli reset-password <admin-username>
```

  It prints a one-time password. To see all accounts:

```bash
docker compose exec backend python -m app.cli list-users
```

---

## Using the app

| Section | What it's for |
|---|---|
| **Dashboard** | Credit outstanding, overdue, items awaiting you, this month's approved spend, invoices to collect next, and low stock. On a new install, a setup checklist. |
| **Customers** | Searchable, paged list with balances, overdue and next due date. Each customer has a profile, credit stats, expenditure, all orders and invoices, and a statement CSV. |
| **Sales orders** | Orders (filter by status) and the returns/credit notes tab. Click an order number for its lines, payments, credit notes and reversal actions. |
| **Expenses** | Expense requests (filter by status), plus totals by type and by customer. |
| **Inventory** | Stock matrix by product and branch (click a quantity to change it), stock history with who changed what and why, and pending inventory change requests. |
| **Branches** | Add and remove branches (Admin), with stock and customer counts. |
| **Reports** | Receivables ageing (not yet due, 1–30, 31–60, 61+ days late) and CSV exports of invoices, ageing, customers, expenses and stock. |
| **Approvals** | Everything waiting for a decision, grouped by kind, with credit-check warnings on orders. |
| **Team chat** | A channel for the whole team and a private line to the Admin. Mention `@axis` to ask the assistant. |
| **Team access** (Admin) | Approve requests, add people, change roles, reset passwords, remove access. |
| **Settings** (Admin) | The `@axis` assistant's provider, API key and model. |

### Typical flow

1. **An Accountant raises a sales order** for a customer and branch. The form shows stock at that branch and warns if the order would break the customer's credit limit or if they already have overdue invoices.
2. **The Head of Accounts or the Admin approves it** on Approvals. If the credit check flags it, they must confirm. Approval deducts stock at that branch and issues the invoice, due after the customer's credit terms.
3. **Payments are recorded** against the invoice from the customer's page, and can be partial.
4. **Returns** are raised from an approved order, with an option to restock. Once approved, the credit note reduces the invoice.
5. **Expenses** are raised by anyone and approved by the Admin.
6. **Accountants' product and stock changes** become requests that the Head of Accounts or the Admin approves.

Numbers are assigned automatically and never collide: customers `AX-1001…`, orders `SO-1001…`, expenses `EX-1001…`, credit notes `CN-1001…`.

---

## Correcting mistakes

Nothing is ever deleted. Undoing something marks the record with **who** did it, **when** and **why**, and moves stock back where needed, so the history stays complete for audit. Reversed records show as **Voided** or **Cancelled**, with the reason.

| Mistake | Fix | Who | Where |
|---|---|---|---|
| A pending order, expense, return or stock change is wrong | **Reject** it, with a note | Whoever approves that kind | Approvals |
| Payment recorded wrongly, bounced cheque, refund | **Void** the payment; the invoice balance goes back up | Head of Accounts, Admin | Order details (click the order number) |
| Order approved by mistake, or called off | **Cancel order**; the invoice is withdrawn and unsold goods can go back in stock | Head of Accounts, Admin | Order details |
| Credit note approved by mistake | **Cancel credit note**; the invoice goes back up and restocked goods leave stock again | Head of Accounts, Admin | Credit note details |
| Expense approved by mistake | **Reverse expense**; it drops out of spend totals | Admin | Expense details |
| Wrong stock count | Set the right quantity (logged as a manual change) | Head of Accounts, Admin; Accountants by request | Inventory |
| Wrong customer or product details | Edit them | Everyone (credit terms: Head of Accounts, Admin) | Customer page / Inventory |

Two safeguards apply:
- An order with payments can't be cancelled until they are voided, so money is never lost silently.
- An order with a return awaiting approval can't be cancelled until the return is decided.

---

## The `@axis` chat assistant

In **Team chat**, any message that mentions `@axis` is answered by an AI model using a summary of the books:
- receivables and overdue totals, with ageing;
- the customers who owe the most;
- low stock;
- expense totals;
- pending approval counts;
- full detail for any customer or product named in the question.

It can only read; it cannot change anything.

### Turning it on (Admin, under Settings)

1. Pick a **provider**:

   | Provider | Notes |
   |---|---|
   | Anthropic | Claude models, with a key from the Anthropic Console. |
   | OpenRouter | One key for hundreds of models from many vendors. |
   | OpenAI | GPT models. |
   | Other (OpenAI-compatible) | Any `/v1/chat/completions` API: Groq, Together, Mistral, DeepSeek, Gemini's OpenAI endpoint, or a self-hosted Ollama, vLLM or LM Studio. From inside Docker, a server on the host machine is usually at `http://host.docker.internal:<port>/v1`. |

2. Enter the **API key**. It is stored encrypted and never sent back to the browser; Settings shows only its last 4 characters.
3. Click **Load models**, search and pick one, or type a model ID.
4. Click **Test connection**, then **Save**.

**Privacy:** each question sends the chosen provider a text summary of customers, balances, stock and expenses. Choose a provider you are comfortable sharing that with, or a self-hosted model.

---

## Deploying to a server

1. Install Docker and the Compose plugin on the server, clone the repository, and create `.env` as in [Quick start](#quick-start). **Set `SETUP_CODE`.**
2. Put a TLS-terminating reverse proxy in front of port 3000. With [Caddy](https://caddyserver.com), the whole configuration can be:

   ```
   accounts.example.com {
       reverse_proxy localhost:3000
   }
   ```

   Caddy obtains HTTPS certificates automatically and sends `X-Forwarded-Proto`, so session cookies are marked Secure.
3. To keep port 3000 reachable only from the proxy, set `APP_PORT=127.0.0.1:3000` in `.env`.
4. Start the app with `docker compose up -d --build`, open the site, and create the Admin account with the setup code.

**Defaults to know:**
- MongoDB runs **without authentication**, and is reachable only from the internal Compose network. If you ever expose it, or run MongoDB elsewhere, enable authentication and a replica-set keyfile.
- The interactive API docs at `/api/docs` are reachable by anyone who can open the site. They describe the API, not your data. To hide them, remove `docs_url` and `openapi_url` in `backend/app/main.py`.
- All containers restart automatically (`restart: unless-stopped`).

---

## Backups, restore and updates

All data lives in the `mongo-data` Docker volume.

**Back up** to a compressed file on the host. Run this on a schedule, for example nightly with cron, and copy the files off the server:

```bash
docker compose exec -T mongo mongodump --archive --gzip --db axis > axis-backup-$(date +%F).gz
```

**Restore** a backup. This replaces the current data:

```bash
docker compose exec -T mongo mongorestore --archive --gzip --drop < axis-backup-YYYY-MM-DD.gz
```

**Update** to a new version of the code:

```bash
git pull
```

```bash
docker compose up -d --build
```

Database changes migrate automatically at startup. For example, orders from before stored balances existed are filled in once, which takes about 2.5 s per 50,000 orders.

---

## Development

### Run the services locally without Docker

You need Python 3.13, Node.js 22, and Docker for MongoDB.

Start MongoDB as a one-node replica set:

```bash
docker run -d --name axis-mongo -p 27017:27017 mongo:8.0 --replSet rs0 --bind_ip_all
```

```bash
docker exec axis-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"
```

Run the backend on port 8000. It reads `backend/.env` if present, or environment variables:

```bash
cd backend && pip install -r requirements.txt && JWT_SECRET=$(openssl rand -hex 32) uvicorn app.main:app --reload
```

Run the frontend on port 3000. It forwards `/api/*` to `BACKEND_URL`, which defaults to `http://localhost:8000`:

```bash
cd frontend && npm install && npm run dev
```

The interactive API docs are at http://localhost:8000/api/docs.

### Frontend UI conventions

- Every control is a [shadcn/ui](https://ui.shadcn.com) component (Radix base, Nova preset) from `frontend/components/ui/`. There is no hand-written component CSS.
- Screens are built from those components plus a few compositions in `frontend/components/app-ui.tsx`: `Section`, `Stat`, `FormDialog`, `SelectField`, `Combobox`, `Pager` and others.
- Theme tokens (colors, radius, fonts) are in `frontend/app/globals.css`. The app adds `--success` and `--warning` to the shadcn defaults, used by the Badge variants for Approved and Pending.
- Light and dark mode follow the system setting. Fonts come from the `geist` npm package, so builds don't need internet access to Google Fonts.
- Data comes from the `useApi(path)` hook in `components/store.tsx`. It refetches when the path changes or when the server's change version moves, and ignores stale responses.

To add a shadcn component, run this in `frontend/`:

```bash
npx shadcn@latest add <component>
```

### Checks

```bash
cd frontend && npx tsc --noEmit && npm run build
```

```bash
cd backend && python -m compileall -q app
```

---

## Testing

Both test suites use a running API and **create data**, so point them at a throwaway database.

**End-to-end smoke test** (standard library only). It covers:
- first-run setup and access approval, roles and permissions;
- orders, stock, credit checks, payments, returns and expenses;
- every reversal;
- pagination, gzip and CSV exports;
- the change version, assistant settings and chat.

On an empty database, it creates the Admin through first-run setup with the credentials you give it:

```bash
API=http://localhost:3000 ADMIN_USERNAME=admin ADMIN_PASSWORD=choose-a-password SETUP_CODE=your-code python backend/tests/smoke.py
```

**Ledger consistency test** (needs `pymongo`). It runs hundreds of random order, payment, void, return, cancellation and stock operations, including concurrent payments. Then it checks that every order's stored balances equal a from-scratch recount, and that stock levels match the stock log:

```bash
API=http://localhost:8000 MONGO_URL='mongodb://localhost:27017/?replicaSet=rs0&directConnection=true' ADMIN_USERNAME=admin ADMIN_PASSWORD=choose-a-password python backend/tests/test_ledger.py
```

---

## Performance

Measured through the Docker Compose deployment on three years of data: 2,000 customers, 50,000 orders, 55,000 payments and 120,000 stock movements.

| | Result |
|---|---|
| Sign-in to dashboard | about 0.8 s |
| Customers, Orders, Expenses, Reports, Inventory, Branches | 70–100 ms each, with no browser freezes |
| Typical API response | 7–75 ms; 2–40 KB gzipped |
| All 15 users requesting the same page at the same moment | under 0.4 s each |
| An idle open tab | one ~100-byte version check every 5 s |
| Browser memory | about 11 MB |
| Recording a payment, even for a customer with 16,000 orders | about 15 ms |
| `@axis` assistant preparing its data | about 0.3 s (reused for 60 s) |
| One-time migration of existing orders at first startup | about 2.5 s per 50,000 orders |

A full `invoices.csv` export of 45,000 invoices takes about 1 s and streams as it goes.

---

## API reference

All endpoints are under `/api` and use JSON, except the CSV exports. Every endpoint except `auth/*` and `health` needs a signed-in, approved user, and many need a specific role (see [Roles](#roles)). Lists take `?page=1&size=50` (max 200) and return `{items, total, page, size}`. Errors return `{detail}` with an HTTP status. The full interactive schema is at `/api/docs`.

| Area | Endpoints |
|---|---|
| Sign-in | `GET/POST auth/setup` (first run), `POST auth/register`, `POST auth/login`, `POST auth/logout`, `GET auth/me`, `POST auth/password` |
| App state | `GET version` (change counter), `GET lookups` (branches, products, customers, staff), `GET summary` (dashboard and badges), `GET health` |
| Customers | `GET/POST customers`, `GET/PATCH customers/{id}`, `GET customers/{id}/credit-check?total=`, `GET customers/{id}/statement.csv` |
| Sales orders | `GET/POST orders`, `GET orders/{id}`, `POST orders/{id}/approve`, `POST orders/{id}/reject`, `POST orders/{id}/cancel` |
| Payments | `POST payments`, `POST payments/{id}/void` |
| Returns | `GET/POST returns`, `GET returns/{id}`, `POST returns/{id}/approve`, `POST returns/{id}/reject`, `POST returns/{id}/cancel` |
| Expenses | `GET/POST expenses`, `GET expenses/summary`, `GET expenses/{id}`, `POST expenses/{id}/approve`, `POST expenses/{id}/reject`, `POST expenses/{id}/cancel` |
| Inventory | `GET inventory`, `GET stock?branchId=`, `PUT stock`, `GET stock-log`, `POST products`, `PATCH products/{id}`, `POST changes/{id}/approve`, `POST changes/{id}/reject` |
| Branches | `GET/POST branches`, `DELETE branches/{id}` |
| Approvals and reports | `GET approvals`, `GET reports/ageing`, `GET exports/{invoices,ageing,customers,expenses,stock}.csv` |
| Team | `POST team`, `POST team/{id}/approve`, `POST team/{id}/role`, `POST team/{id}/reject`, `POST team/{id}/revoke`, `POST team/{id}/reset-password` |
| Chat | `GET/POST chat` (`?after=<ts>` for new messages), `GET dm`, `GET/POST dm/{userId}`, `POST assistant/ask` |
| Settings | `GET/PUT settings/assistant`, `POST settings/assistant/models`, `POST settings/assistant/test` |

---

## Project layout

```
.
├── docker-compose.yml        mongo + backend + frontend; only the frontend port is published
├── .env.example              every setting, documented. Copy to .env
├── backend/                  FastAPI (Python 3.13)
│   ├── Dockerfile
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py           app setup: startup, gzip, change-version middleware, routers
│   │   ├── config.py         settings read from the environment
│   │   ├── db.py             MongoDB client, transactions, counters, indexes, startup migration
│   │   ├── auth.py           bcrypt passwords, JWT cookie sessions, role guards
│   │   ├── ledger.py         stored order balances (paid, credited, outstanding, due) and credit checks
│   │   ├── assistant.py      assistant provider settings (encrypted key) and model calls
│   │   ├── assistant_context.py   compact, cached summary of the books for the assistant
│   │   ├── schemas.py        request validation
│   │   ├── cli.py            reset-password, list-users
│   │   └── routers/
│   │       ├── auth.py       first-run setup, register, login, password
│   │       ├── views.py      all page reads: paginated lists, details, summary, approvals, reports
│   │       ├── exports.py    streamed CSV exports and customer statements
│   │       ├── master.py     branches, customers, products, stock, inventory change requests
│   │       ├── sales.py      orders, payments, returns, and their reversals
│   │       └── people.py     expenses, team access, chat, direct messages, assistant, settings
│   └── tests/
│       ├── smoke.py          end-to-end API test
│       └── test_ledger.py    randomized balance and stock consistency test
└── frontend/                 Next.js 16 (React 19, shadcn/ui, Tailwind CSS v4)
    ├── Dockerfile
    ├── app/
    │   ├── layout.tsx        fonts, theme, toasts
    │   ├── globals.css       Tailwind and shadcn theme tokens
    │   ├── login/            sign-in, first-run setup, request access
    │   ├── (app)/            one folder per section: customers, orders, expenses, inventory, …
    │   └── api/[...path]/    runtime proxy to the backend (reads BACKEND_URL)
    ├── components/
    │   ├── ui/               shadcn/ui components (generated; see components.json)
    │   ├── app-ui.tsx        app building blocks composed from them
    │   ├── store.tsx         session, lookups, summary, version polling, useApi()
    │   ├── Shell.tsx         header, navigation, user menu, access gate
    │   ├── forms.tsx         all forms and detail dialogs
    │   └── actions.tsx       approve, reject and reversal buttons
    └── lib/                  API helpers, types, formatting
```

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `docker compose up` says `Set JWT_SECRET in .env` | `.env` is missing or `JWT_SECRET` is empty. Copy `.env.example` to `.env` and set it. |
| Backend exits with `JWT_SECRET must be set to a long random value` | The secret is shorter than 16 characters. Use `openssl rand -hex 32`. |
| Backend waits a long time at first start | Normal: MongoDB initialises its replica set first, and the backend waits until it is healthy. Check progress with `docker compose ps` and `docker compose logs backend`. |
| The setup page asks for a setup code you don't have | `SETUP_CODE` is set in `.env` on the server. Read it there. |
| Someone else created the Admin first | Stop the app and remove the data with `docker compose down -v` (this **deletes everything**). Set `SETUP_CODE`, then start again. |
| "Too many failed sign-ins" | Wait 15 minutes, or have the Admin reset that person's password, which clears the lock. |
| Everyone was signed out and the assistant stopped | `JWT_SECRET` changed. Sign in again, and re-enter the assistant's API key under Settings. |
| The assistant says it is not set up | The Admin hasn't saved a provider, key and model under Settings, or turned it off there. |
| "Not enough … in stock" when approving an order | The branch doesn't have the quantity. Correct the stock on Inventory, or reject the order. |
| "Void its payments first" when cancelling an order | Void each payment in the order's details, refunding the customer if money changed hands, then cancel. |
| Cookies aren't Secure behind HTTPS | Make sure your proxy sends `X-Forwarded-Proto`, or set `COOKIE_SECURE=true`. |
| Port 3000 is already in use | Set `APP_PORT` in `.env`, for example `APP_PORT=8080`. |

Logs:

```bash
docker compose logs -f backend frontend
```

---

## Known limitations

- **No double-entry ledger.** Amounts are stored as numbers rounded to 2 decimals. Balances are rounded to the paisa, so they don't drift, but this is an accounts-receivable and operations tool rather than a full general ledger.
- **Payments are recorded per invoice.** There is no customer-level advance or unallocated payment.
- **Order search** matches the start of an order number ("SO-49" finds SO-4999) or any part of a customer name.
- **Long lists are paged.** The Approvals page shows at most the newest 200 items per section and says when there are more.
- **Live updates are polled,** not pushed: data within about 5 s, chat within about 3 s.
