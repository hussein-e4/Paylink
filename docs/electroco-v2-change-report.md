# Change Request Report: ElectroCo API v2

**PR:** #14 (`feature/electroco-v2`, merged in `edd3dfe`)  
**Brief Requirement:** Section 2.4 & Phase 2 Item 5 — *"ElectroCo announces a new API version: field names change, amounts move from pounds to piasters, and every request must be signed. Your architecture must absorb this by changing only the ElectroCo integration, not the rest of the system."*

---

## 1. What Changed in ElectroCo v2

| Aspect | ElectroCo v1 | ElectroCo v2 |
|---|---|---|
| **Endpoints** | `GET /v1/bills/:meter`, `POST /v1/payments`, `GET /v1/payments/:ref` | `GET /v2/accounts/:meter/balance`, `POST /v2/charges`, `GET /v2/charges/:ref` |
| **Request Fields** | `reference`, `meterNumber`, `amount` | `clientTxnId`, `meterId`, `amountPiasters` |
| **Response Fields** | `amountDue`, `status: 'PAID' \| 'REJECTED'`, `receiptNumber`, `errorCode`, `message` | `duePiasters`, `subscriberFullName`, `paymentState: 'SETTLED' \| 'DECLINED'`, `confirmationCode`, `reasonCode`, `reasonText` |
| **Money Unit** | Pounds (`"350.00"` EGP string) | Integer Piasters (`35000` integer, converted via `Decimal` inside `ElectroCoAdapter`) |
| **Authentication** | Unsigned HTTP | HMAC-SHA256 headers `x-electroco-timestamp` and `x-electroco-signature` over `${timestamp}.${method}.${path}.${body}` |

---

## 2. Exact List of Modified Files (`git diff --stat main..feature/electroco-v2`)

Only **4 files** changed in the entire repository — strictly ElectroCo's adapter, ElectroCo's mock server, and ElectroCo's contract tests:

| File | Purpose |
|---|---|
| `src/billers/electroco/electroco.adapter.ts` | Updated endpoints, v2 field mapping, EGP ↔ piaster conversion (`Decimal`), and HMAC-SHA256 signing |
| `mocks/electroco.mjs` | Upgraded mock server to `/v2/...`, piasters, and `timingSafeEqual` signature verification (`401` on invalid signature) |
| `src/billers/billers.spec.ts` | Updated `ElectroCoAdapter` contract test to assert piasters and valid HMAC headers |
| `src/app.wiring.spec.ts` | Updated the in-process ElectroCo test stub response format to v2 |

---

## 3. Modules Proven Unchanged

Zero lines changed in any core or sibling module:
- `src/wallet/` (ledger, holds, accounts, commissions) — **0 lines changed**
- `src/fees/` (fee strategies & config) — **0 lines changed**
- `src/payments/` (processor, state machine, fraud checks, idempotency, retries) — **0 lines changed**
- `src/billers/aquaco/`, `src/billers/topupnet/`, `src/billers/biller-adapter.ts`, `src/billers/biller-adapter.factory.ts` — **0 lines changed**
- `src/notifications/`, `src/reconciliation/`, `src/events/`, `src/admin/` — **0 lines changed**
- `migrations/` — **0 lines changed**
