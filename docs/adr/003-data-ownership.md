# ADR-003: Data Ownership — Shared Relational Schema with Module-Owned Tables and Append-Only Ledger

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decision Makers:** Omar Mohamed, Hussein Mahmoud, Hazem

## Context

PayLink must guarantee **zero double charges**, **zero negative balances**, and **100% auditability** of every money movement (Sections 2.3 and 3.3). We also need relational queries for fraud velocity/daily limits, payment history, and daily financial totals.

## Options Considered

### Option A: Single PostgreSQL Database with Module-Owned Tables and Append-Only Ledger (Chosen)
- Each module owns its tables and writes only to them (`wallet`: `accounts`, `wallets`, `ledger_entries`, `holds`, `commissions`, `audit_logs`; `payments`: `payments`, `payment_status_history`, `biller_interactions`; `notifications`: `notifications`; `reconciliation`: `settlement_files`, `settlement_records`, `reconciliation_issues`; `billers`/`admin`: `billers`, `biller_services`, `promotions`, `system_settings`).
- Wallet balances are never stored as mutable columns — they are computed as `SUM(available_delta)` and `SUM(held_delta)` over `ledger_entries`, protected by a PostgreSQL trigger (`forbid_change()`) blocking `UPDATE` and `DELETE`.

### Option B: Mutable `balance` Column on `wallets` Table
- Store `available_balance` and `held_balance` directly as columns updated in place.
- **Rejected:** Loses history if a bug overwrites a balance, risks race conditions without an immutable trail, and violates Section 2.3 ("A balance is the sum of its ledger entries; you never overwrite a balance directly").

### Option C: Physical Database-per-Module (Separate Postgres Instances)
- Run separate databases for Wallet, Payments, Notifications, and Reconciliation.
- **Rejected:** Prevents atomic ACID locking between `accounts` (`FOR UPDATE`), `payments` (`UNIQUE (initiator_account_id, idempotency_key)`), and `ledger_entries`, requiring distributed sagas for every payment.

## Decision

Use **one PostgreSQL 15 database** with **strict table ownership per module**, row-level pessimistic locking (`SELECT ... FOR UPDATE`) on `accounts` and `wallets`, deterministic unique keys (`idempotency_key`, `movement_key`, `external_event_id`, `(payment_id, channel, template_code)`), and an **append-only ledger trigger**.

## Trade-offs & Consequences

- **Positive:** Strong ACID invariants; zero negative balances under concurrency (Hard Case 4); atomic audit logging (`WITH entry AS (...) INSERT INTO audit_logs`); zero-downtime dynamic config via `system_settings`.
- **Negative:** All modules share one Postgres cluster for connection pooling and migrations (`migrations/001..004`), so future physical extraction of `notifications` or `reconciliation` would first replace cross-table SQL joins (`payments` / `accounts`) with event payload snapshots.
