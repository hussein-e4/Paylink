# PayLink — Phase 1 Requirements Pack (Review Draft)

> **Status: DRAFT — requires human review and team agreement.** Based on the course *PayLink Year Work Project — Student Brief*, sections 2–4. This is an AI-assisted review draft, **not verified implementation evidence or team approval**. Proposed decisions remain open until reviewed by the team. The team must review each criterion, record real corrections, and export the reviewed requirements into the Phase 1 PDF.

## 1. Problem summary

PayLink is a simulated Egyptian bill-payment and wallet backend. Customers and agents pay bills for several external billers from digital wallets. The platform must safely reserve funds, handle timeouts and duplicate messages, prevent negative wallet balances, calculate fees and commissions, notify customers, and reconcile payment records against biller settlement files. It must be structured so that a new biller or protocol version does not require changes throughout the payment core.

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

**Traceability:** Each `US-nn` maps to the course-brief `FR-nn`. Priorities are copied from the brief. All acceptance criteria are proposed translations into testable behavior. Items that remain ambiguous are listed in section 6.

### US-01 — Register basic account (`FR-1`, **Must**)

**User story:** As a customer, I want to register for PayLink so that I can use the wallet and bill-payment services.

- **Given** I am a new customer with valid registration data,
  **When** I register successfully,
  **Then** the system creates a customer account with the Basic verification level.

### US-02 — Upgrade verification (`FR-2`, **Should**)

**User story:** As a customer, I want to upgrade my verification level so that I can use the higher daily payment limit.

- **Given** my account has completed the required verification process,
  **When** the upgrade is approved,
  **Then** my level becomes Verified and the configured 30,000 EGP daily limit applies.

### US-03 — View wallet balances and history (`FR-3`, **Must**)

**User story:** As a customer, I want to see my available and held balances and wallet history so that I understand where my money is.

- **Given** I own a wallet with recorded ledger movements and active holds,
  **When** I request my wallet details,
  **Then** the system shows available balance, held balance, and transaction history consistent with the ledger.

### US-04 — Top up wallet (`FR-4`, **Must**)

**User story:** As a customer, I want to top up my wallet using a simulated card or agent cash so that I can pay bills.

- **Given** I provide valid top-up details through a supported simulated funding method,
  **When** the top-up succeeds,
  **Then** the wallet funds are increased through a recorded ledger movement.

### US-05 — Record every balance movement (`FR-5`, **Must**)

**User story:** As an auditor, I want every wallet balance change recorded as a ledger entry so that money movements can be traced.

- **Given** a wallet credit, debit, hold, or release is executed,
  **When** the operation commits,
  **Then** the corresponding ledger entries exist and balances are derived from those entries, not overwritten directly.

### US-06 — Manage billers and services (`FR-6`, **Must**)

**User story:** As an administrator, I want to add, edit, or disable billers and services so that the catalog reflects supported offerings.

- **Given** I am authorized as an administrator,
  **When** I create, update, or disable a biller/service,
  **Then** the catalog reflects the change and disabled services cannot be selected for new payments.

### US-07 — Browse billers and inputs (`FR-7`, **Must**)

**User story:** As a customer, I want to browse available billers and their required input fields so that I can enter the right information.

- **Given** billers and services are configured,
  **When** I view the catalog,
  **Then** the system lists enabled offerings with their required input fields, such as meter or phone number.

### US-08 — Inquire about bill and show total (`FR-8`, **Must**)

**User story:** As a customer, I want to inquire about a bill and see its amount, fee, and total before paying so that I know the full cost.

- **Given** the chosen biller supports inquiry and I provide its required reference,
  **When** the inquiry succeeds,
  **Then** the bill amount, configured service fee, and sum are displayed before payment confirmation.

### US-09 — Pay a bill using wallet (`FR-9`, **Must**)

**User story:** As a customer, I want to pay a bill from my wallet so that I can settle my obligation remotely.

**AC-1:**
- **Given** the bill is valid, the wallet has sufficient available funds, and the checks pass,
  **When** I confirm payment,
  **Then** PayLink reserves the total amount before sending a payment request to the biller.

**AC-2:**
- **Given** the biller confirms payment,
  **When** PayLink processes the confirmation,
  **Then** the payment becomes Completed and the reserved money is finalized exactly once.

**AC-3 — Insufficient combined funds (hard case 4):**
- **Given** two distinct concurrent payment requests whose combined total exceeds the available balance, but either request can be funded individually and all other checks pass,
  **When** PayLink processes the requests,
  **Then** only one may reserve funds and complete if the biller confirms; the other is Rejected and the wallet never has a negative balance.

**AC-4 — Blocked account:**
- **Given** an account is blocked,
  **When** it attempts a payment,
  **Then** the payment is rejected before funds are held.

### US-10 — Prevent duplicate requests (`FR-10`, **Must**)

**User story:** As a customer, I want repeating a payment request to have the effect of one request so that I am not charged twice.

**AC-1:**
- **Given** a request with an idempotency key already has a recorded result,
  **When** the same request is submitted again with that key,
  **Then** the original result is returned without creating a second payment or charge.

**AC-2:**
- **Given** two identical requests with the same idempotency key arrive concurrently,
  **When** they are processed,
  **Then** at most one payment and one charge are created.

### US-11 — Enforce payment life cycle (`FR-11`, **Must**)

**User story:** As a support employee, I want payments to follow permitted state transitions so that status and money handling remain consistent.

**AC-1:**
- **Given** a payment has a current state,
  **When** an event requests one of the permitted transitions in section 2.5,
  **Then** the corresponding next state is recorded once.

**AC-2:**
- **Given** an event requests a transition not listed in section 2.5,
  **When** the transition is evaluated,
  **Then** the system rejects the invalid transition without changing payment state.

### US-12 — Hold and release wallet funds (`FR-12`, **Must**)

**User story:** As a customer, I want funds held during a payment and released after confirmed failure so that money is not lost.

**AC-1:**
- **Given** my payment passed validation and I have sufficient available funds,
  **When** PayLink prepares to call the biller,
  **Then** it moves the total from available to held and records the movement.

**AC-2:**
- **Given** the biller has confirmed refusal or reconciliation establishes that no payment was received, and the payment is Failed,
  **When** PayLink releases the hold,
  **Then** the held money returns to available and the payment follows the Failed-to-Refunded transition.

### US-13 — Handle unknown outcomes and retries (`FR-13`, **Must**)

**User story:** As a customer, I want a timed-out payment to remain safely pending while PayLink checks its outcome so that I am not incorrectly charged or refunded.

**AC-1:**
- **Given** a live-biller payment has been sent and its funds are held,
  **When** no biller confirmation arrives within 10 seconds,
  **Then** the payment enters Unknown, the customer is informed it is processing, and the funds remain held.

**AC-2:**
- **Given** a payment is Unknown,
  **When** the configured retry times occur,
  **Then** PayLink re-queries the biller up to three times, after 1, 5, and 15 minutes.

**AC-3:**
- **Given** all three re-queries fail to establish the outcome,
  **When** the retry schedule ends,
  **Then** the payment remains unresolved while awaiting reconciliation; funds are not automatically refunded.

**AC-4 — Confirmed outcome:**
- **Given** the payment is Unknown,
  **When** a callback, re-query, or settlement file establishes the final outcome,
  **Then** confirmation moves it to Completed, while confirmed refusal or absence of payment moves it to Failed, followed by hold release to Refunded. The same financial effect must not be applied twice.

### US-14 — Process asynchronous callbacks once (`FR-14`, **Must**)

**User story:** As a customer, I want asynchronous top-up confirmations processed correctly so that repeated callbacks cannot cause duplicate charges.

**AC-1:**
- **Given** a TopUpNet payment is awaiting its final outcome,
  **When** TopUpNet sends a valid success or failure callback,
  **Then** the payment processes the callback using permitted state transitions.

**AC-2:**
- **Given** TopUpNet has already sent a success callback for a payment,
  **When** an identical callback arrives again,
  **Then** the second callback is ignored for monetary effects and logged.

### US-15 — Support multiple biller protocols (`FR-15`, **Must**)

**User story:** As a product administrator, I want PayLink to integrate with different billers so that customers can pay different services.

- **Given** ElectroCo, AquaCo, and TopUpNet mock services are configured,
  **When** the system performs biller-specific interactions,
  **Then** ElectroCo is handled as REST/JSON, AquaCo as SOAP-style XML, and TopUpNet with an asynchronous callback without leaking protocol details into the payment core.

**AC-2 — Extensibility:**
- **Given** a new biller must be integrated,
  **When** the integration is added,
  **Then** changes are confined to the Biller Integration module and configuration, without changing existing core modules. The Phase 2 ElectroCo API v2 change must likewise be isolated to its integration.

### US-16 — Calculate configured fees and promotions (`FR-16`, **Must**)

**User story:** As a customer, I want correct service fees and eligible promotions so that my payment total is accurate.

**AC-1:**
- **Given** a supported service and payment amount are selected,
  **When** PayLink quotes the payment,
  **Then** it uses the configured fixed, percentage, or tiered fee rule as applicable.

**AC-2:**
- **Given** the request occurs during an active promotion period for the selected biller,
  **When** the payment fee is calculated,
  **Then** the service fee is zero for that eligible biller.

### US-17 — Agent-assisted payment and commission (`FR-17`, **Should**)

**User story:** As an agent, I want to make payments on behalf of customers and receive commission so that I can offer bill-payment services.

- **Given** I am an authorized agent and a valid agent-assisted payment is completed,
  **When** PayLink finalizes the payment,
  **Then** a commission equal to 40% of the service fee is recorded and credited to my agent wallet.

### US-18 — Reject out-of-limit payments (`FR-18`, **Must**)

**User story:** As a customer, I want clear feedback when a payment exceeds a limit so that I know why it was rejected.

- **Given** a payment amount is outside the configured 5–10,000 EGP single-payment range, or exceeds the customer daily limit,
  **When** I attempt the payment,
  **Then** the system rejects it with a clear reason before any funds are held.

### US-19 — Enforce payment velocity (`FR-19`, **Should**)

**User story:** As a fraud analyst, I want excessive payment attempts temporarily blocked so that suspicious activity is limited.

- **Given** more than five payment attempts occur for an account within 60 seconds,
  **When** the velocity rule is evaluated,
  **Then** the account is blocked from payments for 10 minutes as specified.

### US-20 — Search payment by reference (`FR-20`, **Must**)

**User story:** As a support employee, I want to search by payment reference and inspect its history so that I can investigate problems.

- **Given** a payment exists with a unique reference,
  **When** an authorized support employee searches for it,
  **Then** the system returns its current state and full recorded history.

### US-21 — Block or unblock accounts (`FR-21`, **Should**)

**User story:** As a support employee, I want to block and unblock accounts so that I can respond to security or support issues.

- **Given** I am an authorized support employee,
  **When** I block or unblock an account,
  **Then** the account status changes and the action is recorded in the audit log.

### US-22 — Notify on completion or failure (`FR-22`, **Must**)

**User story:** As a customer, I want SMS and push notifications when payments complete or fail so that I know the outcome.

- **Given** a payment becomes Completed or Failed,
  **When** the state change is recorded,
  **Then** SMS and push notifications are requested without undoing a successful payment if notification delivery fails. A biller refusal notification provides a clear reason.

### US-23 — Retry failed notifications (`FR-23`, **Should**)

**User story:** As an operations employee, I want failed notifications retried so that transient delivery failures are handled.

- **Given** an SMS or email cannot be delivered,
  **When** notification retry handling runs,
  **Then** the system retries up to three times and marks the notification Undelivered if all attempts fail.

### US-24 — Edit configurable fees and limits (`FR-24`, **Should**)

**User story:** As an administrator, I want to edit fee and limit settings without redeployment so that rules can be updated safely.

- **Given** I am authorized to change supported configuration values,
  **When** I save a valid fee or limit configuration change,
  **Then** new eligible calculations use the updated configuration without redeploying the app.

### US-25 — Audit financial and admin actions (`FR-25`, **Must**)

**User story:** As an auditor, I want every money movement and administrative action logged so that changes are attributable and traceable.

- **Given** a money movement or authorized administrative action occurs,
  **When** the action is recorded,
  **Then** an audit entry identifies who acted, when, what changed, and why.

### US-26 — Reconcile biller settlements (`FR-26`, **Should**)

**User story:** As a support employee, I want a daily reconciliation report comparing PayLink with the biller settlement file so that discrepancies can be reviewed.

**AC-1:**
- **Given** a biller settlement file is available,
  **When** the daily reconciliation job compares it with PayLink records,
  **Then** mismatches are flagged in a report. An Unknown payment may be resolved through the permitted state transitions when the settlement evidence establishes its outcome; discrepancies involving a previously Failed payment must be flagged for support review.

**AC-2:**
- **Given** a settlement file claims a payment was received but PayLink recorded it as Failed,
  **When** the records are compared,
  **Then** the discrepancy is flagged for support review.

### US-27 — Request and approve completed-payment refund (`FR-27`, **Could**)

**User story:** As a customer, I want to request a refund of a completed payment so that support can review it.

**AC-1:**
- **Given** I have a completed payment,
  **When** I request a refund,
  **Then** the request is recorded for support review rather than changing the payment state automatically.

**AC-2:**
- **Given** a support employee reviews the request,
  **When** a decision is made,
  **Then** the approval or rejection is recorded; the exact financial and state-transition mechanism requires clarification (AMB-04).

### US-28 — View daily operational totals (`FR-28`, **Could**)

**User story:** As an administrator, I want to view daily payment and fee metrics so that I can monitor the platform.

- **Given** a day is selected for reporting,
  **When** I request the daily report,
  **Then** it shows payment totals, fees earned, commissions paid, and failure counts per biller, including zero values where applicable.

## 4. Measurable non-functional requirements

| ID | Quality | Target | How it will be measured | Actual status |
|---|---|---|---|---|
| NFR-01 | Correctness | Zero double charges and zero negative wallet balances in duplicate-request and concurrent-payment automated tests. | Run the brief’s hard-case tests #1 and #4. Assert zero duplicate charges and no balance < 0. | Not yet measured — measurement planned; see Phase 1 clarification below. |
| NFR-02 | Performance | Sustain 100 payments per second for 60 seconds against mock billers. | Load test with configured mock billers; report succeeded requests, sustained throughput and errors. | Not yet measured — measurement planned; see Phase 1 clarification below. |
| NFR-03 | Resilience | An outage of one biller does not prevent payment attempts to other healthy billers. | Make one mock biller unavailable and verify payments for another mock biller continue. | Not yet measured — measurement planned; see Phase 1 clarification below. |
| NFR-04 | Modifiability | Adding a new biller changes only Biller Integration and configuration. | Add a test biller; compare file-change list to allowed integration/config scope. | Not yet measured — measurement planned; see Phase 1 clarification below. |
| NFR-05 | Auditability | 100% of money movements have audit records identifying who, when and why. | Sample/automate full comparison between recorded money movements and audit rows. | Not yet measured — measurement planned; see Phase 1 clarification below. |
| NFR-06 | Testability | At least 70% line coverage for domain logic, measured in CI. | Run the unit-test coverage reporter in GitHub Actions; publish domain coverage. | Not yet measured — measurement planned; see Phase 1 clarification below. |

**Phase 1 measurement clarification:** Section 3.3 says to choose and measure at least six NFRs in Phase 1, while section 4 defines the Phase 1 application as a skeleton. The six targets above are retained exactly as specified, with measurement methods and no invented results. Ask the TA whether measurement plans plus available skeleton evidence satisfy Phase 1, or whether additional prototype measurements are required. Actual full-system measurements must be produced during implementation. The Phase 2 deliverables require domain-logic coverage **above** 70%; meet that stricter threshold in the final system.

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

These are planned acceptance tests, not test results.

## 6. Ambiguities, proposed options and decisions

**Important:** Do not label proposed options as instructor-approved decisions. Record who approved each final decision and when. Additional assumptions require team agreement or clarification from the TA.

| ID | Open question / ambiguity | Possible decision to evaluate | Status |
|---|---|---|---|
| AMB-01 | What happens when an idempotency key is reused with different payment details? | Reject it with a clear conflict/error rather than treating it as a different payment. | Open — confirm |
| AMB-02 | What does TopUpNet’s initial `accepted` response mean in the payment state model? | Treat it as non-final; do not mark Completed until final callback or confirmed inquiry. Clarify timeout mapping. | Open — confirm |
| AMB-03 | Is the 5–10,000 EGP single-payment range applied to bill amount or bill amount plus fee? How are percentages rounded? | Specify exact rounding and eligibility basis before implementing fee validation. | Open — confirm |
| AMB-04 | FR-27 requests a refund of a Completed payment, yet the brief declares Completed final; how is a post-completion refund represented? | Model a separate refund request/financial operation without illegally changing the original payment state. | Open — confirm |
| AMB-05 | Does the Failed → Refunded transition represent automatic hold release after confirmed refusal? What does refund mean in this path? | Document the release as an auditable wallet movement and the exact event moving to Refunded. | Open — confirm |
| AMB-06 | For an Unknown payment, what triggers and schedules re-queries; what is the action after three unanswered attempts? | Follow 1/5/15-minute re-query schedule and wait for reconciliation; do not auto-refund Unknown. Transport queue is an implementation choice. | Source behavior specified; mechanism open |
| AMB-07 | Which role can view or change which accounts, transactions and wallet settings? | Define a minimum access-control matrix; do not assume support can perform administrator actions. | Open — confirm |
| AMB-08 | What exactly counts as a payment attempt for the velocity rule, and how long does the block apply? | Agree on the counting event and block-start timestamp. | Open — confirm |
| AMB-09 | How should a confirmed biller response received after PayLink first marked a payment Failed be handled? | Do not silently rewrite terminal states; flag settlement discrepancy and require support investigation. | Open — confirm |
| AMB-10 | What is the final framework and relational database? | Agree on a team-selected stack and freeze the language/framework for Phase 1. | Open — team choice |
| AMB-11 | What verification workflow is required to upgrade Basic accounts? | Keep verification simulated and minimal; do not introduce document uploads without agreement. | Open — confirm |
| AMB-12 | Which wallet funds agent-assisted payments, and how is the customer identified? | Clarify the payer wallet, beneficiary and commission recipient before finalizing relationships. | Open — confirm |
| AMB-13 | Which fee applies if a fee rule or promotion changes between inquiry and payment? | Store actual applied amount, fee and commission with the payment; agree on quote validity and recalculation behavior. | Open — confirm |
| AMB-14 | How should the Phase 1 NFR measurement instruction be satisfied with only an application skeleton? | Retain all six targets, document methods and collect only genuine available evidence; ask TA about expected Phase 1 measurement. | Open — TA clarification |
| AMB-15 | How should daily limits count pending/failed payments and fees, and how is the day boundary defined? | Agree on what counts toward the limit and the business time zone. | Open — confirm |

### Candidate design decisions from the review (not yet team-approved)

- Model each Biller as having one or more Services; each Service declares its required inputs. Disable catalog entries rather than delete payment history.
- Keep the payment amount and applied fee as historical values; changes in configuration must not rewrite old transactions.
- Preserve payment state history separately from monetary ledger movements and audit records.
- Use a common biller integration interface with separate adapters; keep protocol details outside the payment core.
- Distinguish the failed-payment hold release from the optional completed-payment refund request (FR-27); never add a state transition not authorized by the brief.
- Stakeholders do not automatically require application accounts, permissions or Use Case actors. Define access explicitly.
- Proposed architecture: layered modular monolith, subject to team agreement (hexagonal modular monolith is also allowed by the brief).

## 7. Traceability and review checkpoints

- [ ] Confirm there are **28** user stories, each linked to its corresponding `FR-1` through `FR-28`.
- [ ] Verify all **Must** requirements are covered and have at least one Given/When/Then acceptance criterion.
- [ ] Review all stories against Sections 2.2–2.7 of the brief, especially Unknown, ledger and duplicate payments.
- [ ] Review all six NFR targets and measurement methods, clarify the Phase 1 measurement requirement with the TA, and do not claim unmeasured achievements.
- [ ] Resolve or explicitly document each open ambiguity and any agreed assumption.
- [ ] Reconcile names and behavior with the Use Case, Domain Class, State, two Sequence and ER diagrams.
- [ ] Record actual AI prompting, human changes and reasons in `docs/prompt-log.md` (not fabricated outcomes).
- [ ] Obtain a review from another teammate before merge.

## 8. Project source

Course brief: *PayLink Year Work Project — Student Brief*, 16 pages, sections 2.2–2.7 (business behavior), 3.1–3.4 (requirements), 4 (deliverables), and 5 (AI-use rules).
