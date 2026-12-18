# ADR-001: Architecture Style — Modular Monolith Evolving to Event-Driven Workers

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decision Makers:** Omar Mohamed, Hussein Mahmoud, Hazem

## Context

PayLink handles customer wallets, biller integrations, fraud checks, notifications, and nightly reconciliation. Management requires strict money correctness (no double charges, no negative balances), ease of adding new billers, and high reliability during peak monthly bill-payment traffic, built by a 3-student team within three weeks.

## Options Considered

### Option A: Layered Modular Monolith first, then Event-Driven Split for Notifications & Reconciliation (Chosen)
- Build core money modules (`wallet`, `fees`, `payments`, `billers`, `admin`) inside one NestJS modular monolith with strict folder boundaries and clear public interfaces.
- Decouple side-effect modules (`notifications`, `reconciliation`) behind an `EventBus` interface, evolving from `InProcessEventBus` to `RedisEventBus` + standalone `src/worker.ts` container in `docker-compose.yml`.

### Option B: Big-Ball-of-Mud Monolith (Single Tightly Coupled App)
- All controllers directly call notification delivery, ledger updates, and biller HTTP clients synchronously inside one module.
- **Rejected:** A slow or down SMS provider delays or breaks payment completion (violating Hard Case 5), and adding a biller or changing protocol (ElectroCo v2) risks breaking core payment code.

### Option C: Full Microservices from Day 1
- Deploy separate services, API gateways, and separate databases for Accounts, Wallet, Fees, Payments, Billers, Notifications, and Reconciliation from the start.
- **Rejected:** Introduces distributed transactions (2PC/Sagas) for wallet holds vs payment states, multiplies Docker/CI complexity, and slows delivery for a 3-person team without immediate scaling justification.

## Decision

Start with a **Layered Modular Monolith** (`src/wallet`, `src/fees`, `src/payments`, `src/billers`, `src/admin`) so money holds, ledger entries, fraud checks, and idempotency execute inside single-database ACID transactions, and evolve **Notifications** and **Reconciliation** to **Event-Driven** consumers (`src/events/event-bus.ts` + `src/worker.ts` over Redis Pub/Sub).

## Trade-offs & Consequences

- **Positive:** Atomic wallet holds + state transitions; fast local development and single-command testing; isolated failure domain for SMS/push and settlement processing; easy migration path to separate services if needed.
- **Negative:** Requires running Redis alongside PostgreSQL in Compose; at-least-once event delivery requires idempotency keys (`notifications_unique_per_payment`, `settlement_files.processed_at`).
