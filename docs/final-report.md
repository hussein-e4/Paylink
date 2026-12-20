# PayLink — Phase 2 Final Engineering Report

**Course Project:** PayLink Bill-Payment & Digital Wallet Backend  
**Repository:** `hussein-e4/Paylink`  
**Date:** 18 December 2026  

---

## 1. Team & Role Rotation

| Phase | Requirements & Product Lead | Quality & DevOps Lead | Architecture Lead |
|---|---|---|---|
| **Phase 1** | Hussien Mahmoud | Omar Mohamed Ahmed | Hazem Mahmoud *(Prompt Log: TengTeng Aguek TengTeng)* |
| **Phase 2** | Hussien Mahmoud | Omar Mohamed Ahmed | Hazem Mahmoud / Omar Mohamed Ahmed |

---

## 2. Architecture Overview

PayLink was designed and built first as a **Layered Modular Monolith** in NestJS + TypeScript + PostgreSQL 15, then evolved so **Notifications** and **Reconciliation** operate asynchronously through an **Event-Driven** architecture backed by Redis Pub/Sub (`paylink_worker` container).

```
                 +--------------------+
                 |  HTTP API (NestJS) |
                 |  paylink_app :3000 |
                 +---------+----------+
                           |
      +--------------------+--------------------+
      |                    |                    |
      v                    v                    v
+-----------+      +---------------+    +---------------+
|  Wallet & |      |   Payments    |    |    Billers    |
|  Ledger   |<---->|  & Fraud/Fees |--->| Adapter+Fact. |
+-----+-----+      +-------+-------+    +-------+-------+
      |                    |                    |
      v                    v                    +---> ElectroCo v2 (REST + HMAC)
+---------------------------+                   +---> AquaCo (SOAP XML)
|    PostgreSQL 15 (19 tbl) |                   +---> TopUpNet (Async Callback)
+---------------------------+
                           | DomainEvents (Redis Pub/Sub)
                           v
                 +--------------------+
                 |   paylink_worker   |
                 |  Notifications &   |
                 |   Reconciliation   |
                 +--------------------+
```

### Architecture Decision Records & Quality Analysis
- **ADR-001 (`docs/adr/001-architecture-style.md`):** Layered Modular Monolith first, evolving Notifications and Reconciliation to Event-Driven workers (compared against Big-Ball-of-Mud and Day-1 Microservices).
- **ADR-002 (`docs/adr/002-module-communication.md`):** Synchronous transactions on the critical payment/hold path + `EventBus` / Redis Pub/Sub for asynchronous side effects.
- **ADR-003 (`docs/adr/003-data-ownership.md`):** Single PostgreSQL database with strict per-module table ownership, `FOR UPDATE` wallet/account locks, and an append-only `ledger_entries` trigger (compared against mutable balance columns and database-per-service).
- **Quality Analysis (`docs/quality-analysis.md`):** Evaluates Performance (external HTTP outside DB transactions, partial retry indexes, `scripts/load-test.mjs` benchmark), Availability (10s timeout -> `Unknown`, 3 retries, observer isolation, Docker healthchecks), and Modifiability (biller adapters, runtime `system_settings`).

---

## 3. Design Pattern Catalogue

Full code-before/after snippets, AI prompts, and critiques are documented in `docs/design-patterns.md`.

| Pattern | Problem Solved | Location | Critique of Initial AI Draft |
|---|---|---|---|
| **Strategy** | Fixed, percentage, tiered, and promo fee calculation | `src/fees/` | Rejected `Number` in `Math.max`; replaced class bloat with typed `Decimal` strategies |
| **State** | Strict Section 2.5 payment transitions | `src/payments/payment-state.ts` | Rejected mutable in-memory state objects; enforced DB `FOR UPDATE` + transition map |
| **Chain of Responsibility** | Single limit, block, velocity (`5/60s`), daily limit | `src/payments/fraud-checks.ts` | Rejected in-memory `Map` for velocity; used transactional SQL + persisted `blocked_until` |
| **Adapter & Factory** | Hide REST v2, SOAP XML, Async protocols behind one interface | `src/billers/` | Rejected treating `ECONNREFUSED` and timeout identically; prevented `switch` in processor |
| **Command** | Schedule/execute 1, 5, 15 min re-queries for `Unknown` | `src/payments/retry-command.ts` | Rejected in-memory `setTimeout` queues; persisted `next_retry_at` in PostgreSQL |
| **Observer** | Decouple SMS/push notifications and reconciliation from payments | `src/events/`, `src/notifications/` | Rejected unguarded `Promise.all` and `ioredis` bloat; added per-observer isolation + RESP2 |

---

## 4. Verification: Tests, TDD Evidence & Coverage

### TDD Evidence in Git History
For core features, the commit history demonstrates failing tests committed before implementation:
1. **Fees & Payment States:** `18c059f` (`test:`) -> `ba9caf3` (`feat:`) -> `8fd5f92` (`refactor:`)
2. **Idempotency:** `9de81e4` (`test:`) -> `9159f4f` (`feat:`)
3. **Payment Lifecycle:** `5af4b48` (`test:`) -> `39cda32` (`feat:`)
4. **Fraud Checks Chain:** `d0993aa` (`test:`) -> `37116e1` (`feat:`)
5. **ElectroCo v2 Change Request:** `bca60fc` (`test:`) -> `3ac5ad9` (`feat:`)

### Test & Coverage Results (`npm run test:cov`)
- **Local PGlite/Unit Run:** **13 suites passed, 50 tests passed** (2 PostgreSQL-only suites — `wallet.pg.spec.ts` and `app.wiring.spec.ts`, 6 tests — run in GitHub Actions against PostgreSQL 15).
- **Overall Coverage:** **85.78% Lines (1038 / 1210)**, **81.19% Statements**, **80.06% Functions** — exceeding the 70% domain threshold enforced in `jest.config.ts`:
  - `src/fees`: **100%** lines
  - `src/wallet`: **98.27%** lines
  - `src/payments`: **87.84%** lines
  - `src/notifications`: **82.75%** lines
  - `src/reconciliation`: **80.43%** lines

### All 8 Hard Cases Covered
| # | Situation | Test File |
|---|---|---|
| 1 | Duplicate payment request (same `Idempotency-Key`) | `src/payments/idempotency.spec.ts`, `full-api.spec.ts` |
| 2 | ElectroCo takes > 10 s -> `Unknown`, hold kept | `src/payments/biller-flow.spec.ts` |
| 3 | AquaCo refuses -> `Failed` -> `Refunded`, SMS reason | `src/payments/biller-flow.spec.ts`, `notifications.spec.ts` |
| 4 | Two concurrent payments, balance covers only one | `src/wallet/wallet.spec.ts`, `src/payments/hard-cases.spec.ts` |
| 5 | SMS provider down -> payment completes, 3 retries -> `undelivered` | `src/notifications/notifications.spec.ts`, `hard-cases.spec.ts` |
| 6 | TopUpNet sends duplicate `"success"` callback | `src/payments/biller-flow.spec.ts`, `full-api.spec.ts` |
| 7 | Settlement file lists payment PayLink has as `Failed` | `src/reconciliation/reconciliation.spec.ts` |
| 8 | New biller (`NetCo`) added with adapter + config only | `src/payments/hard-cases.spec.ts` |

*(Attach `scripts/load-test.mjs` run output and GitHub Actions screenshot here when finalizing the PDF.)*

---

## 5. Change Request: ElectroCo API v2

Detailed in `docs/electroco-v2-change-report.md` (PR #14):
- Changed **only 4 files**: `src/billers/electroco/electroco.adapter.ts`, `mocks/electroco.mjs`, `src/billers/billers.spec.ts`, and `src/app.wiring.spec.ts`.
- Upgraded endpoints to `/v2/...`, converted pounds to integer piasters using `Decimal`, and added HMAC-SHA256 request signing (`x-electroco-timestamp`, `x-electroco-signature`).
- Core modules (`wallet`, `fees`, `payments`, `notifications`, `reconciliation`, `admin`, `migrations`) had **0 lines modified**.

---

## 6. CI/CD Pipeline, Local Deployment & Cloud Comparison

- **CI (`.github/workflows/ci.yml`):** Every push/PR runs `npm run lint` (`oxlint`), `npm run build`, `npm run test:cov` (against PostgreSQL 15 service + coverage artifact upload), and `docker compose build` + `docker compose up -d` + `/health` & `/api-json` verification.
- **Local Deployment & Rollback on `main`:** Local deployment runs either on-demand via `.github/workflows/deploy-local.yml` (`self-hosted` runner) or directly on a team laptop via `node scripts/deploy-local.mjs`, which snapshots existing `:latest` images as `:previous`, builds and starts the stack, checks `/health` and `/api-json`, and automatically runs `rollback()` (`scripts/rollback.mjs`) if health checks fail.
- **Deployment Comparison (`docs/deployment-comparison.md`):** Contrasts Local Compose (\$0/mo, single-host risk) against a Cloud VM (~\$25–\$60/mo, vertical scaling) and Managed Container Service + RDS/Redis (~\$80–\$180+/mo, auto-scaling & Multi-AZ HA).

---

## 7. Lessons About AI (With Prompt Log Metrics)

From `docs/prompt-log.md` (**12 logged entries**: 5 in Phase 1, 7 in Phase 2):
- **Where AI helped most:** Rapidly generating boilerplate NestJS controllers, Swagger decorators, SQL migrations, and comprehensive Jest/PGlite test suites — accelerating delivery across 7 modules and 24+ endpoints.
- **Where AI failed (9 of 12 entries required fixes or rejection):**
  - **Financial & concurrency safety:** Suggested JS `Number` in fee math (risking rounding errors), holding PostgreSQL transactions open across slow biller HTTP calls, and keeping velocity timestamps in an in-memory `Map`.
  - **State & fault handling:** Initial drafts refunded `Unknown` payments automatically, treated `ECONNREFUSED` the same as HTTP timeouts, and missed per-observer error isolation in `EventBus`.
  - **Tooling & SQL subtleties:** Emitted `$1` as both `uuid` and `text` (rejected by PGlite `42P08`), used runtime-erased `import { EventBus }` in decorated constructors (`TS1272`), and seeded billers inside migrations in a way that broke existing `LIMIT 1` tests.
- **Takeaway:** AI significantly boosts implementation speed when constrained by structured prompts, strict TDD, and human review of every diff and SQL query.
