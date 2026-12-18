# PayLink — Design Patterns Catalogue

PayLink applies **7 design patterns** across its modular monolith and event-driven workers. Below is the folder mapping and detailed engineering notes (problem, code before, AI refactoring prompt/answer, critique, and final code) for **6 core patterns** (exceeding the 5-pattern minimum).

## Pattern-to-Folder Mapping

| # | Pattern | Problem Solved | Repository Location |
|---|---|---|---|
| 1 | **Strategy** | Select fee calculation algorithm (fixed, percentage, tiered) by service kind | `src/fees/` (`fee-strategy.ts`, `fees.ts`, `fee.config.ts`) |
| 2 | **State** | Enforce valid payment lifecycle transitions only (Section 2.5) | `src/payments/` (`payment-state.ts`, `payment.service.ts`) |
| 3 | **Chain of Responsibility** | Run ordered fraud/limit rules (`singleLimit`, `blockedAccount`, `velocity`, `dailyLimit`) | `src/payments/` (`fraud-checks.ts`) |
| 4 | **Adapter & Factory** | Normalize 3 biller protocols (REST, SOAP XML, Async) & resolve by biller code | `src/billers/` (`biller-adapter.ts`, `biller-adapter.factory.ts`, `electroco/`, `aquaco/`, `topupnet/`) |
| 5 | **Command** | Encapsulate each `Unknown` payment re-query attempt as an executable command | `src/payments/` (`retry-command.ts`, `retry-worker.ts`) |
| 6 | **Observer** | Decouple SMS/push notifications and reconciliation from payment finalization | `src/events/` (`event-bus.ts`), `src/notifications/`, `src/reconciliation/` |

---

## 1. Strategy Pattern — Fee Calculation (`src/fees/`)

- **Problem:** Fee rules differ across utility kinds (fixed 2.50 EGP for electricity/water, 1.5% min 1 EGP for mobile, tiered 2/4 EGP for internet). A growing `if/else` chain in `calculateFee()` mixed dispatch logic with arithmetic.
- **Code Before (commit `ba9caf3`):**
  ```ts
  if (kind === 'mobile') {
    const percent = new Decimal(amount).times(config.mobileRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return Decimal.max(percent, config.mobileMin);
  }
  if (kind === 'internet') {
    return new Decimal(new Decimal(amount).lte(config.internetThreshold) ? config.internetLow : config.internetHigh);
  }
  return new Decimal(config.fixed);
  ```
- **AI Refactoring Prompt & Answer:**
  - *Prompt:* "Refactor `calculateFee` in `src/fees/fees.ts` to use the Strategy pattern in TypeScript while keeping `decimal.js` precision and existing tests green."
  - *AI Answer:* Suggested creating an OOP `FeeStrategy` interface with 3 classes (`FixedFeeStrategy`, `PercentageFeeStrategy`, `TieredFeeStrategy`) and a `switch` factory class, plus moving the promotion check into a decorator class.
- **Critique of the AI Answer:**
  - **Unnecessary complexity:** Creating 4 separate classes and a decorator for pure stateless calculations added boilerplate without value.
  - **Risky:** The AI draft used `Number(amount)` inside `Math.max` for the mobile minimum, which re-introduced floating-point precision loss (violating Section 2.6 Rounding rule).
- **Final Code (`src/fees/fee-strategy.ts`, commit `8fd5f92`):**
  Used typed `FeeStrategy` functions (`(amount: Decimal, config: FeeConfig) => Decimal`) mapped via `Record<BillerKind, FeeStrategy>` so TypeScript enforces exhaustiveness across all biller kinds with `Decimal` throughout.

---

## 2. State Pattern — Payment Lifecycle (`src/payments/payment-state.ts`)

- **Problem:** Payments must obey the exact transitions in Section 2.5 (`Initiated -> FundsHeld | Rejected`, `FundsHeld -> SentToBiller`, `SentToBiller -> Completed | Failed | Unknown`, `Unknown -> Completed | Failed`, `Failed -> Refunded`). Any invalid jump (e.g. `Unknown -> Refunded`) would lose money.
- **Code Before:** Ad-hoc `UPDATE payments SET status = $2` queries in early prototypes risked overwriting final states (`Completed`, `Refunded`, `Rejected`) or refunding `Unknown` payments prematurely.
- **AI Refactoring Prompt & Answer:**
  - *Prompt:* "Design a State pattern transition guard for PayLink's 8 payment states matching Section 2.5, throwing a domain conflict on illegal transitions."
  - *AI Answer:* Proposed 8 full `State` subclasses (`InitiatedState`, `FundsHeldState`, ...) held in memory, where `Payment` mutates its in-memory `state` property.
- **Critique of the AI Answer:**
  - **Risky for persistence/concurrency:** An in-memory stateful object ignores concurrent database updates (e.g. an async TopUpNet callback arriving at the same instant as a retry worker). Also, 8 classes mostly returned errors.
- **Final Code (`src/payments/payment-state.ts` & `PaymentService.advance`):**
  Encoded the state transition table in `transitions` (`transition(from, to)`) throwing `ConflictError` (HTTP 409) on illegal transitions, paired with `SELECT status ... FOR UPDATE` and `advance(id, allowedFrom, to, reason)` inside a transaction so only one caller wins each transition.

---

## 3. Chain of Responsibility — Fraud & Limit Checks (`src/payments/fraud-checks.ts`)

- **Problem:** Before holding wallet funds, every payment must pass independent checks (single-payment min/max, manual/temporary account block, velocity `>5 in 60s`, daily limit `5,000 / 30,000 EGP`). Putting all SQL and checks inside `PaymentService.initiate()` made it long and hard to extend.
- **Code Before:** Inline validation `if` blocks planned inside `PaymentService.initiate()`.
- **AI Refactoring Prompt & Answer:**
  - *Prompt:* "Extract PayLink's fraud and limit checks into a Chain of Responsibility where each rule returns a rejection or passes to the next."
  - *AI Answer:* Generated an abstract `FraudHandler` base class with `setNext()`, `handle()`, and a `next()` call inside every rule, plus suggested checking velocity using an in-memory `Map<accountId, Date[]>`.
- **Critique of the AI Answer:**
  - **Wrong / Risky:** An in-memory `Map` for velocity breaks across container restarts and multiple app workers, and loses state in CI tests with injected clocks. Also, `setNext()` class boilerplate is heavier than a composable check pipeline.
- **Final Code (`src/payments/fraud-checks.ts`, commit `37116e1`):**
  Defined `Check = (ctx: CheckContext) => Promise<Rejection | null>` and `runChecks(checks, ctx)` iterating `[singleLimit, blockedAccount, velocity, dailyLimit]`, querying PostgreSQL inside the locked transaction and persisting `blocked_until` in its own transaction when velocity triggers.

---

## 4. Adapter & Factory Patterns — Biller Integrations (`src/billers/`)

- **Problem:** ElectroCo (REST JSON), AquaCo (SOAP XML), and TopUpNet (Async JSON + callback) have incompatible protocols, field names, and error codes. Adding a new biller or upgrading ElectroCo to v2 must not touch `PaymentProcessor`.
- **Code Before:** `PaymentService` stopped at `FundsHeld` and hardcoded `'electricity'` because no protocol-neutral biller interface existed.
- **AI Refactoring Prompt & Answer:**
  - *Prompt:* "Create a `BillerAdapter` interface and `BillerAdapterFactory` for ElectroCo (REST), AquaCo (XML), and TopUpNet (async callback) with a 10s timeout."
  - *AI Answer:* Suggested returning `null` on timeout and throwing generic `Error` for both `ECONNREFUSED` and HTTP 500, and placing `new ElectroCoAdapter()` inside `PaymentProcessor.dispatch()` via a `switch`.
- **Critique of the AI Answer:**
  - **Critical correctness bug:** Treating `ECONNREFUSED` and `Timeout` identically is unsafe: `ECONNREFUSED` means the request never reached the biller (safe to `Failed -> Refunded`), whereas a timeout or 5xx means the biller may have processed it (must stay `Unknown` with funds held!). Putting a `switch` in `PaymentProcessor` would also violate Open/Closed modifiability (Hard Case 8).
- **Final Code (`src/billers/biller-adapter.ts`, `biller-adapter.factory.ts`):**
  `BillerAdapter` defines `{ inquire, pay, query, parseCallback? }` with typed errors (`BillerUnreachableError`, `BillerInputError`, `BillerTimeoutError`, `BillerProtocolError`), resolved exclusively via `BillerAdapterFactory.get(code)`.

---

## 5. Command Pattern — Unknown Payment Retries (`src/payments/retry-command.ts`, `retry-worker.ts`)

- **Problem:** Payments that time out enter `Unknown` and must be re-queried after 1, 5, and 15 minutes without coupling the background scheduler directly to biller protocols or wallet capture/release logic.
- **Code Before:** Directly calling `processor.requery(ref)` inside `setInterval` with mixed SQL polling and error state updates.
- **AI Refactoring Prompt & Answer:**
  - *Prompt:* "Apply the Command pattern to schedule and run `Unknown` payment re-queries in `RetryWorker`."
  - *AI Answer:* Proposed storing serialized JavaScript callbacks in an in-memory queue (`setTimeout` chains) for 1, 5, and 15 minutes.
- **Critique of the AI Answer:**
  - **Risky:** In-memory `setTimeout` chains (especially 15-minute timers) are lost if the container restarts and leak timers in Jest tests.
- **Final Code (`src/payments/retry-command.ts`, `src/payments/retry-worker.ts`):**
  `RetryWorker` queries due rows from PostgreSQL (`payments_due_retries` partial index on `next_retry_at`) and instantiates `new RequeryPaymentCommand(reference, processor)` implementing `RetryCommand.execute()`, with `.unref()` and `OnApplicationShutdown` cleanup.

---

## 6. Observer Pattern — Event-Driven Notifications & Reconciliation (`src/events/`, `src/notifications/`, `src/reconciliation/`)

- **Problem:** Payment finalization must trigger SMS/push notifications (including 3 retries when SMS fails — Hard Case 5) and reconciliation must process uploaded settlement files without coupling `PaymentProcessor` to delivery channels or failing payments when SMS is down.
- **AI Refactoring Prompt & Answer:**
  - *Prompt:* "Implement an Observer `EventBus` with `InProcessEventBus` and `RedisEventBus` for `NotificationService` and `ReconciliationService`."
  - *AI Answer:* Suggested calling `await Promise.all(handlers.map(h => h(event)))` without per-handler error catching, and installing `ioredis`.
- **Critique of the AI Answer:**
  - **Risky / Unnecessary:** Without per-observer `try/catch`, one failing observer aborts other observers on the same event. Furthermore, adding a heavy third-party Redis client was unnecessary when a clean 60-line RESP2 codec (`src/events/redis-resp.ts`) covers `PUBLISH` and `SUBSCRIBE` with zero runtime dependencies.
- **Final Code (`src/events/event-bus.ts`, `src/notifications/notification.service.ts`, `src/reconciliation/reconciliation.service.ts`):**
  `dispatchToObservers` isolates each observer's errors, `NotificationService` deduplicates per `(payment_id, channel, template_code)` and retries failed SMS 3 times before marking `undelivered`, and `docker-compose.yml` runs a dedicated `paylink_worker` container subscribed via Redis.
