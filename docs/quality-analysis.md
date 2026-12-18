# PayLink — Architecture Quality Analysis

This one-page analysis evaluates **Performance**, **Availability**, and **Modifiability** for PayLink's **Layered Modular Monolith + Event-Driven Workers** architecture.

---

## 1. Performance

- **Target (NFR):** `100 payments/sec` sustained for 1 minute against mock billers; `0` double charges / negative balances.
- **How the architecture achieves it:**
  - **Minimal transaction scope:** Database transactions (`pgTransaction`) hold `FOR UPDATE` row locks on `accounts` and `wallets` only during local validation/hold and final capture/release — **never** while waiting on external HTTP/XML biller calls (`PaymentProcessor.dispatch` runs biller I/O outside any DB transaction).
  - **Connection pooling & partial indexes:** `pg.Pool` reuses connections; partial indexes (`payments_due_retries`, `notifications_due_retries`) keep background worker sweeps $O(\text{due rows})$ instead of scanning full tables.
  - **Async offloading:** Notification formatting/delivery and settlement file matching run asynchronously via `EventBus` (`RedisEventBus` + `paylink_worker`), removing SMS/push I/O latency from `POST /payments`.
- **Bottlenecks & measurement:**
  - Serializing competing holds per wallet (`SELECT ... FOR UPDATE` on `wallets`) intentionally limits throughput *per single wallet* to protect correctness, while distinct customer wallets scale concurrently across `pg.Pool`.
  - Sustained throughput against the running stack is measured using `scripts/load-test.mjs` (`TARGET_RPS=100 DURATION_SEC=60 node scripts/load-test.mjs`), targeting `>= 100 req/s` against fast billers (ElectroCo) while slow billers (AquaCo 2–4 s) do not block other requests thanks to async Node I/O.

---

## 2. Availability & Resilience

- **Target (NFR):** A biller outage does not stop payments to other billers; slow or failing downstream providers do not lose customer funds.
- **How the architecture achieves it:**
  - **Bounded timeouts & safe fallback (`Unknown` state):** Every live biller call is wrapped in `withTimeout(10_000)` with `AbortController`. If ElectroCo takes 12 s (Hard Case 2), only that payment moves to `Unknown` with funds held safely; other billers continue unaffected.
  - **Resilient recovery:** `RetryWorker` executes `RequeryPaymentCommand` at 1, 5, and 15 minutes; nightly `ReconciliationService` resolves any remaining `Unknown` transactions from settlement files.
  - **Graceful degradation on notifications:** `NotificationService` subscribes via `EventBus` with isolated observer error handling (`dispatchToObservers` catches per-observer failures). If the SMS gateway is down (Hard Case 5), `POST /payments` still returns `201 Completed`, and SMS retries 3 times before marking `undelivered`.
  - **Docker healthchecks & rollback:** Every container (`db`, `redis`, `electroco`, `aquaco`, `topupnet`, `app`) defines a healthcheck, and `scripts/deploy-local.mjs` automatically rolls back to `:previous` images if `/health` fails.

---

## 3. Modifiability

- **Target (NFR):** Adding a biller or changing a biller API version touches only Biller Integration and configuration; fee/limit rules change without redeploying.
- **How the architecture achieves it:**
  - **Biller isolation (`Adapter` + `Factory`):** `PaymentProcessor` depends solely on `BillerAdapter` (`inquire`, `pay`, `query`, `parseCallback`). Adding a new biller (`NetCo`, tested in Hard Case 8) requires only a new adapter class, one entry in `adapterBuilders`, and catalog/env config.
  - **Proven by ElectroCo v2 Change Request:** Upgrading ElectroCo from REST v1 (EGP strings, unsigned) to REST v2 (renamed fields, integer piasters, HMAC-SHA256 signatures) required changes **only** inside `src/billers/electroco/electroco.adapter.ts`, `mocks/electroco.mjs`, and ElectroCo's contract tests — zero edits in `payments`, `wallet`, `fees`, `notifications`, or `reconciliation`.
  - **Runtime configurability (FR-24):** `PUT /admin/settings/:key`, `POST /admin/promotions`, and `/billers` catalog endpoints allow admins to update fees, limits, and active billers directly in PostgreSQL without redeploying containers.
