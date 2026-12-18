# PayLink — Bill Payment & Digital Wallet Backend

PayLink is a NestJS + PostgreSQL backend for utility bill payments (electricity, water, mobile top-up) from a digital wallet, with append-only ledger accounting, fraud & limit checks, idempotent retries, event-driven notifications & reconciliation over Redis, and isolated mock billers.

## Run the Full System in Two Commands

**Prerequisites:** Docker & Docker Compose (or Node.js 24+ for running unit tests directly).

```bash
git clone https://github.com/hussein-e4/Paylink.git && cd Paylink
docker compose up --build -d
```

That starts PostgreSQL 15, runs migrations & biller seeds, starts Redis 7, the 3 mock billers (`electroco`, `aquaco`, `topupnet`), the API (`http://localhost:3000`), and the background event worker (`paylink_worker`).

- **Health check:** `GET http://localhost:3000/health`
- **Swagger / OpenAPI docs:** `http://localhost:3000/api` (JSON at `/api-json`)

## Run Without Docker (Local Node.js + PostgreSQL / Neon)

If Docker is unavailable, Redis is optional (PayLink falls back to `InProcessEventBus`). See the full step-by-step guide in [`docs/run-without-docker.md`](docs/run-without-docker.md), or run:

```powershell
npm ci
$env:DATABASE_URL='postgresql://postgres:YOUR_PASSWORD@localhost:5432/paylink_db'
node scripts/migrate.js
node scripts/seed.js
# In 3 separate terminals: node mocks/electroco.mjs | node mocks/aquaco.mjs | node mocks/topupnet.mjs
npm run start:dev
```

## Run Tests & Coverage Locally

```bash
npm ci
npm run test:cov
```

> `wallet.pg.spec.ts` and `app.wiring.spec.ts` additionally require `TEST_DATABASE_URL` pointing to PostgreSQL (executed automatically in GitHub Actions).

## Key Endpoints (24+ Documented in OpenAPI)

- **Accounts & Wallets:** `POST /accounts`, `GET /accounts/:id`, `PATCH /accounts/:id/verify`, `PATCH /accounts/:id/block`, `GET /wallets/:id`, `GET /wallets/:id/transactions`, `POST /wallets/:id/topup`
- **Billers & Payments:** `GET /billers`, `POST /billers`, `PATCH /billers/:code`, `POST /billers/:code/services`, `PATCH /billers/services/:id`, `POST /billers/:code/callback`, `POST /payments/inquire`, `POST /payments`, `GET /payments/:reference`, `GET /payments/:reference/history`, `POST /payments/:reference/requery`
- **Notifications & Reconciliation:** `GET /notifications`, `POST /notifications/retry`, `POST /reconciliations`, `GET /reconciliations`, `GET /reconciliations/:id/issues`, `PATCH /reconciliations/issues/:issueId/resolve`
- **Admin & Observability:** `GET /admin/settings`, `PUT /admin/settings/:key`, `POST /admin/promotions`, `GET /admin/reports/daily`, `GET /admin/audit-logs`, `GET /health`

## Local Deploy & Rollback

```bash
node scripts/deploy-local.mjs   # Snapshots :previous images, builds & starts stack, checks /health
node scripts/rollback.mjs       # Restores :previous images if a release fails
```

## Repository Structure & Documentation

- `src/` — Modular monolith + Redis event worker (`wallet`, `fees`, `payments`, `billers`, `events`, `notifications`, `reconciliation`, `admin`, `common`, `database`)
- `mocks/` — Standalone mock biller servers (`electroco.mjs` v2 with HMAC signing, `aquaco.mjs` SOAP XML, `topupnet.mjs` async callback)
- `migrations/` — PostgreSQL schema migrations (`001`–`004`)
- `docs/adr/` — Architecture Decision Records (`001`, `002`, `003`)
- `docs/design-patterns.md` — Pattern catalogue with AI prompts & critiques
- `docs/quality-analysis.md` & `docs/deployment-comparison.md`
- `docs/electroco-v2-change-report.md` & `docs/prompt-log.md`
- `docs/final-report.md` & `docs/demo-script.md`
- `docs/run-without-docker.md` — Full guide to running PayLink without Docker (Neon or local PostgreSQL)
