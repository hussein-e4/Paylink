# PayLink - Phase 1 Requirements

Status: Draft for team review.

## 1. Problem summary

PayLink is a simulated Egyptian wallet and bill-payment backend for customers and agents. It handles bill inquiry, fees, payment processing, notifications and settlement reconciliation. The system must protect wallet funds, prevent duplicate charges and support new billers without changing the payment core.

## 2. Stakeholders

| Stakeholder | Main concern |
|---|---|
| Customer | Account, wallet, bill inquiry, payment result, clear fees |
| Agent | Paying for customers and receiving commission |
| Administrator | Manage billers, rules and reports |
| Support employee | Investigate payments, blocked accounts, discrepancies and refunds |
| Biller (ElectroCo, AquaCo, TopUpNet) | Inquiry, payment settlement and confirmation according to its protocol |
| Operations/finance | Correct ledger, service fees, reconciliation and availability |
| Auditor/compliance | Traceable transactions and administrative activity |
| Development/QA team | Testable requirements, maintainability and reproducible deployment |

## 3. Functional requirements and user stories

Each user story maps to the corresponding functional requirement in the project brief. Open decisions are listed in Section 6.

### US-01 — Register basic account (`FR-1`, **Must**)

As a customer, I want to register so that I can use PayLink.

- **Given** a new customer provides valid registration data, **When** registration succeeds, **Then** a Basic customer account is created.

### US-02 — Upgrade verification (`FR-2`, **Should**)

As a customer, I want to become Verified so that I can use a higher daily limit.

- **Given** the required verification is complete, **When** the upgrade is approved, **Then** the level becomes Verified and the 30,000 EGP daily limit applies.

### US-03 — View wallet balances and history (`FR-3`, **Must**)

As a customer, I want to view my wallet balances and history so that I can track my money.

- **Given** a customer owns a wallet, **When** they request its details, **Then** the available balance, held balance and history match the ledger.

### US-04 — Top up wallet (`FR-4`, **Must**)

As a customer, I want to top up my wallet so that I can pay bills.

- **Given** valid simulated card or agent cash funding details are provided, **When** the top-up succeeds, **Then** the wallet is credited through a ledger entry.

### US-05 — Record every balance movement (`FR-5`, **Must**)

As an auditor, I want all wallet movements recorded so that I can trace funds.

- **Given** a credit, debit, hold or release occurs, **When** the operation commits, **Then** ledger entries record the movement and balances are derived from them.

### US-06 — Manage billers and services (`FR-6`, **Must**)

As an administrator, I want to manage billers and services so that the catalog stays up to date.

- **Given** an authorized administrator adds, edits or disables a biller or service, **When** the change is saved, **Then** the catalog is updated and disabled billers or services cannot be selected for new payments.

### US-07 — Browse billers and inputs (`FR-7`, **Must**)

As a customer, I want to browse services and their required inputs so that I can enter the correct details.

- **Given** the catalog is configured, **When** a customer browses it, **Then** enabled services of enabled billers appear with their required inputs.

### US-08 — Inquire about bill and show total (`FR-8`, **Must**)

As a customer, I want to see the bill amount, fee and total before paying so that I know the cost.

- **Given** the biller supports inquiry and the required reference is provided, **When** inquiry succeeds, **Then** the amount, fee and total are shown before confirmation.

### US-09 — Pay a bill using wallet (`FR-9`, **Must**)

As a customer, I want to pay bills from my wallet so that I can settle them online.

- **Given** a valid bill, sufficient funds and successful checks, **When** the customer confirms payment, **Then** the total is held before the biller request is sent.
- **Given** the biller confirms payment, **When** confirmation is processed, **Then** the payment becomes Completed, the hold is consumed once, fee income is recorded and agent commission is credited if applicable.
- **Given** two distinct concurrent payments can each be funded but their combined total exceeds available funds, with other checks passing, **When** both are processed, **Then** one reserves funds and completes if confirmed; the other is Rejected, with no negative balance.
- **Given** an account is blocked, **When** it attempts payment, **Then** the payment is Rejected before any hold.

### US-10 — Prevent duplicate requests (`FR-10`, **Must**)

As a customer, I want repeated requests handled once so that I am not charged twice.

- **Given** a request has a recorded result, **When** the identical request is retried with the same idempotency key, **Then** the original result is returned without another payment or charge.
- **Given** identical requests with the same key arrive concurrently, **When** both are processed, **Then** at most one payment and charge are created.

### US-11 — Enforce payment life cycle (`FR-11`, **Must**)

As a support employee, I want valid payment states so that I can track payments correctly.

- **Given** a payment is in a valid state, **When** an allowed transition occurs, **Then** the next state is recorded once.
- **Given** an invalid transition is requested, **When** the system checks it, **Then** the transition is rejected and the state remains unchanged.

### US-12 — Hold and release wallet funds (`FR-12`, **Must**)

As a customer, I want funds held and released on confirmed failure so that I do not lose money.

- **Given** validation passes and funds are sufficient, **When** the biller call is prepared, **Then** the total moves from available to held and the ledger records it.
- **Given** a payment is Failed after confirmed refusal or reconciliation confirms no payment was received, **When** the hold is released, **Then** the money returns to available and the payment becomes Refunded.

### US-13 — Handle unknown outcomes and retries (`FR-13`, **Must**)

As a customer, I want timed-out payments checked safely so that I am not incorrectly charged or refunded.

- **Given** a live-biller payment was sent with funds held, **When** no response arrives within 10 seconds, **Then** the payment becomes Unknown, the customer is informed it is processing and funds stay held.
- **Given** a payment is Unknown, **When** retry times arrive, **Then** the biller is re-queried up to three times after 1, 5 and 15 minutes.
- **Given** all three re-queries are inconclusive, **When** retries end, **Then** the payment awaits reconciliation without automatic refund.
- **Given** a payment is Unknown, **When** a callback, re-query or settlement establishes the outcome, **Then** confirmation leads to Completed; confirmed refusal or absence leads to Failed then Refunded, with financial effects applied once.

### US-14 — Process asynchronous callbacks once (`FR-14`, **Must**)

As a customer, I want asynchronous confirmations processed once so that callbacks do not duplicate charges.

- **Given** a TopUpNet payment awaits its final outcome, **When** a valid success or failure callback arrives, **Then** the payment follows the allowed state transitions.
- **Given** a success callback was already received, **When** an identical callback arrives, **Then** the duplicate is logged and causes no further financial effect.

### US-15 — Support multiple biller protocols (`FR-15`, **Must**)

As an administrator, I want different billers supported so that customers can pay different services.

- **Given** the three mock billers are configured, **When** PayLink communicates with them, **Then** ElectroCo uses REST/JSON, AquaCo SOAP-style XML and TopUpNet asynchronous REST callbacks, with protocol details kept outside the payment core.
- **Given** a new biller or ElectroCo API v2 must be supported, **When** the integration is added or updated, **Then** only Biller Integration and configuration change.

### US-16 — Calculate configured fees and promotions (`FR-16`, **Must**)

As a customer, I want the correct fee and promotions so that I pay the right total.

- **Given** a supported service and amount are selected, **When** PayLink calculates the quote, **Then** the configured fixed, percentage or tiered fee applies.
- **Given** a promotion is active for the selected biller, **When** the fee is calculated, **Then** the fee is zero.

### US-17 — Agent-assisted payment and commission (`FR-17`, **Should**)

As an agent, I want to pay for customers and earn commission so that I can offer payment services.

- **Given** an authorized agent has a valid completed agent-assisted payment, **When** PayLink finalizes it, **Then** 40% of the service fee is recorded and credited to the agent wallet.

### US-18 — Reject out-of-limit payments (`FR-18`, **Must**)

As a customer, I want clear limit errors so that I know why a payment was rejected.

- **Given** a payment falls outside the configured 5–10,000 EGP range or exceeds the daily limit, **When** payment is attempted, **Then** it is rejected with a clear reason before funds are held.

### US-19 — Enforce payment velocity (`FR-19`, **Should**)

As an operations employee, I want excessive payment activity blocked so that abuse is limited.

- **Given** more than five payment attempts occur from an account within 60 seconds, **When** the velocity rule runs, **Then** the account is blocked from payments for 10 minutes.

### US-20 — Search payment by reference (`FR-20`, **Must**)

As a support employee, I want to search payments by reference so that I can investigate issues.

- **Given** a payment exists, **When** authorized support searches by its reference, **Then** the current state and full recorded history are returned.

### US-21 — Block or unblock accounts (`FR-21`, **Should**)

As a support employee, I want to block or unblock accounts so that I can respond to issues.

- **Given** an authorized support employee requests a block or unblock, **When** the action succeeds, **Then** the account status changes and the action is audited.

### US-22 — Notify on completion or failure (`FR-22`, **Must**)

As a customer, I want SMS and push notifications so that I know the payment outcome.

- **Given** a payment becomes Completed or Failed, **When** the state change is recorded, **Then** SMS and push notifications are requested, with a clear reason for biller refusal; notification failure does not undo successful payment.

### US-23 — Retry failed notifications (`FR-23`, **Should**)

As an operations employee, I want failed notifications retried so that temporary outages can be handled.

- **Given** SMS or email delivery fails, **When** retry processing runs, **Then** delivery is retried up to three times and marked Undelivered if all fail.

### US-24 — Edit configurable fees and limits (`FR-24`, **Should**)

As an administrator, I want to update fees and limits so that rules can change without redeployment.

- **Given** an administrator is authorized to change settings, **When** a valid fee or limit change is saved, **Then** new eligible calculations use the updated settings without redeployment.

### US-25 — Audit financial and admin actions (`FR-25`, **Must**)

As an auditor, I want money movements and admin actions logged so that I can trace changes.

- **Given** a money movement or authorized admin action occurs, **When** it is recorded, **Then** the audit entry shows who, when, what and why.

### US-26 — Reconcile biller settlements (`FR-26`, **Should**)

As a support employee, I want daily reconciliation reports so that I can investigate discrepancies.

- **Given** a settlement file is available, **When** the daily job compares it with PayLink records, **Then** mismatches are reported; confirmed Unknown outcomes follow allowed transitions and contradictions involving Failed payments are flagged for support.
- **Given** a settlement file reports payment received but PayLink recorded Failed, **When** the records are compared, **Then** the discrepancy is flagged for support.

### US-27 — Request and approve completed-payment refund (`FR-27`, **Could**)

As a customer, I want to request a refund of a completed payment so that support can review it.

- **Given** a customer has a completed payment, **When** they request a refund, **Then** the request is recorded for support without automatically changing payment state.
- **Given** support reviews the request, **When** a decision is made, **Then** approval or rejection is recorded; financial handling remains open (AMB-04).

### US-28 — View daily operational totals (`FR-28`, **Could**)

As an administrator, I want daily payment totals so that I can monitor operations.

- **Given** a reporting day is selected, **When** the administrator requests the report, **Then** payment totals, fees, commissions and failure counts per biller are shown, including zeros.

## 4. Measurable non-functional requirements

| ID | Quality | Target | Measurement |
|---|---|---|---|
| NFR-01 | Correctness | Zero double charges and zero negative wallet balances in duplicate-request and concurrent-payment automated tests. | Run the brief’s hard-case tests #1 and #4. Assert zero duplicate charges and no balance < 0. |
| NFR-02 | Performance | Sustain 100 payments per second for 60 seconds against mock billers. | Load test with configured mock billers; report succeeded requests, sustained throughput and errors. |
| NFR-03 | Resilience | An outage of one biller does not prevent payment attempts to other healthy billers. | Make one mock biller unavailable and verify payments for another mock biller continue. |
| NFR-04 | Modifiability | Adding a new biller changes only Biller Integration and configuration. | Add a test biller; compare file-change list to allowed integration/config scope. |
| NFR-05 | Auditability | 100% of money movements have audit records identifying who, when and why. | Compare all recorded money movements with their audit rows. |
| NFR-06 | Testability | At least 70% line coverage for domain logic, measured in CI. | Run the unit-test coverage reporter in GitHub Actions; publish domain coverage. |

Measurement status: pending. Section 3.3 requires Phase 1 measurement, but Section 4 calls for an application skeleton; confirm the expected evidence with the TA. Final domain coverage must exceed 70%.

## 5. Business rules and required edge cases

Rules below come from sections 2.5–2.7 of the brief and should be placed in application configuration, not hard-coded:

- Daily limits: Basic **5,000 EGP**; Verified **30,000 EGP**.
- Single payment amount: **5–10,000 EGP**.
- Electricity and water service fee: **2.50 EGP** fixed.
- Mobile top-up fee: **1.5%**, minimum **1 EGP**.
- Internet fee: **2 EGP** through **200 EGP**, **4 EGP** above **200 EGP**.
- One configured biller can have a **zero-fee promotion** during the configured start/end period.
- Agent commission: **40%** of the service fee, credited only when the agent payment completes.
- Velocity: more than **5 payments in 60 seconds** blocks the account for **10 minutes**.
- Live-biller timeout: **10 seconds**, yielding **Unknown**, with held money retained.
- Unknown re-query: up to **3 attempts after 1, 5 and 15 minutes**; then await reconciliation if not resolved.
- Failed SMS/email: retry **3 times**, then mark Undelivered.
- Money amounts use exact **decimal types**, never binary floating-point.

**Allowed payment states:** `Initiated`, `FundsHeld`, `SentToBiller`, `Completed`, `Rejected`, `Failed`, `Unknown`, `Refunded`.

**Allowed transitions:** `Initiated → FundsHeld | Rejected`; `FundsHeld → SentToBiller`; `SentToBiller → Completed | Failed | Unknown`; `Unknown → Completed | Failed`; `Failed → Refunded`. `Completed`, `Rejected`, and `Refunded` are final in the provided state model.

**Eight required test scenarios from the brief:**

| Hard case | Traceability | Required outcome |
|---|---|---|
| HC-01 Duplicate payment | US-10 | One payment, one charge; original result returned |
| HC-02 Biller takes 12 seconds | US-13 | Unknown; funds held; customer informed |
| HC-03 AquaCo refusal | US-12, US-22 | Failed, hold released, clear failure SMS |
| HC-04 Two concurrent payments, insufficient combined funds | US-09, NFR-01 | One succeeds, other Rejected; no negative balance |
| HC-05 SMS provider outage | US-22, US-23 | Payment completes; SMS retried and ultimately marked undelivered if unsuccessful |
| HC-06 Duplicate success callback | US-14 | Complete once; duplicate ignored and logged |
| HC-07 Settlement lists payment recorded as Failed | US-26 | Discrepancy flagged for support |
| HC-08 Add new biller | US-15, NFR-04 | Only integration and configuration change |

Test status: pending.

## 6. Ambiguities, proposed options and decisions

The following decisions are open until agreed by the team or clarified by the TA.

| ID | Open question / ambiguity | Possible decision to evaluate | Status |
|---|---|---|---|
| AMB-01 | Reused key with different payment details | Reject with a conflict. | Open |
| AMB-02 | TopUpNet Accepted response and timeout | Accepted is non-final; clarify timeout mapping. | Open |
| AMB-03 | Single-payment limit basis and rounding | Decide bill amount vs total and percentage rounding. | Open |
| AMB-04 | Refund after Completed (FR-27) | Separate refund operation; keep Completed final. | Open |
| AMB-05 | Failed-to-Refunded trigger | Release the hold after confirmed failure; clarify the exact event. | Open |
| AMB-06 | Unknown re-query scheduling | Use 1/5/15-minute schedule then reconciliation; choose queue mechanism. | Mechanism open |
| AMB-07 | Access control | Agree on permitted actions per role. | Open |
| AMB-08 | Velocity counting and block start | Agree on counted events and block-start timestamp. | Open |
| AMB-09 | Late confirmation after Failed | Flag a discrepancy for support; do not rewrite terminal states. | Open |
| AMB-10 | Technology stack | Agree on framework/database and freeze language/framework. | Team decision |
| AMB-11 | Basic-to-Verified workflow | Use minimal simulated verification; no document uploads unless agreed. | Open |
| AMB-12 | Agent payment funding and beneficiary | Confirm payer wallet, beneficiary and commission recipient. | Open |
| AMB-13 | Fee change after inquiry | Store applied amounts; agree on quote validity and recalculation. | Open |
| AMB-14 | Phase 1 NFR measurement | Ask TA what measurement evidence the skeleton requires. | TA clarification |
| AMB-15 | Daily limit calculation | Decide fee inclusion, pending/failed payments and day boundary. | Open |

### Proposed design decisions

- A biller may have multiple services; each service declares its required inputs. Disable catalog entries rather than delete payment history.
- Keep the payment amount and applied fee as historical values; changes in configuration must not rewrite old transactions.
- Preserve payment state history separately from monetary ledger movements and audit records.
- Use a common biller integration interface with separate adapters. The integration registry resolves the adapter using the biller’s unique `code` (e.g. `electroco`). Register new integrations within Biller Integration and configuration; a catalog entry without a registered adapter cannot accept payments.
- Distinguish the failed-payment hold release from the optional completed-payment refund request (FR-27); never add a state transition not authorized by the brief.
- Only roles that interact with the system are use case actors.
- Proposed stack: NestJS, TypeScript, PostgreSQL, Prisma, Jest, Supertest, OpenAPI, Docker Compose and GitHub Actions. Architecture: layered modular monolith. Pending team confirmation (AMB-10).

### Proposed design patterns (Phase 2)

| Pattern | Module | Intended use |
|---|---|---|
| Adapter | Biller Integration | Normalize different biller protocols behind one interface. |
| Factory | Biller Integration | Resolve the adapter by biller code through an integration registry. |
| Strategy | Fees & Commissions | Select the fee calculation algorithm; apply active promotions. |
| State | Payment Processing | Encapsulate state-specific payment behavior and enforce allowed transitions. |
| Chain of Responsibility | Fraud Checks | Run independent account, limit and velocity checks before reserving funds. |
| Observer | Notifications | React to payment outcome events without coupling delivery to payment finalization. |

These are proposed implementation choices, not implemented patterns. Command may also be used for retries if useful. The retry scheduling mechanism remains open (AMB-06). Module boundaries and data ownership will be agreed in the architecture design.

## 7. Data design constraints

These constraints accompany the proposed domain and ER diagrams in `docs/design/`.

- Customers and agents have one wallet each; administrative accounts may have none. Proposed: a dedicated internal `SYSTEM` account owns the platform fee wallet and cannot authenticate or initiate customer payments. Agent funding and beneficiary rules are open (AMB-12).
- On successful payment, consume the payer hold for the full total and credit the service fee to the platform wallet. For agent-assisted payments, debit the commission from that wallet and credit the agent wallet. Record each effect as an auditable ledger entry linked to the payment, once in the same finalization transaction. For example, a 350 EGP bill with a 2.50 EGP fee and 1 EGP commission leaves 1.50 EGP net platform fee income. A failed or unresolved payment earns no fee or commission. This is a proposed ledger allocation, not a full general-ledger accounting model.
- Ledger entries are append-only. Available and held balances are the sums of their respective deltas. Top-ups record the funding method. Money uses exact decimal values (proposed NUMERIC(19,2) for EGP amounts); rates use exact decimals.
- Payment total equals amount plus fee; hold amount equals total. Amount must be positive, fees and commissions non-negative. A valid payment has at most one hold and one agent commission. Keep resolved holds and applied fees for history.
- A payment reference is unique. Use a composite unique constraint on `(initiator_account_id, idempotency_key)` and a stable request fingerprint. Each financial effect has a unique deterministic movement key. Duplicate callbacks are logged without applying the effect again.
- Reserve funds, update state/history, and write the corresponding ledger and audit rows atomically. Use a wallet lock or equivalent concurrency control to prevent overspending. External calls run outside the database transaction. Finalization or hold release is a separate idempotent transaction.
- Every ledger movement has an audit record; admin actions are audited too. System actions may have no human actor. Do not delete records referenced by financial history.
- An enabled service must have a fee rule. Limit rules are selected by verification level; system settings store configurable commission, velocity, timeout and retry parameters. Validate JSON configuration and service inputs.
- Settlement records may have no matching payment. Each reconciliation issue references a local payment, a settlement record, or both. Any referenced settlement record must belong to the same settlement file.
- Top-ups are modeled as ledger movements, and inquiry inputs as service/payment data rather than separate entities. NetCo and completed-payment refund (FR-27) are optional and not modeled in the core diagrams. FR-28 reports are derived from stored records.

## 8. Project source

Course brief: *PayLink Year Work Project — Student Brief*, 16 pages, sections 2.2–2.7 (business behavior), 3.1–3.4 (requirements), 4 (deliverables), and 5 (AI-use rules).
