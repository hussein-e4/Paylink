# ADR-002: Inter-Module Communication — Synchronous Transactions vs Brokered Domain Events

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decision Makers:** Omar Mohamed, Hussein Mahmoud, Hazem

## Context

Modules in PayLink have different consistency and latency needs:
- **Critical path:** Fraud checks, idempotency verification, wallet balance hold, and state transitions must succeed or fail together immediately.
- **Non-critical / asynchronous path:** Sending SMS/push notifications (including 3 retries when the SMS provider is down) and running settlement file reconciliation must never block or roll back a completed payment.

## Options Considered

### Option A: Hybrid — Direct Interface Calls on Critical Path + Event Bus / Redis Pub/Sub for Side-Effects (Chosen)
- `PaymentProcessor` calls `PaymentService`, `WalletService`, and `BillerAdapterFactory` synchronously through explicit TypeScript interfaces.
- Upon final payment outcome (`payment.completed`, `payment.failed`) or settlement ingestion (`settlement.uploaded`), producers publish an immutable `DomainEvent` to `EventBus` (`InProcessEventBus` in tests, `RedisEventBus` in Docker Compose).

### Option B: Pure Synchronous Method Calls Everywhere
- `PaymentProcessor` calls `NotificationService.notify(...)` inline at the end of `apply()`.
- **Rejected:** Couples payment latency and availability to notification channels and violates separation of concerns; harder to scale notification workers independently.

### Option C: Full Brokered Choreography for Every Step (Including Wallet Holds)
- Every step (fraud check -> hold -> biller call -> capture) is passed through broker messages.
- **Rejected:** Makes synchronous API responses (`POST /payments` returning `Completed` / `Failed` / `Unknown` in one HTTP call) complex and introduces race conditions around concurrent wallet holds.

## Decision

Keep the **critical payment path synchronous** using explicit service interfaces and PostgreSQL row locks, and use an **`EventBus` abstraction backed by Redis Pub/Sub** (`src/events/event-bus.ts`, `src/events/redis-resp.ts`) for **Notifications** and **Reconciliation**, consumed by `src/worker.ts`.

## Trade-offs & Consequences

- **Positive:** Clear failure isolation (`Observer` errors cannot fail payments); API stays fast; zero external npm dependencies for Redis RESP2 protocol; seamless switching between `InProcessEventBus` (tests) and `RedisEventBus` (Compose).
- **Negative:** Redis Pub/Sub does not persist messages if the worker is offline at the moment of publish (mitigated in-DB via `notifications.status = 'retrying'` and `settlement_files.processed_at`, and easily upgradable to Redis Streams or RabbitMQ behind `EventBus`).
